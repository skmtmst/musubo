import { BLOCKED_FRIEND_CODE, wasStartedBeforeRestore, type NotSentResult } from '../../services/blocked-friend-send-stop.js';

/** 実行の処理へ渡る値のうち、時刻を決めるのに使う分。 */
interface TimingSource { db: D1Database; runId: string; inputEvent: Record<string, unknown> }

/** 予約の確定と空きの案内。遅れても役に立つので、実行を作った時刻では止めない。 */
const STILL_USEFUL_EVENTS = new Set<unknown>(['restaurant.reservation.created', 'restaurant.waitlist.invited']);

/** 担当者がやり直しを押した時刻を、実行の入力に残す名前。 */
export const OPERATOR_RETRY_KEY = '__operatorRetryAt';

/** 外へ出す出来事から、実行のために控えた値を外す。 */
export function withoutTimingNotes(event: Record<string, unknown>): Record<string, unknown> {
  const { __followedAt: _followedAt, [OPERATOR_RETRY_KEY]: _operatorRetryAt, ...rest } = event;
  return rest;
}

/**
 * この処理のもとになった友だち追加の時刻と、動かす予定だった時刻。
 *
 * 友だち追加の時刻は台帳の値を使い、台帳に行が無ければ受信から引き継いだ値を使う。
 * 予定の時刻は、直前までの「待つ」が明ける予定か、担当者がやり直しを押した時刻の遅い方。
 * どちらも無ければ、実行を作った時刻。処理をつかんだ時刻や自動の再試行の時刻は、もとの予定では
 * ないので使わない（遅れて拾った古い案内が、新しい案内に見えてしまう）。
 */
export async function automationSendTiming(
  context: TimingSource,
): Promise<{ followedAt: string | null; dueAt: string | null }> {
  const run = await context.db.prepare(
    `SELECT r.created_at,
        (SELECT e.occurred_at FROM friend_add_events e
          WHERE e.line_account_id = r.line_account_id AND e.webhook_event_id = r.source_event_id) AS followed_at,
        (SELECT MAX(COALESCE(json_extract(s.output_json, '$.dueAt'), json_extract(s.output_json, '$.resumeAt'))) FROM automation_run_steps s
          WHERE s.automation_run_id = r.id AND s.action_type = 'wait' AND s.status = 'success') AS waited_until
       FROM automation_runs r WHERE r.id = ?`,
  ).bind(context.runId).first<{ created_at: string; followed_at: string | null; waited_until: string | null }>();
  const text = (value: unknown) => typeof value === 'string' ? value : null;
  const handed = text(context.inputEvent.__followedAt);
  const retried = text(context.inputEvent[OPERATOR_RETRY_KEY]);
  const waited = run?.waited_until ?? null;
  const latest = retried && waited ? (Date.parse(retried) > Date.parse(waited) ? retried : waited) : retried ?? waited;
  return {
    followedAt: context.inputEvent.type === 'friend_add' ? run?.followed_at ?? handed ?? run?.created_at ?? null : null,
    dueAt: latest ?? (STILL_USEFUL_EVENTS.has(context.inputEvent.type) ? null : run?.created_at ?? null),
  };
}

const NOT_STARTED: NotSentResult = { code: BLOCKED_FRIEND_CODE, message: '始めなかった（ブロック中に予定が過ぎたため）' };

/**
 * シナリオ・リマインダを始める直前に確かめる。登録すると予定が今から数え直され、配る側では
 * 復元より前の案内だと分からなくなるので、登録の前に止める。
 */
export async function notStartedAfterRestore(
  context: TimingSource, friendId: string,
): Promise<NotSentResult | null> {
  return await wasStartedBeforeRestore(context.db, { friendId, ...await automationSendTiming(context) }) ? NOT_STARTED : null;
}
