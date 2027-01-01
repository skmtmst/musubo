import { CouponDeliveryBlockedError } from './coupon-delivery-error.js';
import { pauseScenarioForCoupon } from './coupon-scenario-pause.js';
import { jstCalendar as japanCalendar } from '@line-crm/shared';
export { messageToLogPayload } from './message-log-payload.js';
import { messageToLogPayload } from './message-log-payload.js';
export { expandVariables } from './message-interpolation.js';
import { expandVariables } from './message-interpolation.js';
import { logger } from '@line-crm/shared/server';
import { resolveMetadata } from './step-metadata.js';
export { resolveMetadata } from './step-metadata.js';
import { isFriendDeliverySuppressed } from '@line-crm/db/src/friend-delivery-consents.js';
import { createBroadcastRetryKey } from '../features/broadcasts/broadcast-retry-key/index.js';
import { reserveOutboundSend, hashOutboundPayload, completeOutboundSendStatement, failOutboundSend, isUnsentScenarioCouponFailure } from './outbound-idempotency.js';
import { decorateTapExtras } from './tap-extra-links.js';
import { friendSharedLinkResolver } from './shared-link-values.js';
import { notifyTapExtrasSkipped } from '../features/scenarios/scenario-tap-extras/index.js';
import { extractFlexAltText } from '../utils/flex-alt-text.js';
// メッセージの組み立ては一斉配信と共有する。ここからも取れるようにしておく（呼び出し側が多い）。
import { buildMessage } from './line-message.js';
export { buildMessage };
import { resolveSendInterpolationExtra } from './interpolation-context.js';
import {
  getFriendScenariosDueForDelivery,
  getStepsForDelivery,
  advanceFriendScenario,
  completeFriendScenario,
  isFriendAddScenarioBlocked,
  wasBeforeRestore,
  pauseFriendScenario,
  claimFriendScenarioForDelivery,
  recoverStuckDeliveries,
  pauseFriendScenarioDelivery,
  getFriendById,
  normalizeFriendLineUserId,
  jstNow,
  computeNextDeliveryAt,
  scenarioStepExists,
  addTagToFriend,
  scenarioTagCondition,
  type DeliveryMode,
  type Friend,
  listLineAccountsWithTenantStatus,
  recordSkippedDelivery,
} from '@line-crm/db';
import { isOperationCapabilityStopped } from '@line-crm/db';


import type { LineClient } from '@line-crm/line-sdk';
import { isStoppedTenantStatus } from './tenant-runtime-status.js';
import type { Message } from '@line-crm/line-sdk';
import { jitterDeliveryTime, addJitter, sleep } from './stealth.js';
import { getSendPermissionForAccount, type SendPermissionCache } from './send-entitlements.js';
import {
  SUPPORTED_CONDITION_TYPES,
  type ConditionType,
  isSupportedConditionType,
  evaluateAudienceCondition,
  evaluateStepConditions,
  evaluateCondition,
} from './step-condition.js';
export { SUPPORTED_CONDITION_TYPES, type ConditionType, isSupportedConditionType, evaluateCondition };
import { runScenarioActions, resumePreviousScenario, type RunActionRowsOptions } from '../features/scenarios/scenario-actions/index.js';
import { moveAfterCompletion } from './scenario-completion-move.js';
import { sendScenarioMessages, stopForeignScenarioDelivery } from './scenario-send.js';
import { featureJobCanRun } from './feature-enforcement.js';

import { parseQuestion, buildQuestionMessages, questionInterpolationContent } from '../features/scenarios/scenario-question/index.js';
import { expandDateVariables } from './interpolation-date.js';

const MAX_SENDS_PER_CRON = 40; // Cloudflare 無料枠の50問い合わせに対し、ほかの処理の余裕を残す。
const MAX_ATTEMPTS_PER_CRON = 40; // 条件による省略や失敗も CPU と D1 を使うため、処理予算に含める。

export function getLineApiErrorStatus(err: unknown): number | null {
  if (err instanceof CouponDeliveryBlockedError) return err.status;
  if (!(err instanceof Error)) return null;
  const match = err.message.match(/^LINE API error:\s+(\d{3})\b/);
  return match ? Number(match[1]) : null;
}

