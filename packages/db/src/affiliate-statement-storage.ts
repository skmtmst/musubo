import { STATEMENT_NOTICE_PENDING_CODE } from './affiliate-payouts.js';

/**
 * 保存の結果を書く、ただ1つの文。owner は自分の処理の印（最初の発行は作成時刻、仕上げ直しは claimStatementRecovery の印）。
 * 印が残っていなければ何も書かず、今の状態を返す。stored は発行済み（ほかの処理が済ませた時も）、
 * taken はほかの処理が保存中、gone は明細が無くなった。
 */
export async function confirmAffiliateStatementFile(
  db: D1Database,
  input: { statementId: string; checksum: string; owner: string; createdAt: string },
): Promise<'stored' | 'taken' | 'gone'> {
  const result = await db.prepare(
    `UPDATE affiliate_statements SET file_checksum = ?, created_at = ?
      WHERE id = ? AND status = 'generated' AND file_checksum IS NULL AND created_at = ?`,
  ).bind(input.checksum, input.createdAt, input.statementId, input.owner).run();
  if (Number(result.meta.changes ?? 0) === 1) return 'stored';
  const current = await db.prepare(
    `SELECT file_checksum IS NOT NULL AS stored FROM affiliate_statements WHERE id = ? AND status = 'generated'`,
  ).bind(input.statementId).first<{ stored: number }>();
  if (!current) return 'gone';
  return current.stored ? 'stored' : 'taken';
}

export async function rollbackUnstoredAffiliateStatement(
  db: D1Database,
  input: { statementId: string; /** 発行した時の作成時刻。仕上げ直しに引き継がれた明細は消さない。 */ createdAt: string; outboundIdempotencyKey?: string },
): Promise<boolean> {
  const stmts: D1PreparedStatement[] = [
    db.prepare(
      `DELETE FROM affiliate_statements WHERE id = ? AND file_checksum IS NULL AND created_at = ?`,
    ).bind(input.statementId, input.createdAt),
  ];
  if (input.outboundIdempotencyKey) {
    stmts.push(
      db.prepare(
        `DELETE FROM outbound_send_requests
          WHERE idempotency_key = ?
            AND NOT EXISTS (SELECT 1 FROM affiliate_statements WHERE id = ?)`,
      ).bind(input.outboundIdempotencyKey, input.statementId),
    );
  }
  const results = await db.batch(stmts);
  return Number(results[0]?.meta?.changes ?? 0) === 1;
}

/**
 * ファイルが無いまま止まった明細の仕上げ直しを、始めた1人だけに許す。発行済みの行には触らない。
 * 返す owner は作成時刻の列に置く印で、時刻の後ろに乱数を付けて、同じ瞬間に取っても重ならないようにする。
 * createdAt は元の作成時刻。前の仕上げ直しが途中で落ちて列に印が残っていても、一緒に作った知らせの記録から分かる。
 */
export async function claimStatementRecovery(
  db: D1Database, input: { statementId: string; createdAt: string; noticeKey: string; now: string },
): Promise<{ owner: string; createdAt: string } | null> {
  const notice = await db.prepare(
    'SELECT created_at FROM outbound_send_requests WHERE idempotency_key = ? AND failure_code = ?',
  ).bind(input.noticeKey, STATEMENT_NOTICE_PENDING_CODE).first<{ created_at: string }>();
  const digits = Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte % 10).join('');
  const owner = input.now.replace(/Z$/, `${digits}Z`);
  const result = await db.prepare(
    `UPDATE affiliate_statements SET created_at = ?
      WHERE id = ? AND created_at = ? AND status = 'generated' AND file_checksum IS NULL`,
  ).bind(owner, input.statementId, input.createdAt).run();
  return Number(result.meta.changes ?? 0) === 1
    ? { owner, createdAt: notice?.created_at ?? input.createdAt.replace(/(\.\d{3})\d+Z$/, '$1Z') }
    : null;
}

export async function releaseStatementRecovery(
  db: D1Database, input: { statementId: string; owner: string; createdAt: string },
): Promise<void> {
  await db.prepare('UPDATE affiliate_statements SET created_at = ? WHERE id = ? AND created_at = ? AND file_checksum IS NULL')
    .bind(input.createdAt, input.statementId, input.owner).run();
}
