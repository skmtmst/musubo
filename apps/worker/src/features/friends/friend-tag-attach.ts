import { logger } from '@line-crm/shared/server';
import { detachTagWithReceipt, emitTagChange } from './friend-tag-events.js';
import {
  conditionHolds,
  enrollFriendInScenario,
  jstNow,
  enqueueMileageEvent,
  getTagAddedScenarioIdsForAccount,
  createNotification,
  claimFriendTagSideEffectRun,
  canAutoRetryFriendTagSideEffect,
  getFriendTagSideEffectRun,
  isFriendTagSideEffectStuck,
  listUnfinishedFriendTagSideEffectRuns,
  markFriendTagSideEffectCompleted,
  markFriendTagSideEffectFailed,
  friendTagSideEffectFailureReason,
  friendTagSideEffectOpenStatements,
  FRIEND_TAG_SIDE_EFFECT_STEPS,
  type FriendTagSideEffectStep,
  type WriteCondition,
} from '@line-crm/db';
import { recordConversionSourceEvent } from '@line-crm/db';

import { fireEvent } from '../../services/event-bus.js';
import { pushImmediateFirstStep, type ImmediatePushContext } from '../../services/immediate-first-step.js';


// タグ付与時だけシナリオ登録と tag_change を発火し、繰り返し付与による副作用の重複を防ぐ。手動操作は毎クリックの signal なので分ける。自動経路はこの関数を使う。push があれば遅延0の初回メッセージを即送し、なければ cron に委ねる。付与後の失敗は工程別台帳へ未完了として残し、未完了だけを再開する。外部へ出る event_tag_change は結果不明なら再実行しない。自動回復できない行は通知センターへ残し、静かな欠落を防ぐ。

/** 工程1本の中身。走り直しでも同じ本体を、同じ assignedAt で呼ぶ。 */
interface StepDefinition {
  run(
    db: D1Database,
    friendId: string,
    tagId: string,
    assignedAt: string,
    push?: ImmediatePushContext,
  ): Promise<void>;
  /**
   * 新規付与の1回目で落ちたとき、呼び出し口まで例外を投げ直すか。
   *
   * マイルは元から `.catch` で握って先へ進めていたので、その扱いを保つ
   * (台帳には failed として残るので、握り潰しにはならない)。
   */
  propagatesFailure: boolean;
  /** 通知に出す工程の呼び名。 */
  label: string;
}

const STEP_DEFINITIONS: Record<FriendTagSideEffectStep, StepDefinition> = {
  mileage: {
    propagatesFailure: false,
    label: 'マイルの記録',
    async run(db, friendId, tagId, assignedAt) {
      await enqueueMileageEvent(db, {
        eventType: 'tag_added',
        source: 'tag',
        // 冪等キーに付与時刻が入る。走り直しでは台帳の assigned_at を渡すので
        // 同じキーになり、同じ出来事が二重に積まれない。
        sourceEventId: `${friendId}:${tagId}:${assignedAt}`,
        friendId,
        subjectKey: tagId,
        metadata: { tagId },
        occurredAt: assignedAt,
      });
    },
  },

  /*
   * 「このタグが付いたら始まる」は scenario_triggers から引く（128）。
   * 1本のシナリオが複数のタグで始まる形も作れるようになったので、
   * scenarios.trigger_tag_id は判断に使わない。
   * 友だちと同じアカウント・全体共通の公開済みだけを始める。
   * 共通タグをきっかけにした別組織のシナリオは混ぜない。
   */
  scenario_enroll: {
    propagatesFailure: true,
    label: 'シナリオ登録',
    async run(db, friendId, tagId, _assignedAt, push) {
      const friend = await db
        .prepare(`SELECT line_account_id FROM friends WHERE id = ?`)
        .bind(friendId)
        .first<{ line_account_id: string | null }>();
      for (const scenarioId of await getTagAddedScenarioIdsForAccount(db, tagId, friend?.line_account_id ?? null)) {
        const existing = await db
          .prepare(`SELECT id FROM friend_scenarios WHERE friend_id = ? AND scenario_id = ?`)
          .bind(friendId, scenarioId)
          .first();
        // 既に登録済みのシナリオは飛ばす。途中で落ちた一巡を走り直しても、
        // 済んだ分は増えない。ここと部分UNIQUE索引が二重登録を防ぐ。
        if (!existing) {
          const enrollment = await enrollFriendInScenario(db, friendId, scenarioId);
          if (push) {
            await pushImmediateFirstStep(db, friendId, scenarioId, push, { enrollment });
          }
        }
      }
    },
  },

  event_tag_change: {
    propagatesFailure: true,
    label: 'タグ変化イベントの発火',
    async run(db, friendId, tagId, assignedAt) {
      await emitTagChange(db, friendId, tagId, 'add', assignedAt);
    },
  },
};

/** 台帳への書き込みは本題を巻き添えにしない。落ちても記録だけ残して先へ進む。 */
async function recordLedger(what: string, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    logger.error("services_friend_tag_attach_failed");
  }
}

