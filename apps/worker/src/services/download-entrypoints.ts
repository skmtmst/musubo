import { activeTenantLineAccountSql } from '@line-crm/db';

/** 長期の顧客リンクはリソース ID だけを持ち、資格情報や権限票を載せない。 */
export function customerDownloadEntry(origin: string, kind: 'files' | 'statements', id: string): string {
  return new URL(`/liff/${kind}/${encodeURIComponent(id)}`, origin).toString();
}

const LIFF_ID = /^[\w-]+$/;

/** 利用者指定の URL でなく、設定済み LINE LIFF ID だけから移動先を決める。 */
export function customerLiffDownload(liffId: string | null | undefined, kind: 'files' | 'statements', id: string): string | null {
  if (!liffId || !LIFF_ID.test(liffId)) return null;
  const url = new URL(`https://liff.line.me/${liffId}/${kind}/`);
  url.searchParams.set('id', id);
  // 共通の LIFF 初期化は、この公開識別子から対象画面を選ぶ。
  url.searchParams.set('liffId', liffId);
  return url.toString();
}

export const privateDownloadHeaders = {
  'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
};

/** 入口が使う、お店の LIFF。設定が無いか、お店が使えない時は null で、受取人はリンクを開けない。 */
export async function customerLiffId(db: D1Database, lineAccountId: string): Promise<string | null> {
  const account = await db.prepare(`SELECT a.liff_id FROM line_accounts a
    WHERE a.id = ? AND a.is_active = 1 AND a.archived_at IS NULL AND ${activeTenantLineAccountSql('a.id')}`)
    .bind(lineAccountId).first<{ liff_id: string | null }>();
  return account?.liff_id && LIFF_ID.test(account.liff_id) ? account.liff_id : null;
}
