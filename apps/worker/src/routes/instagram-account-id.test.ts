import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { instagram } from './instagram.js';
import { instagramConfig } from '../services/instagram.js';
import { pullInstagramDms, type DmPullConnection } from '../services/instagram-dm-pull.js';

let db: SqliteD1;
const admin: AuthenticatedStaff = { id: 'staff', name: '管理者', role: 'admin', readOnly: false, tenantId: 't1', permissionKeys: [] };
const config = {
  META_APP_ID: '100', META_APP_SECRET: 'secret_mock', INSTAGRAM_APP_ID: '200', INSTAGRAM_APP_SECRET: 'ig_secret_mock',
  META_REDIRECT_URI: 'https://worker.test/api/instagram/oauth/callback', META_GRAPH_API_VERSION: 'v24.0',
  META_TOKEN_ENCRYPTION_KEY: btoa('x'.repeat(32)), META_WEBHOOK_VERIFY_TOKEN: 'verify_mock',
};
function app(staff = admin) {
  const a = new Hono<Env>();
  a.use('*', async (c, next) => { c.env = { DB: db.db, ...config } as Env['Bindings']; c.set('staff', staff); await next(); });
  a.route('/', instagram);
  return a;
}
const post = (path: string, staff = admin) => app(staff).request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
async function connect(lineAccountId = 'a1', staff = admin, connectionId?: string) {
  const start = await post(`/api/instagram/oauth/start?lineAccountId=${lineAccountId}${connectionId ? `&connectionId=${connectionId}` : ''}`, staff);
  const state = new URL(((await start.json()) as { data: { url: string } }).data.url).searchParams.get('state')!;
  const response = await app(staff).request('/api/instagram/oauth/callback?' + new URLSearchParams({ state, code: 'mock_code' }));
  return new URL(response.headers.get('location')!).searchParams.get('instagram');
}
const refresh = () => post('/api/instagram/refresh?lineAccountId=a1');

