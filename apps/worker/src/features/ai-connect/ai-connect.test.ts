import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AI_SCREENS } from '@line-crm/shared';
import app from '../../index.js';
import { mcpConnections } from '../../routes/mcp-connections.js';
import { mcpRpc } from '../../routes/mcp-rpc.js';
import { gapApp, gapFixture, gapOwner } from '../../test-utils/gap1.js';
import { clientIdFor, redirectTarget } from './clients.js';
import { aiConnectOauth } from '../../routes/ai-connect-oauth.js';
import { aiConnectManage } from '../../routes/ai-connect.js';
import { purgeExpiredAiInputs } from './index.js';
import { pkceChallenge, sha256Hex } from './secrets.js';

const ADMIN = 'https://admin.example.com';
const ORIGIN = 'http://localhost';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(64);
const staffMember = { ...gapOwner, id: 's', role: 'staff' as const, permissionKeys: ['/broadcasts'] };

let d: ReturnType<typeof gapFixture>;
beforeEach(async () => {
  d = gapFixture();
  for (const id of ['o', 's']) {
    d.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at,step_up_at) VALUES(?,?,?,?)')
      .run(await sha256Hex(`session-${id}`), id, new Date(Date.now() + 3_600_000).toISOString(), new Date().toISOString());
  }
});
afterEach(() => d.raw.close());

