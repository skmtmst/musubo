import { Hono } from 'hono';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { instagram } from './instagram.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import {
  verifyInstagramSignature,
  purgeInstagramTransientData,
  instagramConfig,
  instagramUrlDetail,
  instagramUrlScopes,
} from '../services/instagram.js';
let db: SqliteD1;
const admin: AuthenticatedStaff = {
  id: 'staff',
  name: '管理者',
  role: 'admin',
  readOnly: false,
  tenantId: 't1',
  permissionKeys: [],
};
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
function app(
  staff = admin,
  configured = true,
  extraOrEnforce: Record<string, string> | boolean = {},
  enforceFeaturesArg = false,
) {
  const enforceFeatures = typeof extraOrEnforce === 'boolean' ? extraOrEnforce : enforceFeaturesArg;
  const extra = typeof extraOrEnforce === 'boolean' ? {} : extraOrEnforce;
  const a = new Hono<Env>();
  a.use('*', async (c, next) => {
    c.env = { DB: db.db, ...(configured ? config : {}), ...extra } as Env['Bindings'];
    c.set('staff', staff);
    await next();
  });
  if (enforceFeatures) a.use('/api/*', featureEnforcementMiddleware);
  a.route('/', instagram);
  return a;
}
function req(
  path: string,
  body?: unknown,
  method = 'POST',
  staff = admin,
  configured = true,
) {
  return app(staff, configured).request(
    path + (path.includes('?') ? '&' : '?') + 'lineAccountId=a1',
    {
      method: body === undefined ? 'GET' : method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
}
type Payload = {
  data: {
    url: string;
    attemptId: string;
    state: string;
    dmReconnectRequired: boolean;
    connection: { version: number; id: string };
    connections: { id: string; instagramId: string; state: string; version: number }[];
    version: number;
    connected: boolean;
    value: unknown;
    messages: unknown[];
    total: number;
  };
};
const read = async (r: Response) => (await r.json()) as Payload;
beforeEach(() => {
  db = createTestD1();
  db.raw.exec(
    "INSERT INTO tenants(id,name) VALUES('t1','1'),('t2','2'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a1','1','1','','','t1'),('a2','2','2','','','t2');",
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: URL | string) => {
      const u = new URL(String(url)),
        path = u.pathname;
      const result = path.endsWith('/oauth/access_token')
        ? {
            data: [
              {
                access_token: 'short_mock',
                user_id: '20',
                permissions:
                  'instagram_business_basic,instagram_business_content_publish',
              },
            ],
          }
        : path.endsWith('/access_token') ||
            path.endsWith('/refresh_access_token')
          ? // 長期の合鍵への交換と、その期限延ばし（graph.instagram.com、版を付けない）
            { access_token: 'long_mock', expires_in: 60 * 86400 }
          : path.endsWith('/subscribed_apps')
            ? { success: true }
            : path.endsWith('/media')
              ? { data: [{ id: 'post1', caption: '新着' }] }
              : { id: '20', username: 'test_ig' };
      return Response.json(result);
    }),
  );
});
afterEach(() => {
  db.raw.close();
  vi.unstubAllGlobals();
});
async function connect() {
  const start = await read(await req('/api/instagram/oauth/start', {}));
  const url = new URL(start.data.url);
  expect(url.origin + url.pathname).toBe(
    'https://www.instagram.com/oauth/authorize',
  );
  expect(url.searchParams.get('client_id')).toBe(config.INSTAGRAM_APP_ID);
  expect(url.searchParams.get('response_type')).toBe('code');
  expect(url.searchParams.get('scope')).toContain(
    'instagram_business_content_publish',
  );
  expect(url.searchParams.get('scope')).toContain('instagram_business_manage_messages');
  expect(url.searchParams.get('force_reauth')).toBe('true');
  const state = url.searchParams.get('state')!;
  const callback = await req(
    '/api/instagram/oauth/callback?' +
      new URLSearchParams({ state, code: 'mock_code' }),
  );
  expect(callback.status).toBe(302);
  const returned = new URL(callback.headers.get('location')!);
  expect(returned.pathname).toBe('/settings/sns');
  expect(returned.searchParams.get('instagram')).toBe('connected');
  expect(returned.searchParams.get('account_id')).toBe('a1');
  expect(start.data.attemptId).toMatch(/^[a-f0-9]{64}$/);
  expect(returned.searchParams.get('instagram_attempt')).toBe(start.data.attemptId);
  expect(returned.href).not.toContain(state);
  return state;
}