/** Instagram の番号は2つある。DMの会話と通知の店側は `user_id`（下の 17840）、`id`（下の 20）はアプリごとの番号。 */
function stubMe(profile: Record<string, unknown>) {
  const mock = vi.fn(async (url: URL | string) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/oauth/access_token')) return Response.json({ data: [{ access_token: 'short_mock', user_id: '20', permissions: 'instagram_business_basic,instagram_business_content_publish' }] });
    if (path.endsWith('/access_token') || path.endsWith('/refresh_access_token')) return Response.json({ access_token: 'long_mock', token_type: 'bearer', expires_in: 5184000 });
    if (path.endsWith('/me')) return Response.json(profile);
    return Response.json({ data: [] });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

beforeEach(() => {
  db = createTestD1();
  db.raw.exec("INSERT INTO tenants(id,name) VALUES('t1','1'),('t2','2'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a1','1','1','','','t1'),('a2','2','2','','','t2')");
  stubMe({ id: '20', username: 'test_ig' });
});
afterEach(() => { db.raw.close(); vi.unstubAllGlobals(); });

it('接続では、会話と通知に使われる user_id を店の番号として保存する', async () => {
  const mock = stubMe({ id: '20', user_id: '17840', username: 'test_ig' });
  await connect();
  expect(db.raw.prepare('SELECT page_id,instagram_id FROM instagram_connections').get()).toEqual({ page_id: '17840', instagram_id: '17840' });
  const me = mock.mock.calls.map(([url]) => new URL(String(url))).find((url) => url.pathname.endsWith('/me'))!;
  expect(me.searchParams.get('fields')!.split(',')).toEqual(expect.arrayContaining(['id', 'user_id']));
});
it('user_id が数値で返り丸められるおそれがある時は、文字列の番号を使う', async () => {
  stubMe({ id: '20', user_id: 17841400000000001, username: 'test_ig' });
  await connect();
  expect(db.raw.prepare('SELECT instagram_id FROM instagram_connections').get()).toEqual({ instagram_id: '20' });
});
function seedOldConversation() {
  const id = (db.raw.prepare('SELECT id FROM instagram_connections').get() as { id: string }).id;
  const message = db.raw.prepare("INSERT INTO instagram_messages(id,line_account_id,connection_id,instagram_id,sender_id,recipient_id,content,received_at,created_at) VALUES(?,'a1',?,'20',?,'20',?,'2026-12-24T00:00:00.000Z','2026-12-24T00:00:00.000Z')");
  message.run('mid-customer', id, '9001', '質問');
  message.run('mid-shop', id, '17840', '店の返信');
  db.raw.exec(`INSERT INTO instagram_outbound_messages(idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at) VALUES('k1','a1','20','9001','staff','送信','sent','2026-12-24T00:00:00.000Z');
    INSERT INTO instagram_sender_profiles(line_account_id,instagram_id,sender_id,username,updated_at) VALUES('a1','20','9001','customer','2026-12-24T00:00:00.000Z'),('a1','20','17840','test_ig','2026-12-24T00:00:00.000Z');
    INSERT INTO instagram_inbox_reads(staff_id,line_account_id,sender_id,last_read_at) VALUES('staff','a1',json_array('20','9001'),'2026-12-24T00:00:00.000Z');`);
}
const conversationIds = () => ({
  messages: db.raw.prepare('SELECT id,instagram_id,sender_id,recipient_id FROM instagram_messages ORDER BY id').all(),
  outbound: db.raw.prepare('SELECT instagram_id FROM instagram_outbound_messages').all(),
  profiles: db.raw.prepare('SELECT instagram_id,sender_id FROM instagram_sender_profiles').all(),
  reads: db.raw.prepare('SELECT sender_id FROM instagram_inbox_reads').all(),
});
const movedConversation = {
  messages: [{ id: 'mid-customer', instagram_id: '17840', sender_id: '9001', recipient_id: '17840' }],
  outbound: [{ instagram_id: '17840' }],
  profiles: [{ instagram_id: '17840', sender_id: '9001' }],
  reads: [{ sender_id: '["17840","9001"]' }],
};
it('接続確認で番号を直すと、会話も移り、お客さまの発言として入っていた店の返信は消える', async () => {
  await connect();
  seedOldConversation();
  stubMe({ id: '20', user_id: '17840', username: 'test_ig' });
  expect((await refresh()).status).toBe(200);
  expect(db.raw.prepare('SELECT instagram_id FROM instagram_connections').get()).toEqual({ instagram_id: '17840' });
  expect(conversationIds()).toEqual(movedConversation);
});
it('同じ組織の外では、前の番号で保存された接続とも同じ相手として断る', async () => {
  await connect();
  stubMe({ id: '20', user_id: '17840', username: 'test_ig' });
  const other = { ...admin, id: 'other', tenantId: 't2' };
  expect(await connect('a2', other)).not.toBe('connected');
  expect(db.raw.prepare("SELECT COUNT(*) AS n FROM instagram_connections WHERE line_account_id='a2'").get()).toEqual({ n: 0 });
});
const reconnect = () => connect('a1', admin, (db.raw.prepare('SELECT id FROM instagram_connections').get() as { id: string }).id);
it('つなぎ直しでも会話が移る。別の Instagram を選んだ時は、前の会話を移さない', async () => {
  await connect();
  seedOldConversation();
  const before = conversationIds();
  stubMe({ id: '30', user_id: '17999', username: 'another_ig' });
  await reconnect();
  expect(db.raw.prepare('SELECT instagram_id FROM instagram_connections').get()).toEqual({ instagram_id: '17999' });
  expect(conversationIds()).toEqual(before);
  db.raw.prepare("UPDATE instagram_connections SET instagram_id='20'").run();
  stubMe({ id: '20', user_id: '17840', username: 'test_ig' });
  await reconnect();
  expect(conversationIds()).toEqual(movedConversation);
});
it('user_id が取れない接続確認では、正しい番号と会話をそのままにする', async () => {
  stubMe({ id: '20', user_id: '17840', username: 'test_ig' });
  await connect();
  stubMe({ id: '20', username: 'test_ig' });
  expect((await refresh()).status).toBe(200);
  expect(db.raw.prepare('SELECT instagram_id FROM instagram_connections').get()).toEqual({ instagram_id: '17840' });
});
/** 会話の読み込みの答え。店の番号は user_id（17840）で返る。 */
const thread = { data: [{ messages: { data: [
  { id: 'mid-shop', message: '店の返信', created_time: new Date(Date.now() - 60_000).toISOString(), from: { id: '17840', username: 'test_ig' } },
  { id: 'mid-customer', message: '質問', created_time: new Date(Date.now() - 120_000).toISOString(), from: { id: '9001', username: 'customer' } },
] } }] };
async function pull(beforeAnswer = async () => {}) {
  const row = db.raw.prepare('SELECT * FROM instagram_connections').get() as unknown as DmPullConnection;
  const mock = vi.mocked(fetch).getMockImplementation()!;
  vi.stubGlobal('fetch', vi.fn(async (url: URL | string, init?: RequestInit) => {
    if (!new URL(String(url)).pathname.endsWith('/conversations')) return mock(url, init);
    await beforeAnswer();
    return Response.json(thread);
  }));
  await pullInstagramDms(db.db, instagramConfig(config as unknown as Env['Bindings'])!, row, Date.now() + 120_000);
}
const allowMessages = () => db.raw.exec("UPDATE instagram_connections SET scopes='instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages'");
it('正しい番号で読み込むと、店の返信が1件だけ会話に入る', async () => {
  await connect();
  allowMessages();
  await pull();
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_messages').get()).toEqual({ n: 2 });
  stubMe({ id: '20', user_id: '17840', username: 'test_ig' });
  db.raw.exec("UPDATE instagram_connections SET scopes='instagram_business_basic,instagram_business_content_publish'");
  expect((await refresh()).status).toBe(200);
  allowMessages();
  db.raw.exec("DELETE FROM account_settings WHERE key LIKE 'instagram.dm_pulled_at:%'");
  await pull();
  expect(db.raw.prepare('SELECT id,instagram_id FROM instagram_messages').all()).toEqual([{ id: 'mid-customer', instagram_id: '17840' }]);
  expect(db.raw.prepare('SELECT instagram_id,sender_id,content,status FROM instagram_outbound_messages').all())
    .toEqual([{ instagram_id: '17840', sender_id: '9001', content: '店の返信', status: 'sent' }]);
});
it('読み込みの途中で番号が直った時は、前の番号の会話を残さない', async () => {
  await connect();
  allowMessages();
  await pull(async () => { db.raw.exec("UPDATE instagram_connections SET instagram_id='17840'"); });
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_messages').get()).toEqual({ n: 0 });
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_outbound_messages').get()).toEqual({ n: 0 });
});
