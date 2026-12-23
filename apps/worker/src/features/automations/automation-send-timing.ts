import type { AutomationActionContext } from './automation-engine.js';

/** 予約の確定と空きの案内。遅れても役に立つので、やり直しの予定時刻では止めない。 */
const STILL_USEFUL_EVENTS = new Set<unknown>(['restaurant.reservation.created', 'restaurant.waitlist.invited']);

/**
 * この送信のもとになった友だち追加の時刻と、送る予定だった時刻。
 *
 * 友だち追加の時刻は台帳の値を使い、台帳に行が無ければ受信から引き継いだ値を使う。
 * 予定の時刻は、やり直しならその時刻、それ以外は直前までの「待つ」が明けた時刻。
 * どちらも無い、起きてすぐの送信は、実行を作った時刻を予定とみなす（作った後に止まり、復元の後に動き出す分）。
 */
export async function automationSendTiming(
  context: Pick<AutomationActionContext, 'db' | 'runId' | 'inputEvent' | 'retryAt'>,
): Promise<{ followedAt: string | null; dueAt: string | null }> {
  const run = await context.db.prepare(
    `SELECT r.created_at,
        (SELECT e.occurred_at FROM friend_add_events e
          WHERE e.line_account_id = r.line_account_id AND e.webhook_event_id = r.source_event_id) AS followed_at,
        (SELECT MAX(json_extract(s.output_json, '$.resumeAt')) FROM automation_run_steps s
          WHERE s.automation_run_id = r.id AND s.action_type = 'wait' AND s.status = 'success') AS waited_until
       FROM automation_runs r WHERE r.id = ?`,
  ).bind(context.runId).first<{ created_at: string; followed_at: string | null; waited_until: string | null }>();
  const stillUseful = STILL_USEFUL_EVENTS.has(context.inputEvent.type);
  const handed = typeof context.inputEvent.__followedAt === 'string' ? context.inputEvent.__followedAt : null;
  return {
    followedAt: context.inputEvent.type === 'friend_add' ? run?.followed_at ?? handed ?? run?.created_at ?? null : null,
    dueAt: (stillUseful ? null : context.retryAt) ?? run?.waited_until ?? (stillUseful ? null : run?.created_at) ?? null,
  };
}
