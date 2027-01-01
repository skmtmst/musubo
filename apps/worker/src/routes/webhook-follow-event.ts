import { logger } from '@line-crm/shared/server';
import { logWebhookStepFailure } from './webhook-analytics.js';

import { sendEntryRouteCoupon } from '../services/entry-route-coupon.js';
import { buildFirstMessage, logFirstMessage, notifyFirstMessageUnavailable, type FirstMessage } from '../services/entry-first-message.js';

import type { WorkflowExecution } from '../services/workflow-execution.js';

import { LineClient } from '@line-crm/line-sdk';

import type { WebhookEvent } from '@line-crm/line-sdk';

import { upsertFriend, getScenarios, enrollFriendInScenario, jstNow, getEntryRouteByRefCode, getFriendAddScenarioIds, canContinueOlderFollow, getFollowSendStop, recordFriendAddEvent, captureFriendAddEventAttribution, markFriendAddEventRouting, claimFriendAddSendRight, touchFriendAddSendClaim, recordFriendAddDelivery, releaseFriendAddSendRight, toJstString } from '@line-crm/db';
import type { EntryRoute, FollowSendStop, Friend } from '@line-crm/db';


import { isStoppedEntryRouteRef, getActiveStopSuppressionSafe } from '../services/entry-route-stop.js';
import { applyFriendAddRouting } from '../features/friends/friend-add-routing/index.js';
import { fireEvent, logOutgoingMessage } from '../services/event-bus.js';

import { buildMessage } from '../services/step-delivery.js';
import { pushImmediateFirstStep, type ImmediateSkipReason } from '../services/immediate-first-step.js';

import type { Env } from '../worker-env.js';
import { awardActivityMileage } from '../services/activity-mileage.js';
import { createEccubeCoupon } from '../services/eccube-coupon.js';
import { issueFriendAddCoupon } from '../features/friends/friend-add-coupon/index.js';

import { claimUnassignedFriend, isFriendScopeConflict, type FollowSendOutcome, stableRetryKey, classifyFollowSendFailure } from './webhook-definition-is-friend-scope-conflict.js';

/** 時差の印が無い古い記録は日本時間として読む。 */
function isAfterEvent(value: string | null | undefined, timestamp: number): boolean {
  if (!value) return false;
  const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  return Date.parse(zoned ? value : `${value}${value.length === 10 ? 'T00:00:00' : ''}+09:00`) > timestamp;
}