export function isPermanentLineDeliveryError(err: unknown): boolean {
  const status = getLineApiErrorStatus(err);
  return status !== null && status >= 400 && status < 500 && ![408, 409, 429].includes(status);
}

export async function processStepDeliveries(
  db: D1Database,
  lineClient: LineClient,
  workerUrl?: string,
  credentialKey?: string,
): Promise<void> {
  const accountsWithStatus = await listLineAccountsWithTenantStatus(db);
  const tenantStatusByAccount = new Map(
    accountsWithStatus.map((account) => [account.id, account.tenant_status]),
  );
  // アカウントの稼働状態（X-1）。止めているアカウントの配信は
  // 「送らなかった」として pause して一覧に残す。
  const activeByAccount = new Map(
    accountsWithStatus.map((account) => [account.id, Boolean(account.is_active)]),
  );
  // 中断した delivering は active だけの取得で取り残されるため、5分後に実行権を回復する。送信予約は同じ LINE キーを使い、24時間超の結果不明は人の確認へ残す。
  const recovered = await recoverStuckDeliveries(db);
  if (recovered > 0) {
    logger.warn("services_step_delivery_warn");
  }

  const now = jstNow();
  const sendPermissions: SendPermissionCache = new Map();
  const dueFriendScenarios = await getFriendScenariosDueForDelivery(
    db,
    now,
    MAX_ATTEMPTS_PER_CRON,
  );

  let sendCount = 0;
  let attemptCount = 0;
  for (let i = 0; i < dueFriendScenarios.length; i++) {
    if (sendCount >= MAX_SENDS_PER_CRON || attemptCount >= MAX_ATTEMPTS_PER_CRON) break;
    const fs = dueFriendScenarios[i];
    attemptCount++;
    try {
      // 機能オフ中はclaimせずactiveのまま残す。再オンで再開する。
      // アカウント未割当の旧行は持ち主が分からないため従来どおり進める。
      const ownerRow = await db
        .prepare(`SELECT line_account_id FROM scenarios WHERE id = ?`)
        .bind(fs.scenario_id)
        .first<{ line_account_id: string | null }>();
      if (
        ownerRow?.line_account_id
        && activeByAccount.get(ownerRow.line_account_id) === false
      ) {
        // アカウント停止中（X-1）。claim せず、送らなかった記録を残して
        // 配列から外す。再開後も自動では送り直さない（pause で止める）。
        try {
          await recordSkippedDelivery(db, {
            lineAccountId: ownerRow.line_account_id,
            kind: 'scenario_step',
            refId: fs.id,
            title: `friend_scenario:${fs.scenario_id}`,
          });
        } catch (skipError) {
          logger.error("step_delivery.record_feature_skip_failed");
        }
        await db.prepare(
          `UPDATE friend_scenarios
              SET confirmation_revision = confirmation_revision + 1, status = 'paused', pause_reason = 'account_inactive',
                  next_delivery_at = NULL, updated_at = ?
            WHERE id = ? AND status = 'active'`,
        ).bind(now, fs.id).run();
        continue;
      }
      if (ownerRow?.line_account_id && isStoppedTenantStatus(tenantStatusByAccount.get(ownerRow.line_account_id))) {
        // 停止中の期限到達は一時停止し、復旧後に古い通知を自動送信しない。
        await db.prepare(
          `UPDATE friend_scenarios
              SET confirmation_revision = confirmation_revision + 1, status = 'paused', pause_reason = 'tenant_suspended',
                  next_delivery_at = NULL, updated_at = ?
            WHERE id = ? AND status = 'active'`,
        ).bind(now, fs.id).run();
        continue;
      }
      if (ownerRow?.line_account_id && !await featureJobCanRun(db, { accountId: ownerRow.line_account_id, featureId: 'scenarios', job: 'scenario deliveries' })) {
        continue;
      }
      // 緊急停止 : scenario_dispatch が止まっている統括は claim せず
      // active のまま残す。復旧すれば next_delivery_at を過ぎた分から順に届く。
      // アカウント未割当の旧行はグローバル停止 (*) だけに従う。
      if (await isOperationCapabilityStopped(db, ownerRow?.line_account_id ?? null, 'scenario_dispatch')) {
        continue;
      }
      // 短時間の集中を避けるため、配信間に小さいランダム遅延を入れる。
      if (i > 0) {
        await sleep(addJitter(50, 200));
      }
      const sent = await processSingleDelivery(db, lineClient, fs, workerUrl, sendPermissions, credentialKey);
      if (sent) sendCount++;
    } catch (err) {
      logger.error("step_delivery.deliver_step_failed");
      // 不正宛先・本文・チャネルなどの恒久4xxは無限に回復しない。408/409/429は一時失敗として既存の5分回復を保つ。
      if (isPermanentLineDeliveryError(err)) {
        await pauseFriendScenarioDelivery(db, fs.id);
        logger.warn("step_delivery.deliver_permanent_failed");
      }
      // Continue with next one.
    }
  }
}

