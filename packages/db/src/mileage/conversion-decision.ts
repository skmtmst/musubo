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

/** 値の並びを、承認が版のままの時だけ入る形にする。also はほかに足す条件。条件が無い時は、いつもの VALUES。 */
export function guardedValues(
  count: number,
  guard: ConversionDecisionGuard | null | undefined,
  also?: { sql: string; binds: unknown[] },
  expressions?: string[],
): { sql: string; binds: unknown[] } {
  const marks = (expressions ?? Array.from({ length: count }, () => '?')).join(', ');
  const conditions = [...(guard ? [CONVERSION_DECISION_SQL] : []), ...(also ? [also.sql] : [])];
  if (!conditions.length) return { sql: `VALUES (${marks})`, binds: [] };
  return {
    sql: `SELECT ${marks} WHERE ${conditions.join(' AND ')}`,
    binds: [...(guard ? decisionBinds(guard) : []), ...(also?.binds ?? [])],
  };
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

/** 手で取消をした付与（台帳の［取り消す］が残す逆向きの行）。却下・取消条件・返却の逆向きの行とは出どころで分かれる。 */
const MANUALLY_REVOKED_SQL = `FROM mileage_ledger g
  JOIN mileage_ledger r ON r.reverses_entry_id = g.id AND r.source = 'admin_void'
 WHERE g.program_id = ? AND g.entry_type = 'grant' AND g.source = 'affiliate_conversion'`;

/**
 * その成果の「案件のマイル」を、前の承認の時にスタッフが手で取消をしたか。
 * 案件のマイルの行は、成果の番号そのものと「affiliate-conversion-grant:<成果>:<版>」の鍵を持ち、決めごとの番号を持たない。
 */
export async function conversionGrantManuallyRevoked(db: D1Database, programId: string, conversionEventId: string): Promise<boolean> {
  const keyHead = `affiliate-conversion-grant:${conversionEventId}:`;
  const found = await db.prepare(
    `SELECT 1 AS found ${MANUALLY_REVOKED_SQL}
        AND g.source_event_id = ? AND g.mileage_rule_id IS NULL
        AND substr(g.idempotency_key, 1, length(?)) = ?
      LIMIT 1`,
  ).bind(programId, conversionEventId, keyHead, keyHead).first();
  return found !== null;
}

/**
 * その成果の承認で、同じ決めごとから同じ人へ付けた分を、前の承認の時にスタッフが手で取消をしたか。
 * 付けたきっかけが musubo の承認の出来事で、同じ成果の物だけを数える（外から同じ形で届いた出来事は数えない）。
 * 同じ人は、同じ友だちか、今の本人（統合先）に付けた分か、今その本人に統合されている友だちに付けた分。
 * 統合の前に友だちへ付けて取消をした分も、統合の後に同じ人として数える。統合を解いた友だちは、別の人として数えない。
 */
export async function conversionRuleGrantManuallyRevoked(db: D1Database, input: {
  programId: string;
  ruleId: string;
  conversionEventId: string;
  beneficiaryUserId: string | null;
  beneficiaryFriendId: string;
}): Promise<boolean> {
  const head = `${input.conversionEventId}:`;
  const rows = await db.prepare(
    `SELECT g.engagement_event_id AS engagement_event_id ${MANUALLY_REVOKED_SQL}
        AND g.mileage_rule_id = ?
        AND substr(g.source_event_id, 1, length(?)) = ?
        AND g.engagement_event_id IS NOT NULL
        AND (g.beneficiary_friend_id = ?
             OR (? IS NOT NULL AND (g.beneficiary_user_id = ?
                  OR g.beneficiary_friend_id IN (SELECT id FROM friends WHERE user_id = ?))))`,
  ).bind(input.programId, input.ruleId, head, head,
    input.beneficiaryFriendId, input.beneficiaryUserId, input.beneficiaryUserId, input.beneficiaryUserId)
    .all<{ engagement_event_id: string }>();
  for (const row of rows.results) {
    if ((await ownApprovalOf(db, row.engagement_event_id))?.eventId === input.conversionEventId) return true;
  }
  return false;
}
