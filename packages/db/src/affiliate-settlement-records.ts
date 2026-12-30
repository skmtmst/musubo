import { conversionLineSql } from './affiliate-settlement-carry.js';
import { needsTransfer } from './affiliate-transfer.js';
import { isStatementIssuable, STATEMENT_LINE_TOTALS_SQL, statementNoticeState, type AffiliateStatementNoticeState } from './affiliate-payouts.js';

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
  /** 振り込む物があるか。 */
  transferRequired: boolean;
  /** この確定で差し引いた額と、返した額。無いときは 0。 */
  deduction: number;
  returned: number;
  conversionCount: number;
  /** 明細を作れるか。明細を作る時と同じ判定。 */
  statementIssuable: boolean;
  /** stored はファイルまで保存できているか。false の間は、まだ作成済みではない。 */
  statement: { id: string; createdAt: string; expiresAt: string | null; stored: boolean } | null;
  /** 尋ねた確定の操作（再実行キー）で作られた記録か。 */
  matchesKey: boolean;
  /** 尋ねた確定の操作の記録だけ、確定した対象の版を返す。 */
  targetVersion: string | null;
}

export const AFFILIATE_SETTLEMENT_RECORD_LIMIT = 50;

type RecordOrder = { closed_at: string | null; id: string };
function newestFirst(a: RecordOrder, b: RecordOrder): number {
  const left = a.closed_at ?? '';
  const right = b.closed_at ?? '';
  if (left !== right) return left < right ? 1 : -1;
  return a.id < b.id ? 1 : -1;
}

/**
 * 1人の確定を新しい順に返す（読むだけ）。金額は明細と同じ集計を使う。
 * 尋ねた確定の操作の記録は、件数の上限より古くても必ず含める。
 */
export async function listAffiliateSettlementRecords(
  db: D1Database,
  input: { tenantId: string; lineAccountId: string; affiliateId: string; settlementKey?: string | null },
): Promise<{ items: AffiliateSettlementRecord[]; truncated: boolean }> {
  const { affiliateId } = input;
  const rows = await db.prepare(
    `SELECT s.id, s.state, s.version, s.period_from, s.period_to, s.closed_at,
            COALESCE(s.affiliate_id, s.affiliate_id_history) AS owner_id,
            (s.idempotency_key IS ?) AS matches_key, s.request_fingerprint,
            COUNT(CASE WHEN COALESCE(sl.affiliate_id, sl.affiliate_id_history) = ?
                        AND sl.status = 'included' AND ${conversionLineSql('sl')} THEN 1 END) AS conversion_count,
            ${STATEMENT_LINE_TOTALS_SQL}
       FROM affiliate_settlements s
       JOIN affiliate_settlement_lines sl ON sl.settlement_id = s.id
      WHERE s.organization_id = ? AND s.line_account_id = ?
        AND s.state IN ('closed', 'exported', 'paid', 'partial')
      GROUP BY s.id
     HAVING line_count > 0
      ORDER BY matches_key DESC, s.closed_at DESC, s.id DESC
      LIMIT ?`,
  ).bind(
    input.settlementKey ?? null, ...Array<string>(6).fill(affiliateId),
    input.tenantId, input.lineAccountId, AFFILIATE_SETTLEMENT_RECORD_LIMIT + 1,
  ).all<{
    id: string; state: string; version: number; period_from: string; period_to: string; closed_at: string | null;
    owner_id: string | null; matches_key: number; request_fingerprint: string | null; conversion_count: number;
    gross_amount: number; returned_amount: number; deduction_amount: number; line_count: number; other_line_count: number;
  }>();
  if (rows.results.length === 0) return { items: [], truncated: false };

  const statements = await db.prepare(
    `SELECT id, settlement_id, created_at, expires_at, (file_checksum IS NOT NULL) AS stored FROM affiliate_statements
      WHERE organization_id = ? AND line_account_id = ?
        AND COALESCE(affiliate_id, affiliate_id_history) = ? AND status = 'generated'
      ORDER BY created_at, id`,
  ).bind(input.tenantId, input.lineAccountId, input.affiliateId).all<{
    id: string; settlement_id: string; created_at: string; expires_at: string | null; stored: number;
  }>();
  const bySettlement = new Map(statements.results.map((row) => [row.settlement_id, row]));

  return {
    truncated: rows.results.length > AFFILIATE_SETTLEMENT_RECORD_LIMIT,
    items: rows.results.slice(0, AFFILIATE_SETTLEMENT_RECORD_LIMIT).sort(newestFirst).map((row) => {
      const statement = bySettlement.get(row.id);
      const [deduction, returned] = [Number(row.deduction_amount), Number(row.returned_amount)];
      const amount = Number(row.gross_amount) + returned - deduction;
      return {
        settlementId: row.id,
        state: row.state,
        version: Number(row.version),
        kind: row.owner_id ? 'single' : 'period',
        periodFrom: row.period_from,
        periodTo: row.period_to,
        closedAt: row.closed_at,
        amount,
        transferRequired: needsTransfer(amount),
        deduction,
        returned,
        conversionCount: Number(row.conversion_count),
        statementIssuable: isStatementIssuable({
          state: row.state, ownerId: row.owner_id, affiliateId,
          lineCount: Number(row.line_count), otherLineCount: Number(row.other_line_count),
        }),
        statement: statement
          ? { id: statement.id, createdAt: statement.created_at, expiresAt: statement.expires_at, stored: Number(statement.stored) === 1 }
          : null,
        matchesKey: Number(row.matches_key) === 1,
        targetVersion: Number(row.matches_key) === 1 ? row.request_fingerprint : null,
      };
    }),
  };
}

/** 明細の知らせの状態を、送信記録の主キーで読む。 */
export async function getStatementNoticeState(
  db: D1Database,
  input: { idempotencyKey: string; now?: string; retained?: boolean },
): Promise<AffiliateStatementNoticeState> {
  const row = await db.prepare(
    `SELECT status, failure_code, retryable, created_at FROM outbound_send_requests WHERE idempotency_key = ?`,
  ).bind(input.idempotencyKey).first<{
    status: string; failure_code: string | null; retryable: number | null; created_at: string | null;
  }>();
  return statementNoticeState(row && {
    status: row.status, failureCode: row.failure_code, retryable: row.retryable, createdAt: row.created_at,
  }, Date.parse(input.now ?? new Date().toISOString()), input.retained);
}
