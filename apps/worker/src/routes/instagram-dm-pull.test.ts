import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import * as instagramService from '../services/instagram.js';
import { inboundFromMeta } from '../services/instagram-dm-pull.js';
import { instagram } from './instagram.js';

let db: SqliteD1;

const admin: AuthenticatedStaff = { id: 'admin-1', name: '見本 管理者', role: 'admin', readOnly: false, tenantId: 't1', permissionKeys: [] };

const config = {
  META_APP_ID: '100',
  META_APP_SECRET: 'secret_mock',
  INSTAGRAM_APP_ID: '200',
  INSTAGRAM_APP_SECRET: 'ig_secret_mock',
  META_REDIRECT_URI: 'https://worker.test/api/instagram/oauth/callback',
  META_GRAPH_API_VERSION: 'v24.0',
  META_TOKEN_ENCRYPTION_KEY: btoa('x'.repeat(32)),
  META_WEBHOOK_VERIFY_TOKEN: 'verify_mock',
};

const DM_SCOPES = 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages';

function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db.db, ...config } as Env['Bindings'];
    c.set('staff', admin);
    await next();
  });
  instance.route('/', instagram);
  return instance;
}

async function seedConnection(scopes = DM_SCOPES) {
  const encrypted = await instagramService.encryptInstagramCredential('user_token_mock', config.META_TOKEN_ENCRYPTION_KEY);
  const future = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
  db.raw.prepare(
    `INSERT INTO instagram_connections
       (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
     VALUES ('igc-1','a1','20','20','見本 店舗','sample_shop',?,?,?,?,'admin-1',1,?,0)`,
  ).run(encrypted, encrypted, future, new Date().toISOString(), scopes);
}

const metaConversations = {
  data: [{
    messages: {
      data: [
        { id: 'mid-in-1', message: '在庫はありますか', created_time: '2026-12-14T11:30:00+0000', from: { id: '9001' } },
        { id: 'mid-out-1', message: 'ございます', created_time: '2026-12-14T11:31:00+0000', from: { id: '20' } },
      ],
    },
  }],
};

function openInbox() {
  return app().request('/api/instagram/inbox?lineAccountId=a1');
}

beforeEach(() => {
  db = createTestD1();
  db.raw.exec(
    "INSERT INTO tenants(id,name) VALUES('t1','見本 組織'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a1','1','見本 アカウント','','','t1');",
  );
});

afterEach(() => {
  db.raw.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('受信箱を開いたときに、Metaの会話から受け取ったDMを読み込む', () => {
  it('受け取ったDMだけを保存して一覧に出し、店側の送信は受信として保存しない', async () => {
    await seedConnection();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(metaConversations), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await openInbox();
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { total: number } };
    expect(body.data.total).toBe(1);
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]));
    expect(url.hostname).toBe('graph.instagram.com');
    expect(url.pathname).toBe('/v24.0/20/conversations');
    expect(url.searchParams.get('platform')).toBe('instagram');
    expect(url.searchParams.has('access_token')).toBe(false);
    const rows = db.raw.prepare('SELECT id,sender_id,recipient_id,content FROM instagram_messages ORDER BY id').all();
    expect(rows).toEqual([{ id: 'mid-in-1', sender_id: '9001', recipient_id: '20', content: '在庫はありますか' }]);
  });

  it('Workerでは一覧をすぐ返し、読み込みは裏で続けて、次の読み直しで出す', async () => {
    await seedConnection();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(metaConversations), { status: 200 })));
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); }, passThroughOnException() {}, props: {} };
    const first = await app().request('/api/instagram/inbox?lineAccountId=a1', {}, undefined, ctx as never);
    expect(first.status).toBe(200);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    const again = await app().request('/api/instagram/inbox?lineAccountId=a1', {}, undefined, ctx as never);
    expect((await again.json() as { data: { total: number } }).data.total).toBe(1);
  });

  it('1分以内に開き直しても、Metaへは1回しか問い合わせず、同じDMを二重に保存しない', async () => {
    await seedConnection();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(metaConversations), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await openInbox();
    await openInbox();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_messages').get() as { n: number }).n).toBe(1);
  });

  it('DMの許可が無い接続では、Metaへ問い合わせない', async () => {
    await seedConnection('instagram_business_basic,instagram_business_content_publish');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await openInbox();
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Metaが失敗しても、受信箱の一覧はそのまま出す', async () => {
    await seedConnection();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await openInbox();
    expect(res.status).toBe(200);
    expect((await res.json() as { data: { total: number } }).data.total).toBe(0);
  });

  it('接続を解除すると、最後に読み込んだ時刻の記録もいっしょに消す', async () => {
    await seedConnection();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(metaConversations), { status: 200 })));
    await openInbox();
    const keys = () => db.raw.prepare("SELECT key FROM account_settings WHERE key LIKE 'instagram.dm_pulled_at:%'").all();
    expect(keys()).toEqual([{ key: 'instagram.dm_pulled_at:igc-1' }]);
    const res = await app().request('/api/instagram/connection?lineAccountId=a1', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedVersion: 1 }),
    });
    expect(res.status).toBe(200);
    expect(keys()).toEqual([]);
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM instagram_messages').get() as { n: number }).n).toBe(0);
  });

  it('2ページ目の読み込みでは、Metaへ問い合わせない', async () => {
    await seedConnection();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const cursor = btoa(JSON.stringify(['a1', new Date().toISOString(), 'x']));
    await app().request(`/api/instagram/inbox?lineAccountId=a1&cursor=${encodeURIComponent(cursor)}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Metaの1件を受信DMとして扱うかの判定', () => {
  it('店側の送信・本文なし・時刻なし・番号の形が違うものは扱わない', () => {
    const base = { id: 'm', message: 'こんにちは', created_time: '2026-12-14T11:30:00+0000', from: { id: '9001' } };
    expect(inboundFromMeta(base, '20')).toEqual({ id: 'm', sender: '9001', text: 'こんにちは', receivedAt: '2026-12-14T11:30:00.000Z' });
    expect(inboundFromMeta({ ...base, from: { id: '20' } }, '20')).toBeNull();
    expect(inboundFromMeta({ ...base, message: '' }, '20')).toBeNull();
    expect(inboundFromMeta({ ...base, created_time: 'x' }, '20')).toBeNull();
    expect(inboundFromMeta({ ...base, from: { id: 'abc' } }, '20')).toBeNull();
  });
});