async function callback(query: Record<string, string>) {
  const start = await read(await req('/api/instagram/oauth/start', {}));
  const state = new URL(start.data.url).searchParams.get('state')!;
  const res = await req('/api/instagram/oauth/callback?' + new URLSearchParams({ state, ...query }));
  expect(res.status).toBe(302);
  return new URL(res.headers.get('location')!);
}
it('接続時に受け取ったDM権限と接続期限を受信箱の利用者に返す', async () => {
  await connect();
  const path = '/api/instagram/inbox-status?lineAccountId=a1';
  const prod = { DEPLOY_ENV: 'production' };
  const state = async (env: Record<string, string>) => (await read(await app(admin, true, env).request(path))).data.state;
  expect(await state(prod)).toBe('permission_required');
  db.raw.exec("UPDATE instagram_connections SET scopes=scopes || ',instagram_business_manage_messages'");
  expect(await state(prod)).toBe('ready');
  db.raw.exec("UPDATE instagram_connections SET expires_at='2000-01-01'");
  expect(await state(prod)).toBe('disconnected');
});

it('同じ送信者でも店舗のInstagramアカウントごとに履歴・既読・返信先を分ける', async () => {
  await connect();
  const now = new Date().toISOString();
  const insert = db.raw.prepare(`INSERT INTO instagram_messages(id,line_account_id,instagram_id,sender_id,recipient_id,content,received_at,created_at)
    VALUES(?,'a1',?,'customer',?,?,?,?)`);
  insert.run('owned', '20', '20', '本店', now, now);
  insert.run('former', '21', '21', '別店舗', now, now);
  const path = '/api/instagram/conversations/customer';
  expect((await req(path)).status).toBe(400);
  const history = await read(await req(path + '?instagramId=20'));
  expect(history.data.messages).toEqual([expect.objectContaining({ content: '本店' })]);
  expect((await req(path + '/read?instagramId=20', {})).status).toBe(200);
  expect(db.raw.prepare('SELECT sender_id FROM instagram_inbox_reads').get()).toEqual({ sender_id: JSON.stringify(['20','customer']) });
  const send = vi.fn();
  vi.stubGlobal('fetch', send);
  const options = { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ text: '返信' }) };
  const response = await app().request('/api/instagram/messages/former/reply?lineAccountId=a1', options);
  expect(response.status).toBe(409);
  expect(await response.text()).toContain('接続が切れ');
  expect(send).not.toHaveBeenCalled();
});

it('不明な送信は確認まで新しいキーでも再送せず、送信済みの確認後は次の返信ができる', async () => {
  await connect();
  const now = new Date().toISOString();
  db.raw.exec("UPDATE instagram_connections SET scopes=scopes || ',instagram_business_manage_messages'");
  db.raw.prepare(`INSERT INTO instagram_messages(id,line_account_id,instagram_id,sender_id,recipient_id,content,received_at,created_at)
    VALUES('m1','a1','20','customer','20','hello',?,?)`).run(now, now);
  const send = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(Response.json({message_id:'second'}));
  vi.stubGlobal('fetch', send);
  const first = crypto.randomUUID();
  const reply = (key: string) => app().request('/api/instagram/messages/m1/reply?lineAccountId=a1', {
    method: 'POST', headers: { 'Content-Type':'application/json','Idempotency-Key':key }, body:JSON.stringify({text:'返信'}),
  });
  expect((await reply(first)).status).toBe(502);
  expect((await reply(crypto.randomUUID())).status).toBe(409);
  const history = await req('/api/instagram/conversations/customer?instagramId=20');
  expect(await history.json()).toMatchObject({data:{pendingReply:{key:first,canResolve:true}}});
  expect((await req('/api/instagram/conversations/customer/resolve?instagramId=21', {key:first,outcome:'sent'})).status).toBe(409);
  expect((await req('/api/instagram/conversations/customer/resolve?instagramId=20', {key:first,outcome:'sent'})).status).toBe(200);
  expect((await reply(first)).status).toBe(200);
  expect(send).toHaveBeenCalledTimes(1);
  expect((await reply(crypto.randomUUID())).status).toBe(200);
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([10, 190])('Metaが返信を明示的に拒否したら予約を解放する（%i）', async code => {
  await connect();
  const now = new Date().toISOString();
  db.raw.exec("UPDATE instagram_connections SET scopes=scopes || ',instagram_business_manage_messages'");
  db.raw.prepare(`INSERT INTO instagram_messages(id,line_account_id,instagram_id,sender_id,recipient_id,content,received_at,created_at)
    VALUES('m','a1','20','sender','20','DM',?,?)`).run(now, now);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code } }, { status: 400 })));
  const res = await app().request('/api/instagram/messages/m/reply?lineAccountId=a1', {
    method: 'POST', headers: {'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()}, body: JSON.stringify({text:'reply'}),
  });
  expect(res.status).toBe(code === 190 ? 409 : 422);
  expect(db.raw.prepare('SELECT count(*) AS n FROM instagram_outbound_messages').get()).toEqual({ n: 0 });
  expect((await read(await req('/api/instagram/inbox-status'))).data.state).toBe(code === 190 ? 'disconnected' : 'ready');
});

