import type { Context } from 'hono';
import { DEFAULT_TENANT_ID, mergeLiffStateSearch } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { oldBookNotice } from '../lib/old-book-notice.js';
import { accountCustomerStyle } from './customer-style.js';
import { restaurantBookingEntry } from './restaurant-booking-entry.js';

export function isOldBookUrl(url: URL): boolean {
  return url.pathname === '/book' || url.pathname === '/' &&
    new URLSearchParams(mergeLiffStateSearch(url.search)).get('page') === 'book';
}

/** 既定の店や要求のaccountIdには補完せず、登録済みLIFFの所属だけを見る。 */
async function bookingEntry(db: D1Database, url: URL): Promise<string | null> {
  const liffId = new URLSearchParams(mergeLiffStateSearch(url.search)).get('liffId') ?? '';
  if (!/^[0-9]+-[A-Za-z0-9]+$/.test(liffId)) return null;
  const account = await db.prepare(`SELECT a.id FROM line_accounts a
    LEFT JOIN tenants t ON t.id=a.tenant_id
    WHERE a.liff_id=? AND a.is_active=1 AND a.archived_at IS NULL
      AND (COALESCE(a.tenant_id,?)=? OR t.status='active')`)
    .bind(liffId, DEFAULT_TENANT_ID, DEFAULT_TENANT_ID).first<{ id: string }>();
  if (!account) return null;
  const style = await accountCustomerStyle(db, account.id);
  if (!style) return null;
  if (style === 'restaurant') return restaurantBookingEntry(db, account.id, liffId);
  return `https://liff.line.me/${liffId}?page=salon-book`;
}

export async function oldBookPage(c: Context<Env>): Promise<Response> {
  let entry: string | null = null;
  try { entry = await bookingEntry(c.env.DB, new URL(c.req.url)); }
  catch { /* 店の設定を確認できない場合も推測せず、移動案内だけを出す。 */ }
  c.header('Cache-Control', 'no-store');
  return c.html(`<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>予約のご案内</title>
<style>body{margin:0;background:#f5f7f5;color:#222;font-family:system-ui,sans-serif;min-height:100dvh;display:grid;place-items:center}.card{box-sizing:border-box;background:#fff;border:1px solid #ddd;border-radius:16px;padding:24px;max-width:480px;margin:16px}h1{font-size:20px;line-height:1.5}p{line-height:1.8}a{display:inline-block;color:#006b36;padding:8px 0}</style>
</head><body>${oldBookNotice(entry)}</body></html>`);
}