/** イベント順に1回だけ呼び、follow の台帳・振分・通知を進める。 */
export async function handleFollowEvent(
  db: D1Database,
  lineClient: LineClient,
  event: Extract<WebhookEvent, { type: 'follow' }>,
  lineAccessToken: string,
  lineAccountId: string | null,
  lineMessageAccountKey: string,
  workerUrl?: string,
  liffUrl?: string,
  r2?: R2Bucket,
  ecommerce?: { baseUrl: string; secret: string },
  operatorMailEnv?: Env['Bindings'],
  execution?: WorkflowExecution
): Promise<void> {
  const replay=<T>(key:string,work:()=>Promise<T>):Promise<T>=>execution?execution.step(key,work):work();

    const userId =
      event.source.type === 'user' ? event.source.userId : undefined;
    if (!userId) return;

    logger.log("line_webhook_follow_received");

    // プロフィール取得 & 友だち登録/更新
    let profile: Awaited<ReturnType<LineClient['getProfile']>> | undefined;
    try {
      profile = await lineClient.getProfile(userId);
    } catch (err) {
      logWebhookStepFailure('follow_profile', err, lineAccountId, event);
    }

    let friend: Friend;
    try {
      friend = await replay('friend', async () => {
        const ownDb = execution?.mutationDb('friend') ?? db;
        const register = () => upsertFriend(ownDb, {
          lineUserId: userId,
          lineAccountId,
          followOccurredAt: toJstString(new Date(event.timestamp)),
          displayName: profile?.displayName ?? null,
          pictureUrl: profile?.pictureUrl ?? null,
          statusMessage: profile?.statusMessage ?? null,
        });
        const registered = await register();
        // 古いフォローは行の所属も変えない。フォロー中の未割当の行だけ引き取り、ほかの店が先なら自店の行を作る。
        if (!lineAccountId || registered.line_account_id !== null || registered.is_following === 0) return registered;
        await claimUnassignedFriend(ownDb, registered.id, userId, lineAccountId);
        return register();
      });
    } catch (err) {
      if (!isFriendScopeConflict(err)) throw err;
      // 同一 line_user_id が別アカウント所有。friend 行なしではフォロー処理を
      // 進められないので、相手の行に触れずこのイベントを諦める。
      logger.warn("line_webhook_friend_scope_conflict");
      return;
    }
    if (friend.is_following === 0) return;
    // メッセージや LIFF が先に作った行にも最後のフォロー日時が入る。本当に新しいフォローやブロックが無いかを確かめる。
    // ブロックと同じ時刻のフォローは行に反映されないので、新しいフォローとして扱わない。
    if (isAfterEvent(friend.last_followed_at, event.timestamp) || isAfterEvent(friend.last_unfollowed_at, event.timestamp - 1)) {
      // 店が決まらない行には、確かめる台帳が無い。
      if (!lineAccountId || friend.line_account_id !== lineAccountId) return;
      // 答えは工程に残す。やり直しで答えが変わると、残った工程を終えられない。送ってよいかは送る直前に別に確かめる。
      if (!await replay('followOrder', () => canContinueOlderFollow(db, {
        lineAccountId, friendId: friend.id, occurredAt: toJstString(new Date(event.timestamp)),
      }))) return;
    }
    const friendKind = (friend.unfollow_count ?? 0) > 0 ? 'returning' : 'first_time';

    // 台帳はWebhookイベント単位。初回流入 friends.ref_code とは分離し、
    // 再追加でも「今回開いたリンク」が取れた場合だけ候補を結び付ける。
    let friendAddEventId: string | null = null;
    /** 台帳の行を作れなかった。送信権を持てないので外部送信はしない。 */
    let friendAddLedgerUnavailable = false;
    if (lineAccountId) {
      try {
        friendAddEventId = await recordFriendAddEvent(db, {
          lineAccountId,
          friendId: friend.id,
          webhookEventId: event.webhookEventId,
          friendKind,
          isUnblockedHint:
            typeof (event as unknown as { follow?: { isUnblocked?: unknown } }).follow?.isUnblocked === 'boolean'
              ? Boolean((event as unknown as { follow: { isUnblocked: boolean } }).follow.isUnblocked)
              : null,
          occurredAt: toJstString(new Date(event.timestamp)),
        });
      } catch (err) {
        /*
         * 台帳の行が作れないと、送信権の予約も結果の記録もできない。
         * ここで送ると、並行する別の実行と二重に届き、しかも記録が
         * 残らないので誰も気づけない。**送らない**（fail-closed）。
         */
        friendAddLedgerUnavailable = true;
        logWebhookStepFailure('friend_add_event_record', err, lineAccountId, event);
      }
    }

    // line_account_id の紐づけは upsertFriend 内で行う（新規行は受信アカウント
    // で作り、未割当行だけを引き当てる）。ここで別アカウントの行を
    // 「移動」する経路は Issue  で廃止した。

    // 新規・再フォローのどちらでも、最初の友だち登録マイルを同じキーで非同期投入する。
    // first_followed_at を使うため再フォローやWebhook再送では二重加算されない。
    const firstFollowedAt = friend.first_followed_at ?? friend.created_at;
    await replay('awardActivityMileage:2',()=>awardActivityMileage(execution?.mutationDb('awardActivityMileage:2') ?? db, {
      eventType: 'friend_registered',
      source: 'line_relationship',
      sourceEventId: `${friend.id}:friend_registered:${firstFollowedAt}`,
      friendId: friend.id,
      subjectKey: friend.id,
      metadata: { lineAccountId },
      occurredAt: firstFollowedAt,
    }));

    // OAuth の帰属保存と follow が並行するため、ref_code が一時的に空なら合計約1秒まで再取得する。競合の早着で経路の上書きや案内配信を既定へ落とさないため。
    const { getFriendById } = await import('@line-crm/db');
    let currentAttribution: { refCode: string; entryRouteId: string | null } | null = null;
    if (friendAddEventId && lineAccountId) {
      for (let attempt = 0; attempt < 5 && !currentAttribution; attempt++) {
        try {
          currentAttribution = await captureFriendAddEventAttribution(db, {
            eventId: friendAddEventId,
            lineAccountId,
            friendId: friend.id,
          });
        } catch (err) {
          logWebhookStepFailure('friend_add_attribution_capture', err, lineAccountId, event);
          break;
        }
        if (!currentAttribution) await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    // 競合: 候補保存→経路停止→follow到着の順でも、停止refを
    // friends.ref_code・計測・友だち追加ルールへ使わない。capture は停止
    // ref を friend_add_events へ確定させてしまうため、台帳も unavailable
    // へ戻して計測に残さない。
    // 停止ref由来では unknown-route/アカウント共通の友だち追加
    // シナリオを含めタグ・シナリオを一切開始しないため、破棄したことを覚える。
    let stoppedRefDiscarded = false;
    let stopCheckUnavailable = false;
    if (currentAttribution?.refCode && (await isStoppedEntryRouteRef(db, currentAttribution.refCode))) {
      try {
        await db.prepare(
          `UPDATE friend_add_events SET attribution_status = 'unavailable', ref_code = NULL, entry_route_id = NULL, candidate_id = NULL WHERE id = ? AND line_account_id = ?`,
        ).bind(friendAddEventId, lineAccountId).run();
      } catch (err) {
        logWebhookStepFailure('friend_add_attribution_discard_stopped', err, lineAccountId, event);
      }
      currentAttribution = null;
      stoppedRefDiscarded = true;
    }

    let friendRefCode = currentAttribution?.refCode
      ?? (friend as { ref_code?: string | null }).ref_code
      ?? null;
    if (!friendRefCode) {
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        const refreshed = await getFriendById(db, friend.id);
        const refreshedRef = (refreshed as { ref_code?: string | null } | null)?.ref_code ?? null;
        if (refreshedRef) {
          friendRefCode = refreshedRef;
          break;
        }
      }
    }
    // 競合: 停止前に LIFF/OAuth が保存した既存 ref も停止済みなら
    // 使わない。friends.ref_code の停止値は消し、計測・帰属に残さない。
    if (friendRefCode && (await isStoppedEntryRouteRef(db, friendRefCode))) {
      try {
        await db.prepare(
          `UPDATE friends SET ref_code = NULL, updated_at = ? WHERE id = ? AND ref_code = ?`,
        ).bind(jstNow(), friend.id, friendRefCode).run();
      } catch (err) {
        logWebhookStepFailure('friend_ref_code_discard_stopped', err, lineAccountId, event);
      }
      friendRefCode = null;
      stoppedRefDiscarded = true;
    }
    // 候補Bが停止済みで破棄した場合、friends.ref_code の
    // 過去active経路Aへ fallback しない。B由来の follow でAの紹介メッセージ/
    // 専用scenarioが動くのを止める。A の DB 値は正規の履歴のため残すが、
    // 今回の follow では使わない。既存ref由来の破棄では既に null のため no-op。
    if (stoppedRefDiscarded) {
      friendRefCode = null;
    }
    // 候補・既存refが無く自然流入に見えても、同一利用者の
    // 直近の停止試行が抑止台帳にあれば停止由来として抑止する。これで
    // LIFF/callbackと別followが前後・同時に来ても停止由来が共有される。
    // 明示の帰属(候補・既存ref)がある場合はそちらが勝ち、ここでは見ない。
    if (!stoppedRefDiscarded && !currentAttribution && !friendRefCode && lineAccountId && userId) {
      const suppression = await getActiveStopSuppressionSafe(db, lineAccountId, userId);
      // 読めない時は「停止していた」と決めず、送らずにやり直しへ回す。
      if (suppression === 'unknown') stopCheckUnavailable = true;
      else if (suppression) stoppedRefDiscarded = true;
    }
    const referralRoute: EntryRoute | null = friendRefCode
      ? await getEntryRouteByRefCode(db, friendRefCode)
      : null;
    // 停止refを消した後は referralRoute が null になるため、
    // 従来の条件だけでは unknown-route/アカウント共通の友だち追加ルールへ
    // 流れてタグ・シナリオが始まる。破棄した場合は振り分けもアカウント共通
    // シナリオもすべて止める。ref が無い自然流入は従来どおり進める。
    const runAccountScenarios =
      !stoppedRefDiscarded &&
      (!referralRoute || referralRoute.run_account_friend_add_scenarios !== 0);

    // 友だち追加時の配信の振り分け（設計 V2 4-6）。
    //
    // 設定が保存されているアカウントは、相手が「はじめて」か「以前からの友だち・
    // ブロックを解除した人」かを見て、流すシナリオを1本に絞る。
    //
    // **保存されていないアカウントは routed:false が返る。** そのときは下の
    // いままでどおりの経路（有効な friend_add シナリオを全部流す）に落ちる。
    // ここを既定で絞ると、設定していないアカウントで配信が止まる。
    /*
     * 送信権の予約。別webhook IDで並行に届いたfollowは、先に予約を取った
     * 実行だけが振り分け・登録・送信まで進む。取れなかった側は登録自体を
     * 作らず抑止として残す（勝った側が送るため二重にならない）。
     * 予約は振り分けの再送確認より先に取る。確認と登録の間に別の実行が
     * 入ると、送った直後の完了に2件目が被って二重に送ってしまう。
     */
    let sendRight = true;
    let claimedSendRight = false;
    let claimGeneration = 0;
    let claimError = false;
    let fencedOut = false;
    /** 持ち主かどうかを確かめられなかった。奪われたと分かった時とは分ける。 */
    let fenceUnavailable = false;
    /** 送らないと決めた理由。前の実行で結末が決まっていた・送れていた時と、確かめられなかった時も含む。 */
    let sendStop: FollowSendStop | 'already_finished' | 'already_sent' | 'send_claim_unavailable' | null = null;
    /** 前の実行が、このフォローで送れていた数。 */
    let sentBefore = 0;
    /** 再取得した予約に送信開始印が残る場合は、二重送信を防ぐため送らず照合する。 */
    let previousDispatchUnknown = false;
    /*
     * 送信の結末。**「送っていない」と「送ったか分からない」を分ける。**
     * 分けないと、届いたかもしれない実行を自動で送り直して二重に届く。
     *   none      … 外部送信を試みていない
     *   failed    … LINE が断った（届いていない）。自動再送してよい
     *   unknown   … 通信断・タイムアウト・5xx。届いたかもしれない
     *   delivered … 送れた
     */
    const sendState: { outcome: FollowSendOutcome } = { outcome: 'none' };
    /*
     * 1回のfollowで複数の送信を行う（初回案内・紹介リンクの案内・専用シナリオ・
     * クーポン）。**まとめた結末は「不明」を最優先にする。**
     *
     * 1通が送れたからといって、結末の分からない別の1通が「送れていない」に
     * なるわけではない。不明を成功で上書きすると、その実行を送り終えた扱いに
     * して予約を返してしまい、届いていたかもしれない通を次のfollowが送り直す。
     * 優先順位: unknown > delivered > failed > none。
     */
    const SEND_OUTCOME_RANK: Record<FollowSendOutcome, number> = {
      none: 0, failed: 1, delivered: 2, unknown: 3,
    };
    const noteSendOutcome = (outcome: 'delivered' | 'failed' | 'unknown'): void => {
      if (SEND_OUTCOME_RANK[outcome] > SEND_OUTCOME_RANK[sendState.outcome]) {
        sendState.outcome = outcome;
      }
    };
    const currentSendOutcome = (): FollowSendOutcome => sendState.outcome;
    /*
     * 送れたと分かったその場で、**送信の事実だけ**を台帳へ残す。
     * まとめて書く確定が落ちても、この行が再送制限の材料になり、
     * 印の期限が切れたあとの2通目を止める。ここが落ちても送信は続ける
     * （送れたことは変わらないので、記録の失敗で配信を止めない）。
     */
    const noteDelivered = async (): Promise<void> => {
      if (friendAddEventId == null || lineAccountId == null) return;
      try {
        await recordFriendAddDelivery(db, {
          eventId: friendAddEventId,
          lineAccountId,
        });
      } catch (err) {
        logWebhookStepFailure('friend_add_delivery_record', err, lineAccountId, event);
      }
    };
    if (friendAddLedgerUnavailable || stopCheckUnavailable) {
      // 台帳が作れていない＝送信権を持てない。停止したリンクから来たかを確かめられない時も、何も送らない。
      claimError = true;
      sendRight = false;
    } else if (friendAddEventId && lineAccountId) {
      try {
        const claim = await claimFriendAddSendRight(db, {
          lineAccountId,
          friendId: friend.id,
          eventId: friendAddEventId,
        });
        claimedSendRight = claim.held;
        claimGeneration = claim.generation;
        sendRight = claim.held;
        if (claim.held && claim.previousDispatchUnknown) {
          /*
           * 前の持ち主が送信を始めたまま消えていた。届いたかどうか分からない。
           * ここで送り直すと、届いていた人へ2通目が出る。送らない。
           */
          sendRight = false;
          previousDispatchUnknown = true;
        }
      } catch (err) {
        // 予約が取れないときは送らない（fail-closed）。振り分けは抑止側に倒す。
        claimError = true;
        sendRight = false;
        logWebhookStepFailure('friend_add_send_claim', err, lineAccountId, event);
      }
    }
    /**
     * お客さまへ送る直前に、今もフォロー中かを確かめる。確かめられなければ送らない。
     * 前の実行の結末は、この実行が何も書いていない最初の1回だけで見る。
     */
    const confirmRecipient = async (first = false): Promise<boolean> => {
      try {
        const current = await getFollowSendStop(db, {
          lineAccountId, friendId: friend.id, eventId: friendAddEventId,
          occurredAt: toJstString(new Date(event.timestamp)),
        });
        if (first) sentBefore = current.sentCount;
        // 送れた記録があれば、送り始めた印の期限や再送を抑える時間に関係なく送り直さない。
        sendStop = first && current.finished ? 'already_finished' : sentBefore > 0 ? 'already_sent' : current.stop;
      } catch (err) {
        sendStop = 'send_claim_unavailable';
        logWebhookStepFailure('friend_add_send_recipient', err, lineAccountId, event);
      }
      if (sendStop) sendRight = false;
      return sendStop === null;
    };
    // 登録やタグ付けの前にも確かめ、送らない人のシナリオを始めない。
    const mayStart = sendRight;
    await confirmRecipient(true);
    // 元から送らない実行では、その理由を残す。前の実行で終わっている・送れている時だけ、前の結末を守る。
    if (!mayStart && sendStop !== 'already_finished' && sendStop !== 'already_sent') sendStop = null;
    /*
     * **外部効果の直前に必ず通す関門。**
     *
     * 1文で「まだ予約の持ち主か」を確かめ、同時に貸出期限を延ばす
     * （heartbeat）。確認と延長を分けると、確認したあと送信に時間がかかる
     * 間に期限切れとみなされて別の実行に奪われる。ここを通すたびに期限が
     * 延びるので、処理が長引いても奪われない。
     *
     * `external` を渡すと「送り始めた」印も立てる。途中で消えても、
     * 奪った側がこの印を見て送らないため、二重に届かない。
     * 回収済み・確認できないときは送らない（fail-closed）。
     */
    const holdSendRight = async (options?: { external?: boolean }): Promise<boolean> => {
      if (sendRight && options?.external && !(await confirmRecipient())) return false;
      if (!sendRight || friendAddEventId == null || lineAccountId == null) return sendRight;
      try {
        const held = await touchFriendAddSendClaim(db, {
          lineAccountId,
          friendId: friend.id,
          eventId: friendAddEventId,
          generation: claimGeneration,
          markDispatching: options?.external === true,
        });
        if (!held) fencedOut = true;
        return held;
      } catch (err) {
        fencedOut = true;
        fenceUnavailable = true;
        logWebhookStepFailure('friend_add_send_fence', err, lineAccountId, event);
        return false;
      }
    };
    /*
     * LINE へ渡す再試行キー。予約と関門をすり抜けた万一の同時送信でも、
     * 同じキーの2回目は LINE 側で受け付け済みになり二重に届かない。
     * 友だち・用途ごとに決まる値にする（実行が違っても同じキーになる）。
     */
    const sendRetryKey = (purpose: string): string =>
      stableRetryKey(`friend-add:${lineAccountId ?? 'none'}:${friend.id}:${purpose}`);
    let routing: Awaited<ReturnType<typeof applyFriendAddRouting>> | null = null;
    try {
      routing = runAccountScenarios
          ? await applyFriendAddRouting(db, lineAccountId, friend, {
            defaultAccessToken: lineAccessToken,
            workerUrl,
          }, {
            eventId: friendAddEventId,
            entryRouteId: currentAttribution?.entryRouteId ?? referralRoute?.id ?? null,
            sendRight,
            claimError: claimError || sendStop === 'send_claim_unavailable',
            dispatchUnknown: previousDispatchUnknown,
            // 登録・アクションも送信と同じ予約の下で行う。
            fence: holdSendRight,
          })
        : null;
    } catch (err) {
      if (friendAddEventId && lineAccountId) {
        try {
          /*
           * 失敗の記録も、勝った側の結果を上書きしないよう同じ予約の下で書く。
           * 予約を持たずに書くと、回収されたあとの実行が勝った側の
           * `completed` を `failed` に塗り替えてしまう。
           */
          await markFriendAddEventRouting(db, {
            eventId: friendAddEventId,
            lineAccountId,
            status: 'failed',
            fence: claimedSendRight && !claimError && claimGeneration > 0
              ? { friendId: friend.id, generation: claimGeneration }
              : undefined,
          });
        } catch (ledgerErr) {
          logWebhookStepFailure('friend_add_event_mark_failed', ledgerErr, lineAccountId, event);
        }
      }
      throw err;
    }
    let scenarioEnrollmentId = routing?.enrollments[0]?.enrollment.id ?? null;
    let friendAddDeliveryCount = 0;
    let hasRuleTextError = false;
    let hasScenarioDispatchError = false;
    let hasFirstStepConditionUnmatched = false;
    let hasFirstStepScheduledLater = false;
    let hasFirstStepEvaluationFailed = false;
    const noteFirstStepSkipReason = (reason: ImmediateSkipReason): void => {
      if (reason === 'condition_unmatched') hasFirstStepConditionUnmatched = true;
      else if (reason === 'scheduled_later') hasFirstStepScheduledLater = true;
      else if (reason === 'condition_evaluation_failed') hasFirstStepEvaluationFailed = true;
    };

    if (routing?.messageText && !routing.suppressed && sendRight) {
      try {
        const { expandSendCommonVars } = await import('../services/interpolation-context.js');
        const content = await expandSendCommonVars(db, routing.messageText,
          { kind: 'notification', id: routing.ruleId ?? friend.id },
          { lineAccountId, friendId: friend.id, messageType: 'text' });
        if (await holdSendRight({ external: true })) {
          try {
            await lineClient.pushMessage(userId, [buildMessage('text', content)], sendRetryKey(`rule-text:${routing.ruleVersionId}`));
          } catch (error) {
            noteSendOutcome(classifyFollowSendFailure(error));
            throw error;
          }
          noteSendOutcome('delivered');
          friendAddDeliveryCount += 1;
          await noteDelivered();
          await logOutgoingMessage(db, { friendId: friend.id, messageType: 'text', content,
            deliveryType: 'push', source: 'friend_add', lineAccountId });
        }
      } catch (error) {
        hasRuleTextError = true;
        logWebhookStepFailure('friend_add_rule_text', error, lineAccountId, event);
      }
    }

    if (routing?.routed) {
      // 送信権を取れなかった実行は送らずに引く（予約を取った側が送る）。
      for (const { scenarioId, enrollment, resumed } of (sendRight ? routing.enrollments : [])) {
        try {
          // 「前回読んだところから」で再開したぶんは、ここで1通目を出さない。
          // 出すと続きではなく最初の1通がもう一度届く。次の通は
          // next_delivery_at を見て cron が出す。
          if (resumed) {
            hasFirstStepScheduledLater = true;
            continue;
          }
          if (routing.timing !== 'immediate') {
            hasFirstStepScheduledLater = true;
            continue;
          }
          // 回収されていたら古い持ち主として送らない。
          // 送る直前に関門を通す（持ち主の確認・期限の延長・送信の印）。
          if (!(await holdSendRight({ external: true }))) break;
          const sent = await pushImmediateFirstStep(
            db,
            friend.id,
            scenarioId,
            { defaultAccessToken: lineAccessToken, workerUrl },
            {
              enrollment,
              reply: { client: lineClient, replyToken: event.replyToken },
              skipCooldown: true,
              onSendOutcome: noteSendOutcome,
              onSkipReason: noteFirstStepSkipReason,
              // 送達不明のまま cron に送り直させない（二重に届く）。
              unknownSendPolicy: 'stop' as const,
              retryKey: sendRetryKey(`routed:${scenarioId}`),
            },
          );
          if (sent) {
            friendAddDeliveryCount += 1;
            await noteDelivered();
            logger.log("routes_webhook_log");
          }
        } catch (err) {
          hasScenarioDispatchError = true;
          logWebhookStepFailure('routed_scenario_delivery', err, lineAccountId, event);
        }
      }
      if (routing.suppressed) {
        logger.log("routes_webhook_log");
      }
    }

    // 経路がアカウントの友だち追加シナリオを除外した場合は登録しない。振分設定があれば上で選んだ1本だけを使う。
    const scenarios = runAccountScenarios && !routing?.routed ? await getScenarios(db) : [];
    /*
     * 「友だち追加で始まる」は scenario_triggers から引く（128）。
     * 1本のシナリオに複数のきっかけを持たせられるようにしたため、
     * scenarios.trigger_type は判断に使わない。
     */
    const friendAddIds = scenarios.length > 0 ? new Set(await getFriendAddScenarioIds(db)) : new Set<string>();
    // 送信権を取れなかった実行は送らずに引く（予約を取った側が送る）。
    for (const scenario of (sendRight ? scenarios : [])) {
      // 対象アカウントまたは互換用の共通シナリオだけを起動する。
      const scenarioAccountMatch = !scenario.line_account_id || !lineAccountId || scenario.line_account_id === lineAccountId;
      if (friendAddIds.has(scenario.id) && scenarioAccountMatch) {
        try {
          // 回収されていたら古い持ち主として登録も送信もしない。
          // この経路は登録の直後に送るので、送信の印もここで立てる。
          if (!(await holdSendRight({ external: true }))) break;
          // 同じ友だち・シナリオの重複登録は UNIQUE と INSERT OR IGNORE で防ぐ。
          const friendScenario = await enrollFriendInScenario(db, friend.id, scenario.id);
          if (!friendScenario) continue;
          scenarioEnrollmentId ??= friendScenario.id;

          // Immediate delivery: step1 が「now 以前」にスケジュールされる場合のみ
          // replyMessage で即時送信する (reply token は無料・push 枠を消費しない)。
          // - relative + delay_minutes=0 → 即時
          // - elapsed + offset_days=0 + offset_minutes=0 → 即時
          // - absolute_time で過去時刻 → computeNextDeliveryAt が now に clamp するので即時
          // reply 失敗時 (2つ目のシナリオで token 消費済み等) は claim が解放され
          // cron が push で配信する。
          // skipCooldown: 60秒以内の再フォロー (前の enrollment が completed 済み)
          // でも必ず welcome を返す — 旧 webhook 実装のセマンティクスを維持。
          const sent = await pushImmediateFirstStep(
            db,
            friend.id,
            scenario.id,
            { defaultAccessToken: lineAccessToken, workerUrl },
            {
              enrollment: friendScenario,
              reply: { client: lineClient, replyToken: event.replyToken },
              skipCooldown: true,
              onSendOutcome: noteSendOutcome,
              onSkipReason: noteFirstStepSkipReason,
              // 送達不明のまま cron に送り直させない（二重に届く）。
              unknownSendPolicy: 'stop' as const,
              retryKey: sendRetryKey(`scenario:${scenario.id}`),
            },
          );
          if (sent) {
            friendAddDeliveryCount += 1;
            await noteDelivered();
            logger.log("routes_webhook_log");
          }
        } catch (err) {
          hasScenarioDispatchError = true;
          logWebhookStepFailure('scenario_enrollment', err, lineAccountId, event);
        }
      }
    }

    /*
     * 友だち追加URLの付随処理（案内の送信・専用シナリオ）と友だち追加クーポン。
     *
     * **どれも外部送信なので、シナリオ配信と同じ送信権の下で行う。**
     * しかも「まとめて1回だけ確認」では足りない。確認したあと前の送信に
     * 時間がかかると、その間に奪われて双方が送る。**外部効果のひとつ手前で
     * 毎回**関門を通し、そのたびに期限を延ばし、送信の印を立てる。
     *
     * 台帳の確定はここではなく、外部効果を全部終えたあとで行う（下）。
     * 送った結末が出そろってからでないと、送達不明を取りこぼす。
     *  の「停止ref由来で止めた」も、その確定へ持っていく。
     */

    if (referralRoute) {

      if (referralRoute.intro_template_id && await holdSendRight({ external: true })) {
        try {
          const to = { lineAccountId, friendId: friend.id, workerUrl };
          let firstMessage: FirstMessage;
          try {
            firstMessage = await buildFirstMessage(db, { id: referralRoute.id, intro_template_id: referralRoute.intro_template_id }, to);
          } catch (error) {
            noteSendOutcome('failed');
            await notifyFirstMessageUnavailable(db, referralRoute.id, lineAccountId);
            throw error;
          }
          try {
            await lineClient.pushMessage(userId, firstMessage.messages, sendRetryKey(`referral-intro:${referralRoute.id}`));
          } catch (pushErr) {
            // 4xx は届いていない。それ以外は届いたかもしれない（送達不明）。
            noteSendOutcome(classifyFollowSendFailure(pushErr));
            throw pushErr;
          }
          noteSendOutcome('delivered');
          friendAddDeliveryCount += 1;
          await noteDelivered();
          await logFirstMessage(db, firstMessage, to);
          logger.log("routes_webhook_log");
        } catch (err) {
          logWebhookStepFailure('referral_intro_push', err, lineAccountId, event);
        }
      }

      // 経路の専用シナリオも遅延0なら初回文を即送する。replyToken は先の処理で消費済みの可能性があるため、案内文と同じ push を使う。
      if (referralRoute.scenario_id && await holdSendRight()) {
        try {
          const enrollment = await enrollFriendInScenario(db, friend.id, referralRoute.scenario_id);
          logger.log("routes_webhook_log");
          if (enrollment && await holdSendRight({ external: true })) {
            await pushImmediateFirstStep(
              db,
              friend.id,
              referralRoute.scenario_id,
              { defaultAccessToken: lineAccessToken, workerUrl },
              {
                enrollment,
                onSendOutcome: noteSendOutcome,
                // 送達不明のまま cron に送り直させない（二重に届く）。
                unknownSendPolicy: 'stop' as const,
                retryKey: sendRetryKey(`referral-scenario:${referralRoute.scenario_id}`),
              },
            );
          }
        } catch (err) {
          logWebhookStepFailure('referral_scenario_enrollment', err, lineAccountId, event);
        }
      }
    }

    // QRのクーポン: 初めての追加だけ。既存友だちは本人確認済みLIFFで受け取る。
    if (friendKind === 'first_time' && !stoppedRefDiscarded && referralRoute?.coupon_enabled === 1
      && lineAccountId && await holdSendRight({ external: true })) {
      try {
        await sendEntryRouteCoupon(db, referralRoute, friend, async (message, retryKey) => {
          if (!await holdSendRight({ external: true })) {
            throw Object.assign(new Error('entry_coupon_fenced_out'), { friendAddSendAborted: true });
          }
          try {
            await lineClient.pushMessage(userId, [message], retryKey);
          } catch (error) {
            noteSendOutcome(classifyFollowSendFailure(error));
            throw error;
          }
          noteSendOutcome('delivered');
        });
      } catch (error) {
        logWebhookStepFailure('entry_route_coupon', error, lineAccountId, event);
      }
    }

    // NENの友だち追加クーポンは、アカウント別設定が有効な場合だけ初回追加時に発行する。
    // 再フォローとWebhook再送は発行台帳の一意制約でも二重発行を防ぐ。
    if ('first_time' === friendKind && lineAccountId && ecommerce && await holdSendRight({ external: true })) {
      try {
        await issueFriendAddCoupon(db, {
          lineAccountId,
          friendId: friend.id,
          now: new Date(event.timestamp),
        }, {
          createCoupon: (coupon) => createEccubeCoupon(ecommerce.baseUrl, ecommerce.secret, coupon),
          sendText: async (text) => {
            // クーポンの本文も外部送信。直前に関門を通し、結末を分けて残す。
            if (!(await holdSendRight({ external: true }))) {
              // 送信権を失った。**送っていない**ので、クーポンの状態は変えさせない。
              throw Object.assign(new Error('friend_add_coupon_fenced_out'), {
                friendAddSendAborted: true,
              });
            }
            try {
              // 設定画面で書けるクーポン本文にも {{var.*}} を置ける。
              // 消えた共通情報は fail-closed で止める。
              const { expandSendCommonVars } = await import('../services/interpolation-context.js');
              const expanded = await expandSendCommonVars(
                db, text,
                { kind: 'notification', id: 'friend_add_coupon' },
                { lineAccountId, friendId: friend.id },
              );
              await lineClient.pushMessage(userId, [{ type: 'text', text: expanded }], sendRetryKey('coupon'));
            } catch (pushErr) {
              noteSendOutcome(classifyFollowSendFailure(pushErr));
              throw pushErr;
            }
            noteSendOutcome('delivered');
          },
          // 送ったか分からないときは、次の追加で送り直さない（届いていたら2通目になる）。
          classifySendFailure: classifyFollowSendFailure,
        });
      } catch (err) {
        logWebhookStepFailure('friend_add_coupon', err, lineAccountId, event);
      }
    }

    /*
     * 台帳の確定。
     *
     * 予約を持って進んだ実行は、**確定の1文の中で**持ち主かを確かめる
     * （markFriendAddEventRouting の fence）。確かめてから書く2文にすると
     * その隙に回収されて、古い持ち主が結果を上書きできる。
     *
     * 状態と理由の決め方:
     *   送れた                   … completed（再送制限が数える）
     *   送ったか分からない       … partial_failed / delivery_unknown
     *                              **自動再送しない。** 送り直すと二重に届く。
     *   送っていない・断られた   … partial_failed / send_failed（再送できる）
     *   送ってよいか不明         … partial_failed / send_claim_unavailable（やり直しで送る）
     *   条件などで送らなかった   … suppressed（理由つき）
     */
    const deliveryCount = Math.max(sentBefore, friendAddDeliveryCount);
    const delivered = deliveryCount > 0;
    /*
     * **結末の分からない送信が1つでもあれば送達不明。** 別の通が送れていても
     * 変わらない。ここで「送れた」に丸めると予約を返してしまい、不明だった
     * 通を次のfollowが送り直す。
     */
    const deliveryUnknown = currentSendOutcome() === 'unknown';
    const nothingSent = !delivered && ['none', 'failed'].includes(currentSendOutcome());
    /** 送ってよいかを確かめられないまま、1通も送らずに終えた。「送らない」とは決めない。 */
    const undecided = nothingSent && !stoppedRefDiscarded && (claimError || sendStop === 'send_claim_unavailable');
    /** 1通も送らずに終える理由。 */
    const withheld = nothingSent && !undecided ? sendStop : null;
    /** 送れた後に、残りを送るのをやめた。 */
    const stoppedAfterDelivery = delivered && sendStop !== null;
    const actionFailed = (routing?.actionFailureCount ?? 0) > 0;
    const hasDeliveryAttemptError =
      currentSendOutcome() === 'failed'
      || hasFirstStepEvaluationFailed
      || hasRuleTextError
      || hasScenarioDispatchError;
    // 送信失敗や判定エラーが無く、1通目の条件外または時刻指定・遅延配信で見送ったときは
    // 失敗（partial_failed / send_failed）に入れず suppressed＋理由コードで残す。
    const nonFailureSkipCode =
      !delivered
      && !stoppedRefDiscarded
      && !routing?.suppressed
      && !claimError
      && !previousDispatchUnknown
      && sendRight
      && !deliveryUnknown
      && !hasDeliveryAttemptError
        ? (hasFirstStepScheduledLater
          ? 'first_step_scheduled_later'
          : (hasFirstStepConditionUnmatched ? 'first_step_condition_not_met' : null))
        : null;
    const deliveryErrorCode = stoppedAfterDelivery
      ? (deliveryUnknown ? 'delivery_unknown' : null)
      : (stoppedRefDiscarded ? 'entry_route_stopped' : null)
        ?? (undecided ? 'send_claim_unavailable' : withheld)
        ?? routing?.suppressReason
        ?? (previousDispatchUnknown
          ? 'delivery_unknown'
          : (!sendRight && !sendStop
            ? 'duplicate_in_flight'
            : (deliveryUnknown
              ? 'delivery_unknown'
              : (delivered
                ? null
                : (nonFailureSkipCode
                  ?? (hasFirstStepEvaluationFailed ? 'condition_evaluation_failed' : 'send_failed'))))));
    const deliveryStatus = !stoppedAfterDelivery && !undecided
      && (stoppedRefDiscarded || withheld || routing?.suppressed || nonFailureSkipCode !== null)
      ? 'suppressed' as const
      : (delivered ? 'completed' as const : 'partial_failed' as const);
    const ledgerErrorCode = actionFailed ? 'action_failed' : deliveryErrorCode;
    // このフォローの送信がもう終わっているやり直しでは、前の結末を書き換えない。
    let ledgerFinalized = sendStop === 'already_finished';
    let ledgerUnavailable = false;
    if (!ledgerFinalized && friendAddEventId && lineAccountId && !fencedOut) {
      try {
        ledgerFinalized = await markFriendAddEventRouting(db, {
          eventId: friendAddEventId,
          lineAccountId,
          // 停止ref由来で振り分けを止めた場合も suppressed に倒す。
          status: actionFailed
            ? 'partial_failed'
            : deliveryStatus,
          routingRuleId: routing?.ruleId ?? null,
          winningRuleVersionId: routing?.ruleVersionId ?? null,
          errorCode: ledgerErrorCode,
          scenarioEnrollmentId,
          deliveryCount,
          // 処理だけ失敗した場合、再試行完了後は送信側の元の結末へ戻す。
          actionBaseStatus: actionFailed ? deliveryStatus : null,
          actionBaseErrorCode: actionFailed ? deliveryErrorCode : null,
          // 予約を持って進んだ実行だけ、同じ予約の下で確定する。
          fence: claimedSendRight && !claimError && claimGeneration > 0
            ? { friendId: friend.id, generation: claimGeneration }
            : undefined,
        });
        if (!ledgerFinalized) {
          // 回収されていた。勝った側が確定するのでここでは何も書かない。
          fencedOut = true;
          logger.warn("friend_add_ledger_finalize_fenced_out_send_right_revoked");
        }
      } catch (err) {
        ledgerUnavailable = true;
        logWebhookStepFailure('friend_add_event_mark_complete', err, lineAccountId, event);
      }
    }

    /*
     * 予約の解放。
     *
     * 台帳を確定できて、かつ**送達不明でない**ときだけ返す。
     * 送達不明のまま返すと、次のfollowが予約を取って送り直し、
     * 二重に届く。掴んだまま残し、TTL を過ぎるまで別の実行を止める。
     * 確定できなかった実行（送信後にDBが落ちた等）も掴んだままにする。
     */
    if (
      claimedSendRight && !claimError && ledgerFinalized && !deliveryUnknown
      // 前の持ち主が送り始めた印が残っている予約は返さない。返すと次の
      // follow が取って送り直し、届いていた人へ2通目が出る。
      && !previousDispatchUnknown
      && friendAddEventId && lineAccountId
    ) {
      try {
        await releaseFriendAddSendRight(db, {
          lineAccountId,
          friendId: friend.id,
          eventId: friendAddEventId,
          generation: claimGeneration,
        });
      } catch (err) {
        logWebhookStepFailure('friend_add_send_release', err, lineAccountId, event);
      }
    }

    // イベントバス発火: friend_add（replyToken は Step 0 で使用済みの可能性あり）
    await replay('fireEvent:4',()=>fireEvent(db, 'friend_add', {
      sourceEventId: event.webhookEventId,
      sourceKind: 'line_webhook',
      occurredAt: new Date(event.timestamp).toISOString(),
      friendId: friend.id,
      eventData: {
        displayName: friend.display_name,
        friendKind,
        attributionStatus: currentAttribution ? 'captured' : 'unavailable',
      },
    }, lineAccessToken, lineAccountId, execution));
    // 送ってよいかを確かめられず1通も送っていない受信と、結末を台帳へ残せなかった受信は、成功にしない。
    // 成功にすると、やり直しが来ず、届かないまま・「処理中」のまま終わる。
    if (undecided || ledgerUnavailable || (nothingSent && !stoppedRefDiscarded && fenceUnavailable)) throw new Error('friend_add_result_unconfirmed');
    return;
}