/** 同じアカウントの購読はその友だちを使い、UUID 連携ならシナリオ所属側の友だちへ解決する。follow 前の所属なしはその文脈のトークンで1回試し、恒久4xxなら停止する。明示的な別所属に連携先がなければ既定トークンで送らない。 */
export async function resolveScenarioDeliveryFriend(
  db: D1Database,
  enrolledFriend: Friend,
  scenarioAccountId: string | null,
): Promise<Friend | null> {
  if (!scenarioAccountId || enrolledFriend.line_account_id === scenarioAccountId) {
    return enrolledFriend;
  }

  if (enrolledFriend.user_id) {
    const linked = await db
      .prepare(
        `SELECT * FROM friends
         WHERE user_id = ? AND line_account_id = ?
         ORDER BY is_following DESC, updated_at DESC
         LIMIT 1`,
      )
      .bind(enrolledFriend.user_id, scenarioAccountId)
      .first<Friend>();
    if (linked) return linked.is_following ? normalizeFriendLineUserId(linked) : null;
  }

  return enrolledFriend.line_account_id === null ? enrolledFriend : null;
}

const hashMessages = (messages: Message[]): Promise<string> => hashOutboundPayload(JSON.stringify(messages));

/** 前の版は、予約より少し前の時刻で資格を作っていた。 */
const EARLIER_SECONDS = 5;

/**
 * 送り直しの中身を、最初に送り始めた時刻で作り直す。
 * 前の版が残した予約は、前の版の作り方で控えと一致した時だけその中身を使う。一致しなければ、呼ぶ側の照合で止まる。
 */
async function composeReserved<T extends { messages: Message[] }>(
  reserved: { created_at: string; payload_hash: string }, compose: (startedAt: Date, trackShared?: boolean) => Promise<T>,
): Promise<T> {
  const startedAt = Date.parse(reserved.created_at);
  const current = await compose(new Date(startedAt));
  if (await hashMessages(current.messages) === reserved.payload_hash) return current;
  for (let second = 0; second <= EARLIER_SECONDS; second += 1) {
    const earlier = await compose(new Date(startedAt - second * 1000), false);
    if (await hashMessages(earlier.messages) === reserved.payload_hash) return earlier;
  }
  return current;
}

