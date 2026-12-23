import { statementNoticeState, type AffiliateStatementNotificationStatus } from './affiliate-payouts.js';

/** 1人の確定の記録。期間の締めも1件ずつの確定も、同じ形で返す。 */
export interface AffiliateSettlementRecord {
  settlementId: string;
  state: string;
  version: number;
  /** single は1件ずつの確定、period は店の期間の締め。 */
  kind: 'single' | 'period';
  periodFrom: string;
  periodTo: string;
  closedAt: string | null;
  amount: number;
  conversionCount: number;
  statement: { id: string; createdAt: string; expiresAt: string | null } | null;
  /** 尋ねた確定の操作（再実行キー）で作られた記録か。 */
  matchesKey: boolean;
}

export const AFFILIATE_SETTLEMENT_RECORD_LIMIT = 50;

/**
 * 1人の確定を新しい順に返す（読むだけ）。
 * 対象の行は報酬の台帳の索引（組織・店・紹介者）から引き、締めの明細の表を全部は読まない。
 */
export async function listAffiliateSettlementRecords(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; affiliateId: string; settlementKey?: string | null },
): Promise<{ items: AffiliateSettlementRecord[]; truncated: boolean }> {
  const rows = await db.prepare(
    `SELECT s.id, s.state, s.version, s.period_from, s.period_to, s.closed_at,
            COALESCE(s.affiliate_id, s.affiliate_id_history) AS owner_id,
            (s.idempotency_key IS ?) AS matches_key,
            SUM(sl.amount_minor) AS amount,
            COUNT(CASE WHEN sl.amount_minor > 0 THEN 1 END) AS conversion_count
       FROM affiliate_reward_entries re
       JOIN affiliate_settlement_lines sl ON sl.entry_id = re.id AND sl.status = 'included'
       JOIN affiliate_settlements s ON s.id = sl.settlement_id
        AND s.organization_id = re.organization_id AND s.line_account_id = re.line_account_id
      WHERE re.organization_id = ? AND re.line_account_id = ? AND re.affiliate_id = ?
        AND s.state IN ('closed', 'exported', 'paid', 'partial')
      GROUP BY s.id
      ORDER BY s.closed_at DESC, s.id DESC
      LIMIT ?`,
  ).bind(
    input.settlementKey ?? null, input.tenantId, input.lineAccountId, input.affiliateId,
    AFFILIATE_SETTLEMENT_RECORD_LIMIT + 1,
  ).all<{
    id: string; state: string; version: number; period_from: string; period_to: string; closed_at: string | null;
    owner_id: string | null; matches_key: number; amount: number; conversion_count: number;
  }>();
  if (rows.results.length === 0) return { items: [], truncated: false };

  const statements = await db.prepare(
    `SELECT id, settlement_id, created_at, expires_at FROM affiliate_statements
      WHERE organization_id = ? AND line_account_id = ?
        AND COALESCE(affiliate_id, affiliate_id_history) = ? AND status = 'generated'
      ORDER BY created_at, id`,
  ).bind(input.tenantId, input.lineAccountId, input.affiliateId).all<{
    id: string; settlement_id: string; created_at: string; expires_at: string | null;
  }>();
  const bySettlement = new Map(statements.results.map((row) => [row.settlement_id, row]));

  return {
    truncated: rows.results.length > AFFILIATE_SETTLEMENT_RECORD_LIMIT,
    items: rows.results.slice(0, AFFILIATE_SETTLEMENT_RECORD_LIMIT).map((row) => {
      const statement = bySettlement.get(row.id);
      return {
        settlementId: row.id,
        state: row.state,
        version: Number(row.version),
        kind: row.owner_id ? 'single' : 'period',
        periodFrom: row.period_from,
        periodTo: row.period_to,
        closedAt: row.closed_at,
        amount: Number(row.amount),
        conversionCount: Number(row.conversion_count),
        statement: statement
          ? { id: statement.id, createdAt: statement.created_at, expiresAt: statement.expires_at }
          : null,
        matchesKey: Number(row.matches_key) === 1,
      };
    }),
  };
}

/** 明細の知らせの状態を、送信記録の主キーで読む。 */
export async function getStatementNoticeState(
  db: D1Database,
  input: { idempotencyKey: string; now?: string },
): Promise<{ status: AffiliateStatementNotificationStatus; retryable: boolean }> {
  const row = await db.prepare(
    `SELECT status, failure_code, retryable, created_at FROM outbound_send_requests WHERE idempotency_key = ?`,
  ).bind(input.idempotencyKey).first<{
    status: string; failure_code: string | null; retryable: number | null; created_at: string | null;
  }>();
  return statementNoticeState(row && {
    status: row.status, failureCode: row.failure_code, retryable: row.retryable, createdAt: row.created_at,
  }, Date.parse(input.now ?? new Date().toISOString()));
}
