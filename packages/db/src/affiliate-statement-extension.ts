import { STATEMENT_NOTICE_PENDING_CODE } from './affiliate-payouts.js';

/** 期限を延ばした操作の記録の名前。画面の「いつ延ばしたか」も、この記録から読む。 */
export const STATEMENT_EXTENSION_ACTION = 'affiliate.statement.extend';
/** 期限を延ばしたことで役目を終えた知らせ。延ばした後の知らせと重ねて送らない。 */
export const STATEMENT_NOTICE_REPLACED_CODE = 'STATEMENT_NOTICE_REPLACED';

interface NoticeRow { key: string; resourceId: string; payloadHash: string }

/**
 * 期限が切れた明細の期限を延ばす。番号・金額・ファイルには触らない。
 * 期限が画面で見た値のままで、今も切れている時だけ書き、操作の記録と知らせの用意を同じまとまりで残す。
 * どれか1つでも書けなければ、期限も変わらない。延ばせた時だけ true を返す。
 * 知らせの2行は、この回の操作の記録が書けた時（＝この回の期限の書き換えが勝った時）だけ書く。期限の値で比べると、
 * 同じ日に延ばした別の人の書いた期限とも一致してしまい、負けた人が勝った人の知らせを閉じるため。
 */
export async function extendAffiliateStatement(
  db: D1Database,
  input: {
    tenantId: string; lineAccountId: string; statementId: string;
    expectedExpiresAt: string; expiresAt: string; now: string;
    actorId: string; actorRole: string;
    /** 延ばした後に送る知らせと、その前の期限で使っていた知らせ。 */
    notice: NoticeRow; previousNotice: NoticeRow;
  },
): Promise<boolean> {
  const { statementId, expiresAt, now, notice, previousNotice } = input;
  const auditId = crypto.randomUUID();
  const insertNotice = `INSERT INTO outbound_send_requests
       (idempotency_key, channel, resource_id, payload_hash, line_account_id, status,
        failure_code, attempt_count, retryable, last_failed_at, created_at, updated_at)
     SELECT ?, 'line', ?, ?, ?, 'failed', ?, 1, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM audit_events WHERE id = ?)`;
  const results = await db.batch([
    db.prepare(
      `UPDATE affiliate_statements SET expires_at = ?
        WHERE id = ? AND organization_id = ? AND line_account_id = ?
          AND status = 'generated' AND file_checksum IS NOT NULL
          AND expires_at = ? AND expires_at <= ?`,
    ).bind(expiresAt, statementId, input.tenantId, input.lineAccountId, input.expectedExpiresAt, now),
    db.prepare(
      `INSERT INTO audit_events (id, tenant_id, line_account_id, category, actor_principal_id, actor_role, action,
         target_kind, target_id, result, before_json, after_json)
       SELECT ?, ?, ?, 'business', ?, ?, ?, 'affiliate-statement', ?, 'success', ?, ? WHERE changes() = 1`,
    ).bind(
      auditId, input.tenantId, input.lineAccountId, input.actorId, input.actorRole, STATEMENT_EXTENSION_ACTION,
      statementId, JSON.stringify({ expiresAt: input.expectedExpiresAt }), JSON.stringify({ expiresAt, extendedAt: now }),
    ),
    // 前の知らせは、送れていなければここで閉じる。記録が無い時も閉じた行を置き、同時に始まった送信に取らせない。
    db.prepare(
      `${insertNotice}
       ON CONFLICT(idempotency_key) DO UPDATE SET retryable = 0, next_retry_at = NULL, failure_code = excluded.failure_code
        WHERE outbound_send_requests.status = 'failed'`,
    ).bind(
      previousNotice.key, previousNotice.resourceId, previousNotice.payloadHash, input.lineAccountId,
      STATEMENT_NOTICE_REPLACED_CODE, 0, input.expectedExpiresAt, input.expectedExpiresAt, input.expectedExpiresAt,
      auditId,
    ),
    db.prepare(`${insertNotice} ON CONFLICT(idempotency_key) DO NOTHING`).bind(
      notice.key, notice.resourceId, notice.payloadHash, input.lineAccountId,
      STATEMENT_NOTICE_PENDING_CODE, 1, now, now, now, auditId,
    ),
  ]);
  return Number(results[0]?.meta?.changes ?? 0) === 1;
}

/** 明細の今の期限。知らせの鍵を選ぶために読む。 */
export async function getStatementExpiry(db: D1Database, statementId: string): Promise<string | null> {
  const row = await db.prepare('SELECT expires_at FROM affiliate_statements WHERE id = ?')
    .bind(statementId).first<{ expires_at: string | null }>();
  return row?.expires_at ?? null;
}

export async function hasStatementNotice(db: D1Database, key: string): Promise<boolean> {
  return await db.prepare('SELECT 1 AS found FROM outbound_send_requests WHERE idempotency_key = ?').bind(key).first() !== null;
}

/** この人の明細ごとの、いちばん新しい延長。until は延ばした後の期限。 */
export async function listStatementExtensions(
  db: D1Database, input: { tenantId: string; lineAccountId: string; affiliateId: string },
): Promise<Map<string, { at: string; until: string }>> {
  const { results } = await db.prepare(
    `SELECT target_id, json_extract(after_json, '$.extendedAt') AS extended_at, json_extract(after_json, '$.expiresAt') AS expires_at
       FROM audit_events
      WHERE action = ? AND tenant_id = ? AND result = 'success'
        AND target_id IN (SELECT id FROM affiliate_statements
                           WHERE organization_id = ? AND line_account_id = ? AND COALESCE(affiliate_id, affiliate_id_history) = ?)
      ORDER BY extended_at`,
  ).bind(STATEMENT_EXTENSION_ACTION, input.tenantId, input.tenantId, input.lineAccountId, input.affiliateId)
    .all<{ target_id: string; extended_at: string | null; expires_at: string | null }>();
  return new Map(results.flatMap((row) => row.extended_at && row.expires_at
    ? [[row.target_id, { at: row.extended_at, until: row.expires_at }] as const] : []));
}
