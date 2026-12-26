import { BLOCKED_FRIEND_CODE, wasStartedBeforeRestore, type NotSentResult } from '../../services/blocked-friend-send-stop.js';

/** 実行の処理へ渡る値のうち、時刻を決めるのに使う分。 */
interface TimingSource { db: D1Database; runId: string; inputEvent: Record<string, unknown> }

/** 予約の確定と空きの案内。遅れても役に立つので、実行を作った時刻では止めない。 */
const STILL_USEFUL_EVENTS = new Set<unknown>(['restaurant.reservation.created', 'restaurant.waitlist.invited']);

/** 実行の入力に控える「もとの予定」の名前。 */
const PLANNED_KEY = '__plannedAt';

/**
 * 「もとの予定」を書く SQL の代入。値を1つ渡す。
 *
 * いまの処理が予定どおり動いていたらいつだったかを、実行に1つだけ持つ。書くのは「待つ」と担当者の再開だけで、
 * 起こす時刻（resume_at）と同じ UPDATE に入れる。処理の途中のどこで止まっても、工程の状態から逆算せずに済む。
 * 自動の再試行と外の受理待ちは、同じ案内のやり直しで新しい予定ではないので、書かない。
 */
export const SET_PLANNED_AT = `input_event_json = CASE WHEN json_valid(input_event_json)
  THEN json_set(input_event_json, '$.${PLANNED_KEY}', ?) ELSE input_event_json END`;

/** 外へ出す出来事から、実行のために控えた値を外す。 */
export function withoutTimingNotes(event: Record<string, unknown>): Record<string, unknown> {
  const { __followedAt: _followedAt, [PLANNED_KEY]: _plannedAt, ...rest } = event;
  return rest;
}

/** 時刻を決めるのに使う、実行の控え。 */
async function readTiming(db: D1Database, runId: string) {
  return db.prepare(
    `SELECT r.created_at, waits.until AS waited_until,
        CASE WHEN json_valid(r.input_event_json) THEN json_extract(r.input_event_json, '$.${PLANNED_KEY}') END AS planned_at,
        (SELECT e.occurred_at FROM friend_add_events e
          WHERE e.line_account_id = r.line_account_id AND e.webhook_event_id = r.source_event_id) AS followed_at
       FROM automation_runs r
       LEFT JOIN (SELECT automation_run_id, MAX(json_extract(output_json, '$.resumeAt')) AS until FROM automation_run_steps
         WHERE automation_run_id = ? AND action_type = 'wait' AND status = 'success' GROUP BY automation_run_id) waits ON waits.automation_run_id = r.id
      WHERE r.id = ?`,
  ).bind(runId, runId).first<{ created_at: string; waited_until: string | null; planned_at: string | null; followed_at: string | null }>();
}

/**
 * この実行の、いまの処理のもとの予定。控えが無い実行は、明けた「待つ」の時刻か、作った時刻とみなす。
 * 控えの無い実行は、まだ一度も待っていないか、控えを持つ前のコードで待ちに入った物。
 */
export async function automationPlannedAt(db: D1Database, run: { id: string; created_at: string }): Promise<string> {
  const timing = await readTiming(db, run.id);
  return timing?.planned_at ?? timing?.waited_until ?? run.created_at;
}

/**
 * この処理のもとになった友だち追加の時刻と、動かす予定だった時刻。
 *
 * 友だち追加の時刻は台帳の値を使い、台帳に行が無ければ受信から引き継いだ値を使う。
 * 予約の確定と空きの案内は、「待つ」を挟んだ時だけ予定の時刻を見る。
 */
export async function automationSendTiming(context: TimingSource): Promise<{ followedAt: string | null; dueAt: string | null }> {
  const timing = await readTiming(context.db, context.runId);
  const handed = typeof context.inputEvent.__followedAt === 'string' ? context.inputEvent.__followedAt : null;
  const dueAt = timing?.planned_at ?? timing?.waited_until ?? timing?.created_at ?? null;
  return {
    followedAt: context.inputEvent.type === 'friend_add' ? timing?.followed_at ?? handed ?? timing?.created_at ?? null : null,
    dueAt: STILL_USEFUL_EVENTS.has(context.inputEvent.type) && !timing?.waited_until ? null : dueAt,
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