/**
 * 止まった行を、運用者が見る場所へ1件出す。
 *
 * 止まるのは「自動では走り直さない状態になった」ときだけなので、1つの工程に
 * つき1回しか出ない (次の呼び出しは予約が取れず、ここへ来ない)。
 *
 * 通知センター (channel='dashboard') は既に画面がある口で、category='error' は
 * 絞り込みに出る。ここに出しておけば、台帳を SQL で直に引かなくても
 * 「何が走らなかったか」に気づける。
 */
async function notifyIfStuck(
  db: D1Database,
  friendId: string,
  tagId: string,
  step: FriendTagSideEffectStep,
): Promise<void> {
  try {
    const run = await getFriendTagSideEffectRun(db, friendId, tagId, step);
    if (!run || !isFriendTagSideEffectStuck(run)) return;
    // 台帳の last_error には前の版が残した例外の文があり得るので、お知らせへは写さない。
    const reason = friendTagSideEffectFailureReason(step);

    const friend = await db
      .prepare(`SELECT line_account_id FROM friends WHERE id = ?`)
      .bind(friendId)
      .first<{ line_account_id: string | null }>();

    await createNotification(db, {
      eventType: 'friend_tag_side_effect_stuck',
      title: 'タグ付与後の処理が止まっています',
      body:
        `${STEP_DEFINITIONS[step].label}が止まりました。自動では走り直しません。` +
        `タグは付いたままなので、確認して進めてください。理由: ${reason}`,
      channel: 'dashboard',
      category: 'error',
      lineAccountId: friend?.line_account_id ?? null,
      metadata: JSON.stringify({
        friendId,
        tagId,
        stepKey: step,
        status: run.status,
        attemptCount: run.attempt_count,
        lastError: reason,
      }),
    });
  } catch (error) {
    // ここで投げると、止まったことを知らせられないうえに呼び出し口まで
    // 巻き添えにする。台帳には残っているので、記録を出して先へ進む。
    logger.error("services_friend_tag_attach_failed");
  }
}

type StepOutcome =
  /** 走って済んだ。 */
  | 'completed'
  /** 走って落ちた。 */
  | 'failed'
  /** 走らせなかった (予約が取れない・走り直してよい状態でない・上限)。 */
  | 'skipped';

/**
 * 工程を1本、**予約を取ってから**走らせる。
 *
 * 予約 (claimFriendTagSideEffectRun) が遷移条件と上限を1回の条件付き UPDATE で
 * 見るので、同時に2本来ても勝った側だけが副作用へ進む。
 */
async function claimAndRunStep(
  db: D1Database,
  friendId: string,
  tagId: string,
  step: FriendTagSideEffectStep,
  assignedAt: string,
  push: ImmediatePushContext | undefined,
): Promise<{ outcome: StepOutcome; error: unknown | null }> {
  let claim;
  try {
    claim = await claimFriendTagSideEffectRun(db, friendId, tagId, step, assignedAt);
  } catch (error) {
    // 予約が取れたか分からない。走らせない。行は元の状態で残るので、
    // 次にこの経路へ来たときに拾える。
    logger.error("services_friend_tag_attach_failed");
    return { outcome: 'failed', error };
  }

  if (claim === 'not_claimable') return { outcome: 'skipped', error: null };
  if (claim === 'missing') {
    return { outcome: 'failed', error: new Error('タグ付与後の工程記録が見つかりません。処理を確認してください') };
  }

  try {
    await STEP_DEFINITIONS[step].run(db, friendId, tagId, assignedAt, push);
  } catch (error) {
    logger.error("services_friend_tag_attach_failed", {
      failedCount: 1,
      failureKind: error instanceof TypeError ? 'type_error' : 'error',
    });
    await recordLedger(step, () =>
      markFriendTagSideEffectFailed(db, friendId, tagId, step, assignedAt),
    );
    await notifyIfStuck(db, friendId, tagId, step);
    return { outcome: 'failed', error };
  }
  await recordLedger(step, () => markFriendTagSideEffectCompleted(db, friendId, tagId, step, assignedAt));
  return { outcome: 'completed', error: null };
}

export interface FriendTagSideEffectRetryResult {
  /** 走り直した工程の数。 */
  retried: number;
  /** そのうち、また落ちた工程の数。 */
  failed: number;
}

/**
 * この (友だち, タグ) で未了のまま残っている工程だけを走り直す。
 *
 * 呼び口はふたつ。
 *  - 同じ経路へもう一度来たとき (attachTagAndFireSideEffects の changes=0 側)
 *  - 未了の行を listPendingFriendTagSideEffectRuns で拾った掃除口
 *
 * ここは**例外を投げない**。走り直しは、たまたま通りかかった別の呼び出しに
 * 相乗りして行う後始末であり、失敗させて呼び出し口の本題を巻き添えにしない。
 * 失敗は台帳の failed と console.error、止まったなら通知センターに残る。
 */