async function processSingleDelivery(
  db: D1Database,
  lineClient: LineClient,
  fs: {
    id: string;
    friend_id: string;
    scenario_id: string;
    current_step_order: number;
    status: string;
    next_delivery_at: string | null;
    published_version_id?: string | null;
    started_at: string;
  },
  workerUrl?: string,
  sendPermissions?: SendPermissionCache,
  credentialKey?: string,
): Promise<boolean> {
  // 課金の状態（トライアル終了・解約）で配信が止まっている統括は送らない。
  // 予約は触らず（claim もしない）、次の cron でまた確かめる。プランを選べば続きから届く。
  const scenarioAccount = await db
    .prepare('SELECT line_account_id FROM scenarios WHERE id = ?')
    .bind(fs.scenario_id)
    .first<{ line_account_id: string | null }>();
  const permission = await getSendPermissionForAccount(db, scenarioAccount?.line_account_id ?? null, sendPermissions);
  if (!permission.allowed) return false;

  // 並行 Worker の二重送信を防ぐため、楽観ロックで実行権を取る。
  const claimed = await claimFriendScenarioForDelivery(db, fs.id, fs.current_step_order);
  if (!claimed) return false;

  const enrolledFriend = await getFriendById(db, fs.friend_id);
  if (!enrolledFriend) {
    await completeFriendScenario(db, fs.id);
    return false;
  }

  // アカウント固定のシナリオは、その所属の本人とトークンを使うため delivery_mode と一緒に取得する。
  const scenarioRow = await db
    .prepare(
      `SELECT delivery_mode, line_account_id, audience_condition_json,
              on_complete_mode, on_complete_scenario_id
         FROM scenarios WHERE id = ?`,
    )
    .bind(fs.scenario_id)
    .first<{
      delivery_mode: DeliveryMode;
      line_account_id: string | null;
      audience_condition_json: string | null;
      on_complete_mode: string | null;
      on_complete_scenario_id: string | null;
    }>();
  if (!scenarioRow) {
    await completeFriendScenario(db, fs.id);
    return false;
  }

  if (scenarioRow.line_account_id && enrolledFriend.line_account_id !== scenarioRow.line_account_id
    && await stopForeignScenarioDelivery(db, { scenarioId: fs.scenario_id, friendId: fs.friend_id })) return false;

  const friend = await resolveScenarioDeliveryFriend(
    db,
    enrolledFriend,
    scenarioRow.line_account_id,
  );
  if (!friend) {
    await pauseFriendScenarioDelivery(db, fs.id);
    logger.warn("step_delivery.resolve_friend_failed");
    return false;
  }
  if (await isFriendDeliverySuppressed(db, friend.id)) {
    await pauseFriendScenarioDelivery(db, fs.id);
    return false;
  }
  if (!friend.is_following || await isFriendAddScenarioBlocked(db, fs.id)
    || await wasBeforeRestore(db, friend.id, fs.next_delivery_at)) {
    await completeFriendScenario(db, fs.id);
    return false;
  }

  // 開始後の編集を混ぜないよう、購読に固定した公開版だけを読む。版がなければ live へ戻らず停止する。下書きの通は先に除き、次の公開通をそのまま探せるようにする。
  const source = await getStepsForDelivery(db, fs.scenario_id, fs.published_version_id ?? null);
  if (!source) {
    await pauseFriendScenarioDelivery(db, fs.id);
    logger.warn("step_delivery.resolve_published_steps_failed");
    return false;
  }
  const steps = source.steps.filter((s) => (s.is_draft ?? 0) === 0);
  if (steps.length === 0) {
    await completeFriendScenario(db, fs.id);
    return false;
  }

  /*
   * シナリオ全体の配信対象。
   *
   * 購読したあとに条件から外れることがある（タグを外した、対応マークが
   * 変わった等）。外れた人には**送らずに止める**。完了にしないのは、
   * 条件に戻ったときに人が再開できるようにするため。
   */
  const audienceResult = await evaluateAudienceCondition(db, fs.friend_id, source.audienceConditionJson);
  if (!audienceResult.matched) {
    await pauseFriendScenarioDelivery(db, fs.id);
    return false;
  }

  // computeNextDeliveryAt は「JST clock-time を UTC として表現する Date」前提
  // (setHours/getDate が JST clock 通りに動くようにオフセット済みの Date)。
  // fs.started_at は "+09:00" 付き ISO で本物の UTC instant として parse されるため、
  // +9h ずらして JST clock-time 表現に揃える必要がある。
  const enrolledAtDate = japanCalendar(new Date(new Date(fs.started_at).getTime()));
  const nowJstDate = japanCalendar();
  const nextDeliveryFor = (step: { delay_minutes: number; offset_days: number | null; offset_minutes: number | null; delivery_time: string | null }): Date =>
    computeNextDeliveryAt(
      { delivery_mode: source.deliveryMode },
      step,
      { enrolledAt: enrolledAtDate, previousDeliveredAt: nowJstDate, now: nowJstDate },
    );
  // 終了後の処理も固定した版の値で決める。開始後に変えた値は次版の購読から使う。
  const onComplete = {
    on_complete_mode: source.onCompleteMode,
    on_complete_scenario_id: source.onCompleteScenarioId,
  };

  // 通番は削除で飛ぶ場合があるため、現在の値より大きい最初の通を選ぶ。
  const currentStep = steps.find((s) => s.step_order > fs.current_step_order);

  if (!currentStep) {
    await finishScenario(db, fs.id, fs.scenario_id, fs.friend_id, onComplete, {executorDependencies:{credentialEncryptionKey:credentialKey}});
    return false;
  }


  /*
   * 1通ごとの分岐条件と配信対象の絞り込み（即時配信と同じ共通関数で判定する）。
   *
   * 分岐条件に合わなければ指定ステップまたは次通へ進める。
   * 配信対象から外れている人には、この通だけ送らずに次へ進める。止めないのは、
   * 「今回はこの人向けではない」だけであって、シナリオそのものを降りた
   * わけではないため。Lステップの「配信対象の絞り込み」と同じ扱い。
   */
  const stepCondition = await evaluateStepConditions(db, fs.friend_id, currentStep);
  if (!stepCondition.matched) {
    if (stepCondition.reason === 'branch_unmatched') {
      if (currentStep.next_step_on_false !== null && currentStep.next_step_on_false !== undefined) {
        const jumpStep = steps.find((s) => s.step_order === currentStep.next_step_on_false);
        if (jumpStep) {
          const jitteredDate = jitterDeliveryTime(nextDeliveryFor(jumpStep));
          // 次の取得で指定した遷移先を選ぶため、その直前の通番まで進める。現在通のままでは順番の次へ送ってしまう。
          await advanceFriendScenario(db, fs.id, jumpStep.step_order - 1, jitteredDate.toISOString().slice(0, -1) + '+09:00');
          return false;
        }
      }
      const nextIndex = steps.indexOf(currentStep) + 1;
      if (nextIndex < steps.length) {
        const nextStep = steps[nextIndex];
        const jitteredDate = jitterDeliveryTime(nextDeliveryFor(nextStep));
        await advanceFriendScenario(db, fs.id, currentStep.step_order, jitteredDate.toISOString().slice(0, -1) + '+09:00');
      } else {
        await completeFriendScenario(db, fs.id);
      }
      return false;
    }
    const skipIndex = steps.indexOf(currentStep) + 1;
    if (skipIndex < steps.length) {
      const jitteredDate = jitterDeliveryTime(nextDeliveryFor(steps[skipIndex]));
      await advanceFriendScenario(
        db,
        fs.id,
        currentStep.step_order,
        jitteredDate.toISOString().slice(0, -1) + '+09:00',
      );
    } else {
      await finishScenario(db, fs.id, fs.scenario_id, fs.friend_id, onComplete, {executorDependencies:{credentialEncryptionKey:credentialKey}});
    }
    return false;
  }

  // 実際に配信するアカウント。リンクの所有アカウント計算
  // (下の decorateForFriendPush 呼び出し)と同じ値を使う。
  const friendAccountId = friend.line_account_id;
  const deliveryAccountId = scenarioRow.line_account_id ?? friendAccountId;

  // 通の文面・質問は公開時に確定した写しを使う（351）。配信時に templates 表を
  // 読み直さないので、公開後の template 編集は固定済みの購読へ混入しない。
  //
  // テンプレートの公開版をシナリオの持ち主アカウントだけで解決するのは、
  // 公開時の写し作り（packages/db/src/scenarios.ts の版snapshot）へ移した。
  // 配信時にはもう templates 表を読まないので、ここでは解決しない。
  const resolved = {
    messageType: currentStep.message_type,
    messageContent: currentStep.message_content,
    templateIdAtSend: currentStep.template_id_at_send ?? null,
    questionJson: currentStep.question_json ?? null,
  };


  const resolvedMeta = await resolveMetadata(db, friend);
  const friendWithMeta = { ...friend, metadata: resolvedMeta } as Parameters<typeof expandVariables>[1];
  // 今送る質問の前文・本文だけを解決する。選択後の返信は押した時点で解決する。
  const question = parseQuestion(resolved.questionJson);
  const extra = await resolveSendInterpolationExtra(
    db, friend.id,
    question ? questionInterpolationContent(resolved.questionJson) : resolved.messageContent,
    { kind: 'scenario', id: fs.id },
  );
  const { decorateForFriendPush } = await import('./auto-track.js');
  // live 側の通IDは履歴づけの控え。消されたあとは版所有の通IDに倒す。
  // 質問の回答受け・アクション・ログの突き合わせは、live が残っている間は
  // 従来どおり live の通IDで行う。
  const liveStepId = (await scenarioStepExists(db, currentStep.live_step_id ?? null))
    ? currentStep.live_step_id!
    : null;
  /*
   * 送る中身は、渡した時刻だけで決まる。
   *
   * 日付の差し込みと計測リンクの本人資格には時刻が入る。予定時刻ではなく
   * 実際に送り始めた時刻を使い、送り直しでは最初に送り始めた時刻を渡す。
   * 「いま」を使うと送り直しのたびに中身が変わり、同じ送信だと確かめられない。
   */
  const compose = async (startedAt: Date, trackShared = true): Promise<{ messages: Message[]; extrasSkipped: boolean }> => {
    if (!question) {
      const content = expandVariables(resolved.messageContent, friendWithMeta, workerUrl, resolved.messageType, { ...extra, deliveredAt: startedAt });
      // 即時初回文と同じ計測リンク・署名付き本人情報の加工を使い、リンク所有者を実際の送信アカウントへ合わせる。
      const tracked = await decorateForFriendPush(db, resolved.messageType, content, workerUrl, {
        lineAccountId: deliveryAccountId ?? null,
        friendId: friend.id,
        sourceContent: resolved.messageContent,
        resolveShared: trackShared ? friendSharedLinkResolver(extra, startedAt) : undefined,
        issuedAt: startedAt,
      });
      return { messages: [buildMessage(tracked.messageType, tracked.content)], extrasSkipped: tracked.extrasSkipped === true };
    }
    // 前文があるぶん複数通になる。差し込みは前文にも効かせるので、質問は差し込みのあとに組み立てる。
    const built: Message[] = buildQuestionMessages(
      {
        ...question,
        intro: question.intro
          ? expandVariables(question.intro, friendWithMeta, workerUrl, 'text', { ...extra, deliveredAt: startedAt })
          : question.intro,
        text: expandVariables(question.text, friendWithMeta, workerUrl, 'text', { ...extra, deliveredAt: startedAt }),
      },
      // 押し口は、どちらの通IDを載せたかが分かる形で渡す。
      //
      // 文字列で渡すと `toQuestionStepRef` が無条件に旧形（下書きの通ID）
      // として扱う。下書きを消したあとは版所有の通ID（`<版ID>:<通番>`）が
      // 入るので、旧形として送ると受信側の `parseQuestionPostback` が
      // 「旧形にコロンは入らない」で弾き、押しても無反応になる。
      // 下書き削除後も配信が続くのはこの票で新しく作った振る舞いなので、
      // その経路の押し口もここで揃える。
      liveStepId
        ? { kind: 'live' as const, stepId: liveStepId }
        : { kind: 'version' as const, stepId: currentStep.id },
    );
    if (!JSON.stringify(built).includes('"tapExtras"')) return { messages: built, extrasSkipped: false };
    const decorated = await decorateTapExtras(db, built, workerUrl || '', deliveryAccountId ?? null);
    const { appendFriendToTrackedLinks } = await import('./auto-track.js');
    return { messages: JSON.parse(await appendFriendToTrackedLinks(db, JSON.stringify(decorated), workerUrl || '', friend.id, startedAt)) as Message[], extrasSkipped: false };
  };
  // 別アカウントの送信を防ぐため、友だちの所属に合う LINE クライアントを使う。
  let deliveryClient = lineClient;
  if (deliveryAccountId) {
    const { getLineAccountById } = await import('@line-crm/db');
    const account = await getLineAccountById(db, deliveryAccountId, credentialKey);
    if (!account) {
      await pauseFriendScenarioDelivery(db, fs.id);
      logger.warn("step_delivery.resolve_account_failed");
      return false;
    }
    const { LineClient: LC } = await import('@line-crm/line-sdk');
    deliveryClient = new LC(account.channel_access_token);
  }
  // 実行・友だち・固定版の通・開始時刻から同じUUIDを作る。
  // 再開で変わる予定時刻や文面をキーへ混ぜない。
  const sendKey = await createBroadcastRetryKey('scenario-step', fs.id, friend.id, currentStep.id, fs.started_at);
  const previous = await db.prepare(`SELECT status,created_at,payload_hash,failure_code,response_id,completed_at FROM outbound_send_requests WHERE idempotency_key=?`)
    .bind(sendKey).first<{status:'in_progress'|'failed'|'unknown'|'succeeded';created_at:string;payload_hash:string;failure_code:string|null;response_id:string|null;completed_at:string|null}>();
  if (previous && previous.status !== 'succeeded'
      && !isUnsentScenarioCouponFailure(previous)
      && (!Number.isFinite(Date.parse(previous.created_at)) || Date.now()-Date.parse(previous.created_at) >= 24*60*60_000)) {
    const at = new Date().toISOString();
    await db.batch([
      db.prepare(`UPDATE outbound_send_requests SET status='unknown',failure_code='LINE_RETRY_KEY_EXPIRED',
        retryable=0,next_retry_at=NULL,last_failed_at=?,updated_at=?,lease_token=NULL,lease_expires_at=NULL
        WHERE idempotency_key=? AND status!='succeeded'`).bind(at,at,sendKey),
      db.prepare(`UPDATE friend_scenarios SET confirmation_revision = confirmation_revision + 1, status='paused',pause_reason='delivery_unconfirmed',updated_at=? WHERE id=? AND status='delivering'`).bind(jstNow(),fs.id),
    ]);
    return false;
  }
  const now = new Date();
  const first = previous ? await composeReserved(previous, compose) : await compose(now);
  // 1通も送っていないと分かっている通は、始め直す時刻の中身で送る。古い資格は期限が切れていることがある。
  const restarted = previous && isUnsentScenarioCouponFailure(previous) ? await compose(now) : null;
  const reservation = await reserveOutboundSend(db, {
    key:sendKey,channel:'line',resourceId:`scenario-step:${fs.id}:${currentStep.id}`,
    lineAccountId:deliveryAccountId,payloadHash:await hashMessages(first.messages),
    ...(restarted ? {restartPayloadHash:await hashMessages(restarted.messages)} : {}),
    retryInProgress:true,renewInProgressLease:true,now:now.toISOString(),
  });
  if (reservation.kind === 'conflict' || reservation.kind === 'unknown' || reservation.kind === 'failed') {
    await db.prepare(`UPDATE friend_scenarios SET confirmation_revision = confirmation_revision + 1, status='paused',pause_reason='delivery_unconfirmed',updated_at=? WHERE id=? AND status='delivering'`).bind(jstNow(),fs.id).run();
    return false;
  }
  if (reservation.kind === 'in_progress') return false;
  const { messages, extrasSkipped } = restarted && reservation.kind === 'retry' && reservation.restartedUnsentCouponWindow ? restarted : first;
  if (reservation.kind !== 'replay') {
    try {
      const sent = await sendScenarioMessages(db, { scenarioId: fs.scenario_id, friendId: fs.friend_id, recipientId: friend.id }, messages,
        { via: 'push', client: deliveryClient, to: friend.line_user_id, retryKey: sendKey });
      if (!sent) {
        // 一度も送っていない予約だけを戻す。前の試行がある時は、届いたかどうかの確かめに任せる。
        if (reservation.kind === 'acquired') await failOutboundSend(db, { key: sendKey, leaseToken: reservation.leaseToken,
          status: 'failed', code: 'SCENARIO_RECIPIENT_UNAVAILABLE', retryable: true, nextRetryAt: null, now: new Date().toISOString() });
        return false;
      }
    } catch (error) {
      if (!(error instanceof CouponDeliveryBlockedError)) throw error;
      const neverSent = reservation.kind === 'acquired' || reservation.restartedUnsentCouponWindow === true;
      await pauseScenarioForCoupon(db, fs.id, { key: sendKey, leaseToken: reservation.leaseToken, neverSent });
      return false;
    }
    if (extrasSkipped) await notifyTapExtrasSkipped(db, { scenarioId: fs.scenario_id, versionStepId: currentStep.id, stepNumber: source.steps.indexOf(currentStep) + 1, lineAccountId: deliveryAccountId ?? null });
    // 台帳のresponse_idは内部の受理記録ID。LINE要求IDを捏造しない。
    // 履歴と受理記録を同じbatchで残し、回復時は外へ送り直さず進行だけ続ける。
    await db.batch([
      ...messages.map((sent,index) => {
        const payload = messageToLogPayload(sent);
        return db.prepare(`INSERT OR IGNORE INTO messages_log
          (id,friend_id,direction,message_type,content,broadcast_id,scenario_step_id,scenario_version_step_id,source,template_id_at_send,line_account_id,created_at)
          VALUES (?,?,'outgoing',?,?,NULL,?,?,'scenario',?,?,?)`)
          .bind(`scenario:${sendKey}:${index}`,friend.id,payload.messageType,payload.content,liveStepId,currentStep.id,resolved.templateIdAtSend,deliveryAccountId,jstNow());
      }),
      completeOutboundSendStatement(db,{key:sendKey,responseId:`scenario:${sendKey}`,now:new Date().toISOString()}),
    ]);
  }


  const currentIndex = steps.indexOf(currentStep);
  const nextStep = currentIndex + 1 < steps.length ? steps[currentIndex + 1] : null;

  /*
   * この通に「送信後 一時停止」が付いていたら、次へ進めずに止める。
   *
   * 体調の記録をお願いして返事を待つ、といった流れで要る。止めておけば、
   * 返事が来てから人が再開できる。列が無かったころは送ったら必ず次へ進み、
   * 返事を待つあいだにも次の通が届いていた。
   *
   * 止めるのは送ったあと。送る前に止めると、この通そのものが届かない。
   */
  if ((currentStep.after_send ?? 'continue') === 'pause') {
    await pauseFriendScenario(db, fs.id, currentStep.step_order);
  } else if (nextStep) {
    const jitteredDate = jitterDeliveryTime(nextDeliveryFor(nextStep));
    await advanceFriendScenario(db, fs.id, currentStep.step_order, jitteredDate.toISOString().slice(0, -1) + '+09:00');
  } else {

    await finishScenario(db, fs.id, fs.scenario_id, fs.friend_id, onComplete, {executorDependencies:{credentialEncryptionKey:credentialKey}});
  }

  // 到達タグ付与 (advance / complete の後 = 再送が起きてもタグ付与は影響しない順序)
  // 失敗してもログに残すだけで配信フローは止めない。
  if (currentStep.on_reach_tag_id) {
    try {
      await addTagToFriend(db, friend.id, currentStep.on_reach_tag_id, { onlyIf: scenarioTagCondition(fs.scenario_id, currentStep.on_reach_tag_id, friend.id) });
    } catch (err) {
      logger.error("step_delivery.attach_reach_tag_failed");
    }
  }

  /*
   * この通に紐づくアクション。
   *
   * 進行を決めたあとに動かす。先に動かすと、アクションが購読を止めたのに
   * そのあとの advance が起こして、止めたつもりが進む。
   *
   * 失敗しても配信フローは止めない（runScenarioActions が中で握りつぶす）。
   */
  await runScenarioActions(db, {
    scenarioId: fs.scenario_id,
    hook: 'step_sent',
    friendId: friend.id,
    stepId: liveStepId ?? currentStep.id,
    accountId: deliveryAccountId,
    sourceEventId: `scenario-step:${fs.id}:${currentStep.id}:${fs.next_delivery_at}`,
    executorDependencies: {resolveLineAccessToken:async()=> 'existing-client',createLineClient:()=>deliveryClient},
  });

  return true;
}