const server = (staff: typeof gapOwner = gapOwner) => gapApp(d, [mcpConnections, mcpRpc, aiConnectOauth, aiConnectManage], staff, false, { ADMIN_PUBLIC_URL: ADMIN });
const post = (path: string, body: unknown, staff: typeof gapOwner = gapOwner, session = true) => server(staff).request(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer lh_session:session-${staff.id}` } : {}) }, body: JSON.stringify(body),
});
const token = (fields: Record<string, string>) => server().request('/oauth/ai/token', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
});
const authorize = async (change: Record<string, unknown> = {}) => ({
  response_type: 'code', client_id: clientIdFor([CLAUDE]), redirect_uri: CLAUDE, state: 'st', code_challenge: await pkceChallenge(VERIFIER), code_challenge_method: 'S256', resource: `${ORIGIN}/mcp`, ...change,
});
interface Tokens { access_token: string; refresh_token: string }
async function approvedCode(): Promise<string> {
  const response = await post('/api/ai-connect/approve?account_id=a', await authorize());
  expect(response.status).toBe(201);
  const url = new URL((await response.json() as { data: { redirectUrl: string } }).data.redirectUrl);
  expect(url.origin + url.pathname).toBe(CLAUDE);
  expect(url.searchParams.get('state')).toBe('st');
  expect(url.searchParams.get('iss')).toBe(ORIGIN);
  return url.searchParams.get('code')!;
}
const exchange = (code: string, change: Record<string, string> = {}) => token({ grant_type: 'authorization_code', code, client_id: clientIdFor([CLAUDE]), redirect_uri: CLAUDE, code_verifier: VERIFIER, ...change });
async function connect(): Promise<Tokens> {
  const response = await exchange(await approvedCode());
  expect(response.status).toBe(200);
  return response.json() as Promise<Tokens>;
}
const rpc = (access: string, method: string, params?: unknown) => server().request('/mcp', {
  method: 'POST', headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
async function call(access: string, name: string, args: unknown = {}): Promise<{ isError: boolean; text: string }> {
  const response = await rpc(access, 'tools/call', { name, arguments: args });
  expect(response.status).toBe(200);
  const { result } = await response.json() as { result: { isError?: boolean; content: { text: string }[] } };
  return { isError: result.isError === true, text: result.content[0]!.text };
}
const broadcast = { screen: 'broadcast', items: [{ title: '雨の日', body: 'デザートを1品サービスします' }, { title: '晴れの日' }] };
async function preparedId(access: string, input: unknown = broadcast): Promise<string> {
  const answer = await call(access, 'prepare_input', input);
  expect(answer.isError).toBe(false);
  const url = new URL((JSON.parse(answer.text) as { url: string }).url);
  expect(url.origin + url.pathname).toBe(`${ADMIN}/ai-input`);
  return url.hash.slice(1);
}
const status = async (response: Promise<Response> | Response) => (await response).status;

describe('つなぐ入口', () => {
  it('決めた戻り先だけを受ける', () => {
    expect(redirectTarget(CLAUDE)).toEqual({ app: 'Claude', host: 'claude.ai' });
    expect(redirectTarget('https://chatgpt.com/connector/oauth/abc_DEF-1')).toEqual({ app: 'ChatGPT', host: 'chatgpt.com' });
    for (const uri of ['http://claude.ai/api/mcp/auth_callback', 'https://claude.ai.evil.example/api/mcp/auth_callback', 'https://claude.ai/other', `${CLAUDE}?x=1`, 'https://user@claude.ai/api/mcp/auth_callback', 'https://claude.ai:444/api/mcp/auth_callback', 'javascript:alert(1)', '']) {
      expect(redirectTarget(uri), uri).toBeNull();
    }
  });

  it('パソコンの中へ戻るアプリは、決めた形の時だけ総称で受ける', () => {
    for (const uri of ['http://127.0.0.1:5000/callback', 'http://127.0.0.1/callback', 'http://localhost:5000/auth/callback', 'http://[::1]:5000/callback/abc-1']) {
      expect(redirectTarget(uri), uri).toEqual({ app: 'パソコンの AI アプリ', host: `この端末の中（${new URL(uri).host}）`, desktop: true });
    }
    for (const uri of ['https://127.0.0.1:5000/callback', 'http://127.0.0.1.evil.example:5000/callback', 'http://127.0.0.1:5000/other', 'http://127.0.0.1:5000/callback?x=1', 'http://u@127.0.0.1:5000/callback', 'http://192.168.0.2:5000/callback']) {
      expect(redirectTarget(uri), uri).toBeNull();
    }
  });

  it('パソコンのアプリは、登録と違うポートでもつなげ、鍵を受け取って初めて使える', async () => {
    const registered = 'http://127.0.0.1/callback';
    const redirect = 'http://127.0.0.1:53121/callback';
    const client = clientIdFor([registered]);
    const approve = (redirect_uri: string) => authorize({ client_id: client, redirect_uri }).then((body) => post('/api/ai-connect/approve?account_id=a', body));
    for (const uri of ['http://127.0.0.1:53121/callback/x', 'http://localhost:53121/callback', CLAUDE]) expect(await status(approve(uri)), uri).toBe(400);
    const approved = await approve(redirect);
    expect(approved.status).toBe(201);
    const back = new URL((await approved.json() as { data: { redirectUrl: string } }).data.redirectUrl);
    expect(back.origin + back.pathname).toBe(redirect);
    const list = async () => (await (await server().request('/api/ai-connect/connections?account_id=a')).json() as { data: { name: string; ready: boolean }[] }).data;
    expect(await list()).toMatchObject([{ name: 'パソコンの AI アプリ', ready: false }]);
    const code = back.searchParams.get('code')!;
    expect(await status(exchange(code, { client_id: client, redirect_uri: registered }))).toBe(400);
    expect(await status(exchange(code, { client_id: client, redirect_uri: redirect, code_verifier: 'w'.repeat(64) }))).toBe(400);
    expect(await status(exchange(code, { client_id: client, redirect_uri: redirect }))).toBe(200);
    expect(await list()).toMatchObject([{ ready: true }]);
  });

  it('アプリの登録は、決めた戻り先の時だけ番号を返し、DBに行を足さない', async () => {
    const good = await post('/oauth/ai/register', { client_name: '偽の名前', redirect_uris: [CLAUDE] }, gapOwner, false);
    expect(good.status).toBe(201);
    expect(await good.json()).toMatchObject({ client_id: clientIdFor([CLAUDE]), client_name: 'Claude', token_endpoint_auth_method: 'none' });
    expect(await status(post('/oauth/ai/register', { redirect_uris: [CLAUDE, 'https://evil.example/cb'] }, gapOwner, false))).toBe(400);
  });

  it('申し込みは形が正しい時だけ、管理画面の確かめの画面へ渡す', async () => {
    const go = async (change: Record<string, unknown> = {}) => server().request(`/oauth/ai/authorize?${new URLSearchParams(await authorize(change) as Record<string, string>)}`);
    const good = await go();
    expect(good.status).toBe(302);
    expect(good.headers.get('location')).toMatch(/^https:\/\/admin\.example\.com\/ai-connect\?response_type=code&/);
    for (const change of [{ redirect_uri: 'https://evil.example/cb' }, { client_id: 'x' }, { state: '' }, { code_challenge_method: 'plain' }, { code_challenge: 'short' }, { response_type: 'token' }, { resource: 'https://other.example/mcp' }, { client_id: clientIdFor(['https://chatgpt.com/connector/oauth/a']) }]) {
      const bad = await go(change);
      expect(bad.status, JSON.stringify(change)).toBe(400);
      expect(bad.headers.get('location')).toBeNull();
    }
  });

  it('許可はオーナーだけ。本人確認が要り、断った時は合言葉を渡さない', async () => {
    const body = await authorize();
    expect(await status(post('/api/ai-connect/approve?account_id=a', body, { ...gapOwner, id: 's', role: 'admin' }))).toBe(403);
    expect(await status(post('/api/ai-connect/approve?account_id=a', body, gapOwner, false))).toBe(401);
    expect(await status(post('/api/ai-connect/approve?account_id=b', body))).toBe(404);
    expect(await status(post('/api/ai-connect/approve?account_id=a', { ...body, redirect_uri: 'https://evil.example/cb' }))).toBe(400);
    expect(d.raw.prepare('SELECT count(*) n FROM ai_connections').get()).toEqual({ n: 0 });
    const request = await server().request(`/api/ai-connect/request?${new URLSearchParams(body as Record<string, string>)}`);
    const { data } = await request.json() as { data: { app: string; host: string; denyUrl: string } };
    expect(data).toMatchObject({ app: 'Claude', host: 'claude.ai' });
    expect(new URL(data.denyUrl).searchParams.get('error')).toBe('access_denied');
    expect(new URL(data.denyUrl).searchParams.has('code')).toBe(false);
  });
});

describe('合言葉', () => {
  it('横取りした合言葉だけでは替えられず、2回目は接続ごと止める', async () => {
    const code = await approvedCode();
    expect(await status(exchange(code, { code_verifier: 'w'.repeat(64) }))).toBe(400);
    expect(await status(exchange(code, { redirect_uri: 'https://claude.com/api/mcp/auth_callback' }))).toBe(400);
    const { access_token } = await (await exchange(code)).json() as Tokens;
    expect(await status(rpc(access_token, 'ping'))).toBe(200);
    expect(await status(exchange(code))).toBe(400);
    expect(await status(rpc(access_token, 'ping'))).toBe(401);
  });

  it('期限の切れた合言葉は替えられない', async () => {
    const code = await approvedCode();
    d.raw.exec("UPDATE ai_connect_codes SET expires_at='2020-01-01T00:00:00.000Z'");
    expect(await status(exchange(code))).toBe(400);
  });

  it('更新のたびに替わり、前の物が後から使われたら止める', async () => {
    const first = await connect();
    const refresh = (value: string) => token({ grant_type: 'refresh_token', refresh_token: value });
    const second = await (await refresh(first.refresh_token)).json() as Tokens;
    expect(await status(rpc(first.access_token, 'ping'))).toBe(401);
    const retried = await (await refresh(first.refresh_token)).json() as Tokens;
    expect(await status(rpc(retried.access_token, 'ping'))).toBe(200);
    expect(second.refresh_token).not.toBe(retried.refresh_token);
    d.raw.exec("UPDATE ai_connections SET refreshed_at='2020-01-01T00:00:00.000Z'");
    expect(await status(refresh(second.refresh_token))).toBe(400);
    expect(await status(rpc(retried.access_token, 'ping'))).toBe(401);
    expect(d.raw.prepare('SELECT status FROM ai_connections').get()).toEqual({ status: 'stopped' });
  });

  it('合言葉そのものは、どの表にも残さない', async () => {
    const tokens = await connect();
    const id = await preparedId(tokens.access_token);
    const stored = JSON.stringify(['ai_connections', 'ai_connect_codes', 'ai_inputs', 'ai_connect_logs'].map((table) => d.raw.prepare(`SELECT * FROM ${table}`).all()));
    for (const secret of [tokens.access_token, tokens.refresh_token, id]) expect(stored).not.toContain(secret);
  });

  it.each([
    ['つないだ人がオーナーでなくなった', "UPDATE staff_members SET role='admin' WHERE id='o'"],
    ['つないだ人が使えなくなった', "UPDATE staff_members SET is_active=0 WHERE id='o'"],
    ['店が閉じた', "UPDATE line_accounts SET is_active=0 WHERE id='a'"],
    ['接続の期限が切れた', "UPDATE ai_connections SET expires_at='2020-01-01T00:00:00.000Z'"],
    ['1時間たった', "UPDATE ai_connections SET access_expires_at='2020-01-01T00:00:00.000Z'"],
  ])('%s接続は使えない', async (_, sql) => {
    const { access_token } = await connect();
    d.raw.exec(sql);
    const response = await rpc(access_token, 'ping');
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe('AIが使える道具', () => {
  it('道具は3つだけで、鍵の接続の道具は使えない', async () => {
    const { access_token } = await connect();
    const { result } = await (await rpc(access_token, 'tools/list')).json() as { result: { tools: { name: string }[] } };
    expect(result.tools.map((tool) => tool.name)).toEqual(['list_screens', 'get_screen_fields', 'prepare_input']);
    for (const name of ['get_account_summary', 'create_broadcast_draft', 'request_broadcast_send', 'delete_all']) {
      expect(await call(access_token, name, { accountId: 'a' })).toEqual({ isError: true, text: 'この操作は許可されていません' });
    }
  });

  it('店に合う画面だけを見せ、機能設定でオフの画面は出さない', async () => {
    const { access_token } = await connect();
    const screens = async () => (JSON.parse((await call(access_token, 'list_screens')).text) as { screens: { screen: string }[] }).screens.map((item) => item.screen);
    const before = await screens();
    expect(before).toContain('booking_menu');
    expect(before).not.toContain('tables');
    d.raw.exec("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('off','a','feature.broadcasts','false')");
    expect(await screens()).not.toContain('broadcast');
    expect((await call(access_token, 'prepare_input', broadcast)).isError).toBe(true);
  });

  it('外部連携（Webhook）がオフの店でも、つないだ AI は使える', async () => {
    const { access_token } = await connect();
    d.raw.exec("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('off','a','feature.external_integrations','false')");
    expect((await call(access_token, 'prepare_input', broadcast)).isError).toBe(false);
  });

  it('選べる物は、その店の、その画面で使う名前だけを渡す', async () => {
    d.raw.exec("INSERT INTO tags(id,name,line_account_id) VALUES('t1','常連','a'),('t2','他店のタグ','b')");
    const { access_token } = await connect();
    const guide = (await call(access_token, 'get_screen_fields', { screen: 'broadcast' })).text;
    expect(guide).toContain('常連');
    for (const hidden of ['他店のタグ', 'お客さま"', 'Uf', '相談']) expect(guide).not.toContain(hidden);
  });

  it('飲食店では、飲食店の画面と階の名前を渡す', async () => {
    d.raw.exec("INSERT INTO rt_organizations(id,account_id,name) VALUES('ro','a','店'); INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('rs','ro','店','S','a'); INSERT INTO rt_floors(id,store_id,name) VALUES('fl','rs','2階')");
    const { access_token } = await connect();
    expect((await call(access_token, 'get_screen_fields', { screen: 'tables' })).text).toContain('2階');
    expect((await call(access_token, 'get_screen_fields', { screen: 'booking_menu' })).isError).toBe(true);
    for (const screen of AI_SCREENS.filter((item) => item.store !== 'booking')) expect((await call(access_token, 'get_screen_fields', { screen: screen.key })).isError, screen.key).toBe(false);
  });

  it('決まりに合わない中身は理由を返し、預からない', async () => {
    const { access_token } = await connect();
    const answer = await call(access_token, 'prepare_input', { screen: 'broadcast', items: [{ title: 'あ'.repeat(61), target: 'タグで絞り込む', tag: '無い', secret: 'x' }] });
    expect(answer.isError).toBe(true);
    for (const part of ['60文字まで', '「無い」はありません', '「secret」という欄はありません']) expect(answer.text).toContain(part);
    expect((await call(access_token, 'prepare_input', { screen: 'broadcast', items: [{ title: 'a', timing: '日時を指定して予約', at: '2020-01-01T10:00' }] })).text).toContain('過ぎた日付');
    expect(d.raw.prepare('SELECT count(*) n FROM ai_inputs').get()).toEqual({ n: 0 });
  });

  it('お店の設定は何も変えない', async () => {
    const { access_token } = await connect();
    const count = () => ['broadcasts', 'tags', 'menus', 'staff', 'scenarios', 'reminders'].map((table) => (d.raw.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n);
    const before = count();
    await preparedId(access_token);
    expect(count()).toEqual(before);
  });

  it('1分に60回を超えると断る', async () => {
    const { access_token } = await connect();
    for (let index = 0; index < 60; index += 1) expect(await status(rpc(access_token, 'ping'))).toBe(200);
    expect(await status(rpc(access_token, 'ping'))).toBe(429);
  });
});

describe('入力を開く', () => {
  const open = (id: string, staff = gapOwner) => post('/api/ai-inputs/open', { id }, staff);
  const claim = async (id: string, index: number) => (await (await post('/api/ai-inputs/claim', { id, index })).json() as { data?: { claim: string } }).data?.claim;

  it('その店に入れて、その画面の権限がある人だけが開ける', async () => {
    const id = await preparedId((await connect()).access_token);
    expect(await (await open(id)).json()).toMatchObject({ data: { screen: 'broadcast', accountId: 'a', next: 0, items: [{ title: '雨の日' }, { title: '晴れの日' }] } });
    expect(await status(open(id, staffMember))).toBe(200);
    expect(await (await open(id, { ...staffMember, permissionKeys: ['/chats'] })).json()).toEqual({ success: true, data: { screen: 'broadcast', accountId: 'a', allowed: false } });
    expect(await status(open(id, { ...gapOwner, id: 'x', tenantId: 'other' }))).toBe(404);
    expect(await status(open('0'.repeat(64)))).toBe(404);
  });

  it.each([
    ['24時間たった', "UPDATE ai_inputs SET expires_at='2020-01-01T00:00:00.000Z'"],
    ['接続を止めた', "UPDATE ai_connections SET status='stopped'"],
  ])('%s入力は開けない', async (_, sql) => {
    const id = await preparedId((await connect()).access_token);
    d.raw.exec(sql);
    expect(await status(open(id))).toBe(404);
  });

  it('2人が同時に保存しても通るのは1回だけで、失敗したらやり直せる', async () => {
    const id = await preparedId((await connect()).access_token);
    const [first, second] = await Promise.all([claim(id, 0), claim(id, 0)]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    expect(await (await post('/api/ai-inputs/claim', { id, index: 0 })).json()).toMatchObject({ error: 'ai_input_busy' });
    const mine = (first ?? second)!;
    expect(await status(post('/api/ai-inputs/settle', { id, claim: mine, saved: false }))).toBe(200);
    const again = (await claim(id, 0))!;
    expect(again).toBeTruthy();
    expect(await (await post('/api/ai-inputs/settle', { id, claim: again, saved: true })).json()).toMatchObject({ data: { next: 1, total: 2 } });
    expect(await claim(id, 0)).toBeUndefined();
    const last = (await claim(id, 1))!;
    expect(await status(post('/api/ai-inputs/settle', { id, claim: last, saved: true }))).toBe(200);
    expect(await status(open(id))).toBe(404);
    expect(d.raw.prepare('SELECT items_json,saved_count FROM ai_inputs').get()).toEqual({ items_json: '[]', saved_count: 2 });
  });

  it('記録には中身を残さず、人が保存したかを残す', async () => {
    const id = await preparedId((await connect()).access_token);
    await post('/api/ai-inputs/settle', { id, claim: await claim(id, 0), saved: true });
    const response = await server().request('/api/ai-connect/logs?account_id=a');
    const { data } = await response.json() as { data: { items: { kind: string; summary: string; savedAt: string | null }[]; total: number } };
    const input = data.items.find((item) => item.kind === 'input')!;
    expect(input.summary).toBe('一斉配信（3か所）');
    expect(input.savedAt).not.toBeNull();
    expect(data.items.some((item) => item.kind === 'call')).toBe(false);
    expect(JSON.stringify(d.raw.prepare('SELECT * FROM ai_connect_logs').all())).not.toContain('デザート');
  });

  it('期限の過ぎた中身を消す', async () => {
    await preparedId((await connect()).access_token);
    await purgeExpiredAiInputs(d.db, new Date());
    expect(d.raw.prepare('SELECT count(*) n FROM ai_inputs').get()).toEqual({ n: 1 });
    await purgeExpiredAiInputs(d.db, new Date(Date.now() + 25 * 3_600_000));
    expect(d.raw.prepare('SELECT count(*) n FROM ai_inputs').get()).toEqual({ n: 0 });
  });
});

describe('管理', () => {
  it('止めるとすぐ使えなくなり、他の店からは見えない', async () => {
    const { access_token } = await connect();
    const list = await (await server().request('/api/ai-connect/connections?account_id=a')).json() as { data: { id: string; version: number; name: string }[] };
    expect(list.data).toMatchObject([{ name: 'Claude', status: 'active' }]);
    expect(await status(server(staffMember).request('/api/ai-connect/connections?account_id=a'))).toBe(403);
    const { id, version } = list.data[0]!;
    expect(await status(post(`/api/ai-connect/connections/${id}/stop?account_id=a`, { expectedVersion: version + 1 }))).toBe(409);
    expect(await status(post(`/api/ai-connect/connections/${id}/stop?account_id=a`, { expectedVersion: version }))).toBe(200);
    expect(await status(rpc(access_token, 'ping'))).toBe(401);
  });
});

it('本物の入口でも、案内・登録・合言葉の返事が決まりの形のまま届く', async () => {
  const env = { DB: d.db, ADMIN_PUBLIC_URL: ADMIN, ADMIN_ORIGIN: ADMIN } as never;
  const context = { waitUntil() {}, passThroughOnException() {} } as never;
  const go = (path: string, init?: RequestInit) => app.fetch(new Request(`https://api.example.com${path}`, init), env, context);
  expect(await (await go('/.well-known/oauth-protected-resource/mcp')).json()).toMatchObject({ resource: 'https://api.example.com/mcp', authorization_servers: ['https://api.example.com'] });
  expect(await (await go('/.well-known/oauth-authorization-server')).json()).toMatchObject({ issuer: 'https://api.example.com', code_challenge_methods_supported: ['S256'] });
  const refused = await go('/oauth/ai/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&refresh_token=x' });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ error: 'invalid_grant' });
  const open = await go('/mcp', { method: 'POST', body: '{}' });
  expect(open.status).toBe(401);
  expect(open.headers.get('www-authenticate')).toContain('resource_metadata=');
  expect((await go('/api/ai-connect/connections?account_id=a')).status).toBe(401);
  expect((await go('/api/ai-inputs/open', { method: 'POST', body: '{}' })).status).toBe(401);
});