export async function retryFriendTagSideEffects(
  db: D1Database,
  friendId: string,
  tagId: string,
  push?: ImmediatePushContext,
): Promise<FriendTagSideEffectRetryResult> {
  let unfinished;
  try {
    unfinished = await listUnfinishedFriendTagSideEffectRuns(db, friendId, tagId);
  } catch (error) {
    logger.error("services_friend_tag_attach_failed");
    return { retried: 0, failed: 0 };
  }

  const result: FriendTagSideEffectRetryResult = { retried: 0, failed: 0 };
  for (const run of unfinished) {
    // 安いふるい。明らかに走り直さない行で予約を叩かない。
    // **守りの正本は予約の SQL** で、ここを通っても取れなければ走らない。
    if (!canAutoRetryFriendTagSideEffect(run)) continue;
    // 冪等キーは付与のときの時刻でなければならない。台帳の assigned_at を使う。
    const { outcome, error } = await claimAndRunStep(
      db,
      friendId,
      tagId,
      run.step_key,
      run.assigned_at,
      push,
    );
    if (outcome === 'skipped') continue;
    result.retried += 1;
    if (error !== null) result.failed += 1;
  }
  return result;
}

export async function attachTagAndFireSideEffects(
  db: D1Database,
  friendId: string,
  tagId: string,
  push?: ImmediatePushContext,
  onlyIf?: WriteCondition,
): Promise<{ added: boolean; refused?: boolean }> {
  const assignedAt = jstNow();
  // 付与と工程宣言を1つのbatchへ入れる。中断・保存失敗で台帳なしの新規タグを残さない。
  const results = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO friend_tags(friend_id,tag_id,assigned_at) ${onlyIf ? `SELECT ?,?,? WHERE ${onlyIf.sql}` : 'VALUES (?,?,?)'}`)
      .bind(friendId,tagId,assignedAt,...(onlyIf?.binds ?? [])),
    ...friendTagSideEffectOpenStatements(db,{friendId,tagId,assignedAt},true),
  ]);
  const result = results[0];
  const added = (result.meta?.changes ?? 0) > 0;

  if (!added && onlyIf && !await conditionHolds(db, onlyIf)) return { added: false, refused: true };
  if (!added) {
    // 付与は前に済んでいる。前回落ちたままの工程があれば、それだけ走り直す。
    // 台帳に未了が無ければ何も走らないので、従来どおり静かに戻る。
    await retryFriendTagSideEffects(db, friendId, tagId, push);
    return { added: false };
  }

  // 1本落ちても残りは走らせる。工程どうしは独立していて、シナリオ登録が
  // 落ちたことを理由に tag_change まで止める必要はない。
  let propagated: unknown | null = null;
  for (const step of FRIEND_TAG_SIDE_EFFECT_STEPS) {
    const { error } = await claimAndRunStep(db, friendId, tagId, step, assignedAt, push);
    if (error !== null && STEP_DEFINITIONS[step].propagatesFailure && propagated === null) {
      propagated = error;
    }
  }
  // 新規付与を成果計測へ接続する。地点がなければ何もしない。
  // 友だちの所属アカウントはサービス側で台帳から解決する。
  //
  // 工程台帳(friend_tag_side_effect_runs)の工程としては開かない。工程の一覧は
  // packages/db 側の FRIEND_TAG_SIDE_EFFECT_STEPS と migration 376 が正本で、
  // この票の所有パスの外にある。計上の重複排除は trackConversion の冪等キーが
  // 受け持つので、走り直しの台帳が無くても二重計上にはならない。
  // 落ちた場合は記録だけ残して先へ進む(付与の本題を巻き添えにしない)。
  try {
    await recordConversionSourceEvent(db, {
      sourceType: 'tag_added',
      friendId,
      sourceEventId: `${friendId}:${tagId}:${assignedAt}`,
      metadata: { tagId },
    });
  } catch (error) {
    logger.error("services_friend_tag_attach_failed");
  }

  // 従来どおり、シナリオ登録と tag_change の失敗は呼び出し口へ知らせる。
  if (propagated !== null) throw propagated;

  return { added: true };
}

// 自動判定から外れたタグを解除し、付与時と同じく automation / webhook / scoring に
// 状態変化を知らせる。DELETE の changes を見ることで再同期を冪等に保つ。
export async function detachTagAndFireSideEffects(
  db: D1Database,
  friendId: string,
  tagId: string,
  sourceEventId?: string,
  onlyIf?: WriteCondition,
): Promise<{ removed: boolean; refused?: boolean }> {
  if (sourceEventId) return detachTagWithReceipt(db, friendId, tagId, sourceEventId, onlyIf);
  const result = await db
    .prepare(`DELETE FROM friend_tags WHERE friend_id = ? AND tag_id = ?${onlyIf ? ` AND ${onlyIf.sql}` : ''}`)
    .bind(friendId, tagId, ...(onlyIf?.binds ?? []))
    .run();
  const removed = (result.meta?.changes ?? 0) > 0;
  if (!removed) return { removed: false, refused: Boolean(onlyIf && !await conditionHolds(db, onlyIf)) };

  await emitTagChange(db, friendId, tagId, 'remove', crypto.randomUUID());
  return { removed: true };
}