/**
 * 最終コンテンツを配り終えたあとの処理。
 *
 * Lステップの「最終コンテンツ配信後の処理」にあたる。
 *   pause           … 止める（これまでと同じ）
 *   resume_previous … 割り込む前に読んでいたシナリオへ戻す
 *   move            … 別のシナリオへ移す
 *
 * どれを選んでいても、まず完了にしてからアクションを動かす。完了にする前に
 * 別シナリオへ移すと、並行を許さない設定のときに「まだ読んでいる」と見なされて
 * 移動そのものが弾かれる。
 */
export async function finishScenario(
  db: D1Database,
  enrollmentId: string,
  scenarioId: string,
  friendId: string,
  scenario: { on_complete_mode: string | null; on_complete_scenario_id: string | null },
  runtime: RunActionRowsOptions = {},
): Promise<void> {
  const mode = scenario.on_complete_mode ?? 'pause';

  await completeFriendScenario(db, enrollmentId);

  try {
    if (mode === 'resume_previous') {
      await resumePreviousScenario(db, friendId, scenarioId);
    } else if (mode === 'move') {
      await moveAfterCompletion(db, { enrollmentId, scenarioId, targetId: scenario.on_complete_scenario_id, friendId });
    }
  } catch (err) {
    logger.error("step_delivery.start_completion_scenario_failed");
  }

  await runScenarioActions(db, {
    scenarioId,
    hook: 'scenario_completed',
    friendId,
    ...runtime,
    sourceEventId: `scenario-complete:${enrollmentId}`,
  });
}
