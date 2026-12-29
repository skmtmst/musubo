import type { ConversionDecisionGuard } from './types.js';

/** 待ち行列に残す、付けずに終えた理由。 */
export const CONVERSION_DECISION_CHANGED = '成果が却下されたか、判断が変わったため、付けませんでした';

/**
 * 成果の判断が、確かめた時の版のままか。musubo の承認が付けるマイルを書く文の条件に、どの道でもこれを入れる。
 * 却下か別の版になっている時だけ止める。成果の行が削除された後は、止める判断が無いので付ける。
 */
const CONVERSION_DECISION_SQL =
  "NOT EXISTS (SELECT 1 FROM conversion_events WHERE id = ? AND NOT (approval_status IS 'approved' AND approved_at IS ?))";
const decisionBinds = (guard: ConversionDecisionGuard) => [guard.eventId, guard.decidedAt];

/** 値の並びを、承認が版のままの時だけ入る形にする。条件が無い時は、いつもの VALUES。 */
export function guardedValues(count: number, guard: ConversionDecisionGuard | null | undefined): { sql: string; binds: Array<string | null> } {
  const marks = Array.from({ length: count }, () => '?').join(', ');
  if (!guard) return { sql: `VALUES (${marks})`, binds: [] };
  return { sql: `SELECT ${marks} WHERE ${CONVERSION_DECISION_SQL}`, binds: decisionBinds(guard) };
}

export async function conversionDecisionHolds(db: D1Database, guard: ConversionDecisionGuard): Promise<boolean> {
  return await db.prepare(`SELECT 1 AS found WHERE ${CONVERSION_DECISION_SQL}`).bind(...decisionBinds(guard)).first() !== null;
}

const field = (name: string) => `json_extract(CASE WHEN json_valid(e.metadata) THEN e.metadata END, '$.${name}')`;

/**
 * 待ち行列の出来事が musubo の承認から生まれた物なら、その承認。外から届いた物は null で、判断と照らさない。
 * 出どころ・きっかけ・成果の番号・版・相手が、承認した時に残した記録と全部そろう物だけを通す。
 * 承認の処理は記録を残してから積むので、記録より先にあった出来事は、そろっていても外から届いた物とみなす。
 */
export async function ownApprovalOf(db: D1Database, engagementEventId: string): Promise<ConversionDecisionGuard | null> {
  const own = await db.prepare(
    `SELECT ${field('conversionEventId')} AS event_id, ${field('decisionVersion')} AS version
       FROM engagement_events e
      WHERE e.id = ? AND e.source = 'affiliate_conversion' AND e.event_type = 'affiliate_conversion_approved'
        AND e.source_event_id = ${field('conversionEventId')} || ':' || ${field('decisionVersion')}
        AND EXISTS (SELECT 1 FROM mileage_programs p JOIN engagement_events record ON record.program_id = p.id
          AND record.idempotency_key = 'affiliate-conversion:' || ${field('conversionEventId')} || ':approved:' || ${field('decisionVersion')}
          WHERE record.actor_friend_id = e.actor_friend_id AND julianday(record.created_at) <= julianday(e.created_at))`,
  ).bind(engagementEventId).first<{ event_id: string; version: string }>();
  return own && { eventId: own.event_id, decidedAt: own.version === 'legacy-approved' ? null : own.version };
}