it('接続がなく照合できない予約は理由を残して未送信確定する', async () => {
  const key = crypto.randomUUID();
  db.raw.prepare(`INSERT INTO instagram_outbound_messages(idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,created_at)
    VALUES(?,'a1','20','sender','staff','reply','pending',?)`).run(key, new Date().toISOString());
  const resolve = () => req('/api/instagram/conversations/sender/resolve?instagramId=20', { key, outcome: 'not_sent', reason: 'Instagram画面で未着を確認' });
  expect((await resolve()).status).toBe(409);
  db.raw.exec("UPDATE instagram_outbound_messages SET created_at='2000-01-01T00:00:00.000Z'");
  expect((await resolve()).status).toBe(200);
  expect(db.raw.prepare('SELECT status FROM instagram_outbound_messages WHERE idempotency_key=?').get(key)).toEqual({ status: 'not_sent_confirmed' });
});

it.each(['ok','subscription_failed','echo_failed','personal'])('店舗のOAuthだけでDMの通知を登録する（%s）', async mode => {
  const subscribed: string[] = [];
  const upstream = vi.mocked(fetch).getMockImplementation()!;
  vi.stubGlobal('fetch', vi.fn(async (url: URL | string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.hostname === 'api.instagram.com') return Response.json({data:[{access_token:'short_mock',user_id:'20',
      permissions:'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages'}]});
    if (u.pathname.endsWith('/me')) return Response.json({id:'20',username:'shop',account_type: mode === 'personal' ? 'PERSONAL' : 'BUSINESS'});
    if (u.pathname.endsWith('/subscribed_apps')) {
      if (init?.method !== 'POST') return Response.json({data:[{id:config.META_APP_ID,subscribed_fields:['comments']}]});
      subscribed.push(u.searchParams.get('subscribed_fields') ?? '');
      return Response.json({success: mode === 'ok' || (mode === 'echo_failed' && !subscribed.at(-1)?.includes('message_echoes'))});
    }
    return upstream(url, init);
  }));
  const back = await callback({code:'mock_code'});
  expect(back.searchParams.get('instagram')).toBe(mode === 'ok' || mode === 'echo_failed' ? 'connected' : 'failed');
  expect(subscribed).toEqual(mode === 'personal' ? [] : mode === 'subscription_failed' ? ['comments,messages'] : ['comments,messages','comments,messages,message_echoes']);
  const list = await read(await req('/api/instagram/connections'));
  expect(list.data.connections).toHaveLength(mode === 'ok' || mode === 'echo_failed' ? 1 : 0);
  if (mode === 'echo_failed') expect(list.data.connections[0]).toMatchObject({ echoSubscription: 'unavailable' });
  if (mode === 'ok' || mode === 'echo_failed') expect((await read(await req('/api/instagram/inbox-status'))).data.state).toBe('ready');
});