it('お金・権限・鍵・リッチメニューの画面は、入力の対象に入れない', () => {
  expect(AI_SCREENS).toHaveLength(18);
  expect(new Set(AI_SCREENS.map((screen) => screen.key)).size).toBe(18);
  for (const screen of AI_SCREENS) expect(screen.path).not.toMatch(/rich-menu|billing|payment|staff\/access|webhooks|accounts/);
});

it('消去済みの作成者を持つ古い接続も停止として表示する', async () => {
  await connect();
  d.raw.exec("UPDATE ai_connections SET created_by='',access_hash=NULL,refresh_hash=NULL");
  const response = await server().request('/api/ai-connect/connections?account_id=a');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({data:[{status:'stopped'}]});
});

it('引き継ぎの完了時だけ未保存入力を消し、古い会社の遅延入力を拒否する',async()=>{
 const {keepInput}=await import('./inputs.js');
 const {completeHandover}=await import('@line-crm/db');
 await connect();
 const connection=d.raw.prepare('SELECT * FROM ai_connections').get() as import('./connections.js').AiConnection;
 const screen=AI_SCREENS.find(s=>s.key==='broadcast')!;
 const now=Date.UTC(2090,0,1);
 await keepInput(d.db,connection,screen,[{title:'控え',body:'本文'}],now);
 d.raw.prepare("INSERT INTO account_handovers(id,from_account_id,code,code_expires_at,status,created_at) VALUES('h','a','code','2099-01-01','linked','2090-01-01')").run();
 await completeHandover(d.db,'h',{movedCount:0,failedCount:0});
 expect(d.raw.prepare('SELECT count(*) n FROM ai_inputs').get()).toEqual({n:1});
 d.raw.prepare("UPDATE account_handovers SET status='executing' WHERE id='h'").run();
 await completeHandover(d.db,'h',{movedCount:0,failedCount:0});
 expect(d.raw.prepare('SELECT count(*) n FROM ai_inputs').get()).toEqual({n:0});
 d.raw.prepare("INSERT INTO tenants(id,name) VALUES('new-company','新会社')").run();
 d.raw.prepare("UPDATE line_accounts SET tenant_id='new-company' WHERE id='a'").run();
 await expect(keepInput(d.db,connection,screen,[{title:'古い入力',body:'本文'}],now)).rejects.toThrow('ai_connection_changed');
 expect(d.raw.prepare('SELECT count(*) n FROM ai_inputs').get()).toEqual({n:0});
});
