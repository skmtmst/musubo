import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from './index.js';
import { createTestD1, type SqliteD1 } from './test-utils/d1-sqlite.js';
import type { Env } from './worker-env.js';

let sql: SqliteD1;
let assets: ReturnType<typeof vi.fn>;
let nativeFetch: typeof fetch;
beforeEach(() => {
  sql = createTestD1();
  assets = vi.fn(async () => new Response('<html>旧LIFFの起動</html>'));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('外部要求は禁止'); })); nativeFetch=globalThis.fetch;
  sql.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,liff_id,channel_access_token,channel_secret) VALUES
    ('shop-a','channel-a','見本A店','100-a','',''),('shop-b','channel-b','見本B店','100-b','','');
    INSERT INTO account_styles(line_account_id,style,selection_mode,selected_at,updated_at)
    VALUES('shop-a','salon','configured',datetime('now'),datetime('now')),
          ('shop-b','salon','configured',datetime('now'),datetime('now'));`);
});
afterEach(() => { sql.raw.close(); vi.unstubAllGlobals(); });
const get = (path: string) => worker.fetch(new Request(`https://fixture.test${path}`),
  { DB: sql.db, ASSETS: { fetch: assets } } as unknown as Env['Bindings'],
  { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);

it.each(['/book', '/?page=book', '/?liff.state=%3Fpage%3Dbook'])('未ログインの%sは旧画面を起動せず移動案内を返す', async path => {
  const response = await get(path);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('このページは移動しました');
  expect(html).toContain('予約は LINE のトークのメニューから行えます');
  expect(html).not.toMatch(/<script|\/api\/integrations|liff\.line\.me/);
  expect(assets).not.toHaveBeenCalled();
  expect(nativeFetch).not.toHaveBeenCalled();
});

it('登録済みLIFF IDに一致する店だけを案内し、別店の指定やredirectを使わない', async () => {
  const response = await get('/book?liffId=100-a&accountId=shop-b&redirect=https://evil.example');
  const html = await response.text();
  expect(html).toContain('https://liff.line.me/100-a?page=salon-book');
  expect(html).not.toContain('100-b');
  expect(html).not.toContain('evil.example');
  expect(nativeFetch).not.toHaveBeenCalled();
});

it.each(['100-unknown', '100-a'])('不明/停止中のLIFF IDは既定の店に補完しない（%s）', async liffId => {
  sql.raw.exec("UPDATE line_accounts SET is_active=0 WHERE id='shop-a'");
  const html = await (await get(`/book?liffId=${liffId}`)).text();
  expect(html).toContain('このページは移動しました');
  expect(html).not.toContain('liff.line.me');
});

it('管理用の空き枠/予約APIは未ログインに401を維持する', async () => {
  expect((await get('/api/integrations/google-calendar/slots')).status).toBe(401);
  const response = await worker.fetch(new Request('https://fixture.test/api/integrations/google-calendar/book', { method: 'POST' }),
    { DB: sql.db } as Env['Bindings'], { waitUntil: vi.fn() } as unknown as ExecutionContext);
  expect(response.status).toBe(401);
});

it('停止した統括の店は予約入口を案内しない', async () => {
  sql.raw.exec("INSERT INTO tenants(id,name,status) VALUES('stopped','見本統括','suspended'); UPDATE line_accounts SET tenant_id='stopped' WHERE id='shop-a'");
  const html = await (await get('/book?liffId=100-a')).text();
  expect(html).toContain('このページは移動しました');
  expect(html).not.toContain('liff.line.me');
});

it('有効フラグが残っていてもアーカイブ済みの店は入口を案内しない', async () => {
  sql.raw.exec("UPDATE line_accounts SET archived_at='2026-12-12T00:00:00Z' WHERE id='shop-a'");
  const html = await (await get('/book?liffId=100-a')).text();
  expect(html).toContain('このページは移動しました');
  expect(html).not.toContain('liff.line.me');
});

it('飲食店は同じ所属の既存の席予約入口だけを案内し、入口未設定なら推測しない', async () => {
  sql.raw.exec(`UPDATE account_styles SET style='restaurant' WHERE line_account_id='shop-a';
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop-a','見本店舗');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','見本A店','a','shop-a');
    INSERT INTO rt_reservation_links(store_id,token) VALUES('store','own-entry');`);
  const html = await (await get('/book?liffId=100-a')).text();
  expect(html).toContain('/o?liffId=100-a&amp;page=restaurant&amp;token=own-entry');
  expect(html).not.toContain('salon-book');
  sql.raw.exec("DELETE FROM rt_reservation_links WHERE store_id='store'");
  const missing = await (await get('/book?liffId=100-a')).text();
  expect(missing).not.toContain('href=');
});
