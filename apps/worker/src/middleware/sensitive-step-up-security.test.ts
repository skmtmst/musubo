import { sensitiveStepUpSatisfied } from '../lib/step-up.js';
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { app } from '../index.js';
import { type Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { sensitiveOperationMiddleware, dangerousOperationPurpose } from './sensitive-step-up.js';
import { deleteOtherAdminSessions, rememberStepUpPlace } from '@line-crm/db';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { sha256Hex } from './auth.js';
import { issueSession } from '../services/admin-session.js';
const opened: ReturnType<typeof createTestD1>[] = [];
afterEach(() => opened.splice(0).forEach(d => d.raw.close()));
describe('dangerous operations require reauthentication before releasing data or mutating', () => {
  it.each([
    ['GET','/api/friends/exports/job/download'], ['POST','/api/common-vars/exports/job/regenerate'], ['GET','/api/events/e/applicants.csv'],
    ['POST','/api/broadcasts/b/send'], ['POST','/api/broadcasts/b/send-segment'],
    ['POST','/api/ops/impersonation/start'], ['POST','/api/ops/impersonation/pii-reveal'],
    ['PATCH','/api/staff/member'], ['POST','/api/ops/members'], ['GET','/api/line-accounts/a/credentials'],
  ])('%s %s stops before the handler with missing, expired, wrong-session and consumed grants', async (method,path) => {
    const db=createTestD1();opened.push(db);
    db.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES ('actor','Fixture','owner','fixture-unused-key')");
    const tokenHash=await sha256Hex('fixture-grant'), sessionHash=await sha256Hex('fixture-session');
    const purpose=dangerousOperationPurpose(method,path)!;
    const a=new Hono<Env>();let reached=0;
    a.use('*',async(c,next)=>{c.set('staff',{id:'actor',name:'Fixture',role:'owner',readOnly:false});await next();});
    a.use('*',sensitiveOperationMiddleware);a.on(method,path,async c=>{if(!await sensitiveStepUpSatisfied(c,purpose))return c.json({code:'STEP_UP_REQUIRED'},401);reached++;return c.text('sensitive fixture');});
    const request=(token?:string,session='fixture-session')=>a.request(path,{method,headers:{Authorization:`Bearer lh_session:${session}`,...token?{'X-Step-Up-Token':token}:{}}},{DB:db.db} as Env['Bindings']);
    expect((await request()).status).toBe(401);expect(reached).toBe(0);
    // いつもと違うログインの、まだ1度も確かめていないセッションにする（一斉配信もここでは必ず聞く）。
    db.raw.prepare("INSERT INTO admin_sessions(token_hash,staff_id,expires_at,unfamiliar_at) VALUES (?, 'actor', ?, datetime('now'))").run(sessionHash,new Date(Date.now()+60000).toISOString());
    db.raw.prepare("INSERT INTO auth_step_up_grants(token_hash,staff_id,purpose,session_token_hash,expires_at,created_at) VALUES (?, 'actor', ?, ?, ?, datetime('now'))").run(tokenHash,purpose,sessionHash,new Date(Date.now()-60000).toISOString());
    expect((await request('fixture-grant')).status).toBe(401);
    db.raw.prepare('UPDATE auth_step_up_grants SET expires_at=?').run(new Date(Date.now()+60000).toISOString());
    expect((await request('fixture-grant','other-session')).status).toBe(401);expect(reached).toBe(0);
    expect((await request('fixture-grant')).status).toBe(200);expect(reached).toBe(1);
    expect((await request('fixture-grant')).status).toBe(401);expect(reached).toBe(1);
  });
  it('also protects format=csv while leaving ordinary lists and auth bootstrap usable',()=>{
    expect(dangerousOperationPurpose('GET','/api/friends','csv')).toBe('data.export');
    expect(dangerousOperationPurpose('GET','/api/friends')).toBeNull();
    expect(dangerousOperationPurpose('POST','/api/auth/step-up')).toBeNull();
  });
});

it.each([
  ['PUT','/api/broadcasts/new'], ['POST','/api/broadcasts/new/send'],['POST','/api/broadcasts/new/retry-failed'],
  ['POST','/api/hq/broadcasts/run/targets/store/retry'],['GET','/api/media/item/download'],
])('mounted application %s %s denies API-key-only requests before sensitive work',async(method,path)=>{
  const db=createTestD1();opened.push(db);
  db.raw.prepare("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES ('store','fixture-channel','Fixture','unused','unused',?)").run(DEFAULT_TENANT_ID);
  db.raw.exec("INSERT INTO broadcasts(id,title,message_type,message_content,line_account_id) VALUES ('new','Fixture','text','fixture','store'); UPDATE broadcasts SET status='scheduled' WHERE id='new'; INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES ('item','store','image','fixture.png','image/png',1,'media/fixture.png')");
  const res=await app.request(path,{method,headers:{Authorization:'Bearer fixture-master','CF-Connecting-IP':'203.0.113.47',...method==='PUT'?{'Content-Type':'application/json'}:{}},...method==='PUT'?{body:JSON.stringify({title:'Changed fixture',expectedVersion:1})}:{}},{DB:db.db,API_KEY:'fixture-master',DEPLOY_ENV:'test'} as Env['Bindings']);
  expect(res.status).toBe(401);expect(await res.json()).toMatchObject({success:false,error:{code:'STEP_UP_REQUIRED'}});
});

it.each(['POST','PUT'])('scheduled broadcast %s cannot bypass the guard via create/update',async method=>{
  const db=createTestD1();opened.push(db);const a=new Hono<Env>();let reached=0;
  a.use('*',async(c,next)=>{c.set('staff',{id:'actor',name:'Fixture',role:'owner',readOnly:false});await next();});
  a.use('*',sensitiveOperationMiddleware);a.on(method,'/api/broadcasts/item',c=>{reached++;return c.json({success:true});});
  const send=(saveAsDraft:boolean)=>a.request('/api/broadcasts/item',{method,headers:{'Content-Type':'application/json'},body:JSON.stringify({saveAsDraft,scheduledAt:'2030-01-01T00:00:00Z'})},{DB:db.db} as Env['Bindings']);
  expect((await send(false)).status).toBe(401);expect(reached).toBe(0);
  expect((await send(true)).status).toBe(200);expect(reached).toBe(1);
});

async function concurrentGrantFixture() {
  const db = createTestD1(); opened.push(db);
  db.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES ('actor','Fixture','owner','unused-fixture')");
  const expires = new Date(Date.now() + 60000).toISOString();
  db.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES (?, ?, ?)')
    .run(await sha256Hex('session'), 'actor', expires);
  db.raw.prepare(`INSERT INTO auth_step_up_grants(token_hash,staff_id,purpose,session_token_hash,expires_at,created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))`)
    .run(await sha256Hex('grant'), 'actor', 'staff.permissions.change', await sha256Hex('session'), expires);
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'actor', name: 'Fixture', role: 'owner', readOnly: false });
    await next();
  });
  app.get('/export', async c => {
    const checks = await Promise.all(Array.from({ length: 3 }, () => sensitiveStepUpSatisfied(c, 'staff.permissions.change')));
    return c.json({ checks, otherPurpose: await sensitiveStepUpSatisfied(c, 'secrets.reveal') }, checks.every(Boolean) ? 200 : 401);
  });
  const request = () => app.request('/export', { headers: { Authorization: 'Bearer lh_session:session', 'X-Step-Up-Token': 'grant' } }, { DB: db.db } as Env['Bindings']);
  return { db, request };
}

it('parallel guards in one request share one grant; another purpose and request cannot reuse it', async () => {
  const { db, request } = await concurrentGrantFixture();
  const response = await request();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ checks: [true, true, true], otherPurpose: false });
  expect(db.raw.prepare('SELECT COUNT(*) n FROM auth_step_up_grants WHERE consumed_at IS NOT NULL').get()).toEqual({ n: 1 });
  const replay = await request();
  expect(replay.status).toBe(401);
  expect(await replay.json()).toEqual({ checks: [false, false, false], otherPurpose: false });
});

it('two simultaneous requests cannot spend the same grant twice', async () => {
  const { db, request } = await concurrentGrantFixture();
  const responses = await Promise.all([request(), request()]);
  expect(responses.map(response => response.status).sort()).toEqual([200, 401]);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM auth_step_up_grants WHERE consumed_at IS NOT NULL').get()).toEqual({ n: 1 });
});

it.each(['read-only', 'impersonation'] as const)('%s stops before consuming a grant or releasing output', async mode => {
  const { db } = await concurrentGrantFixture();
  const app = new Hono<Env>(); let reached = 0;
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'actor', name: 'Fixture', role: 'owner', readOnly: mode === 'read-only' });
    if (mode === 'impersonation') c.set('impersonation', { id: 'proxy', tenantId: 'other-tenant', mode: 'write', piiRevealed: true, startedAt: new Date().toISOString() });
    await next();
  });
  app.use('*', sensitiveOperationMiddleware);
  app.get('/api/friends/export', c => { reached++; return c.text('private'); });
  const response = await app.request('/api/friends/export', { headers: { Authorization: 'Bearer lh_session:session', 'X-Step-Up-Token': 'grant' } }, { DB: db.db } as Env['Bindings']);
  expect(response.status).toBe(403); expect(reached).toBe(0);
  expect(db.raw.prepare('SELECT COUNT(*) n FROM auth_step_up_grants WHERE consumed_at IS NOT NULL').get()).toEqual({ n: 0 });
});

it('予約の日時が入っていても、送る人数を数えるだけなら本人確認を求めない。予約の保存には求める',async()=>{
  const db=createTestD1();
  try{
    const a=new Hono<Env>();
    a.use('*',async(c,next)=>{c.set('staff',{id:'s1',name:'見本',role:'owner',tenantId:'t1'} as Env['Variables']['staff']);return next();});
    a.use('*',sensitiveOperationMiddleware);
    a.post('*',c=>c.json({success:true}));
    const post=async(path:string)=>(await a.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scheduledAt:'2030-01-01T00:00:00Z'})},{DB:db.db} as Env['Bindings'])).status;
    expect(await post('/api/broadcasts/preflight')).toBe(200);
    for(const path of ['/api/broadcasts','/api/broadcasts/item','/api/hq/broadcasts','/api/hq/broadcasts/preflight','/api/broadcasts/preflight/send'])expect(await post(path),path).toBe(401);
  }finally{db.raw.close();}
});

describe('よく使う操作は、いつもの端末では聞かず、いつもと違うログインの時に1回だけ聞く', () => {
  const later = () => new Date(Date.now() + 60000).toISOString();
  const longAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  async function status(path: string, session: { staff?: string; unfamiliar?: boolean; confirmedAt?: string } | null, staff: { permissionKeys?: string[] } = {}, method = 'POST') {
    const db = createTestD1(); opened.push(db);
    db.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES ('actor','Fixture','owner','unused-a'),('other','Fixture','owner','unused-b')");
    if (session) db.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at,unfamiliar_at,step_up_at) VALUES (?,?,?,?,?)')
      .run(await sha256Hex('session'), session.staff ?? 'actor', later(), session.unfamiliar ? longAgo : null, session.confirmedAt ?? null);
    const a = new Hono<Env>();
    a.use('*', async (c, next) => { c.set('staff', { id: 'actor', name: 'Fixture', role: 'staff', readOnly: false, ...staff } as never); await next(); });
    a.use('*', sensitiveOperationMiddleware);
    a.on(method, path, (c) => c.text('ok'));
    return (await a.request(path, { method, headers: { Authorization: 'Bearer lh_session:session' } }, { DB: db.db } as Env['Bindings'])).status;
  }
  it.each(['/api/broadcasts/b/send', '/api/broadcasts/b/send-segment', '/api/broadcasts/b/retry-failed', '/api/hq/broadcasts/b/send', '/api/hq/broadcasts/b/targets/s/retry', '/api/friends/exports', '/api/mileage/exports'])('%s', async (path) => {
    expect(await status(path, {})).toBe(200);
    expect(await status(path, { unfamiliar: true })).toBe(401);
    expect(await status(path, { unfamiliar: true, confirmedAt: longAgo })).toBe(200);
  });
  it('本人のセッションが無い・ほかの人のセッション・店の共用端末は、これまでどおり聞く', async () => {
    expect(await status('/api/broadcasts/b/send', null)).toBe(401);
    expect(await status('/api/broadcasts/b/send', { staff: 'other' })).toBe(401);
    expect(await status('/api/broadcasts/b/send', {}, { permissionKeys: ['store.device'] })).toBe(401);
  });
  it.each([['POST', '/api/ops/members'], ['POST', '/api/webhooks/incoming/w/rotate-secret'], ['PATCH', '/api/staff/member'], ['GET', '/api/line-accounts/a/credentials']])('スタッフ・鍵の操作（%s %s）は、いつもの端末でも聞く', async (method, path) => {
    expect(await status(path, {}, {}, method)).toBe(401);
    expect(await status(path, { confirmedAt: longAgo }, {}, method)).toBe(401);
  });
  it('代理ログイン中は、予約した配信を変える時もこれまでどおり聞く', async () => {
    const db = createTestD1(); opened.push(db);
    db.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES ('actor','Fixture','owner','unused-a')");
    db.raw.prepare('INSERT INTO admin_sessions(token_hash,staff_id,expires_at) VALUES (?,?,?)').run(await sha256Hex('session'), 'actor', later());
    const ask = async (proxy: boolean) => {
      const a = new Hono<Env>();
      a.use('*', async (c, next) => { c.set('staff', { id: 'actor', name: 'Fixture', role: 'owner', readOnly: false } as never); if (proxy) c.set('impersonation', { mode: 'write' } as never); await next(); });
      a.put('/api/broadcasts/b', async (c) => c.json({ ok: await sensitiveStepUpSatisfied(c, 'broadcast.send') }));
      return (await (await a.request('/api/broadcasts/b', { method: 'PUT', headers: { Authorization: 'Bearer lh_session:session' } }, { DB: db.db } as Env['Bindings'])).json() as { ok: boolean }).ok;
    };
    expect(await ask(false)).toBe(true);
    expect(await ask(true)).toBe(false);
  });
  it('付いてきた確認票は、聞かずに通した時も使い切る', async () => {
    const { db } = await concurrentGrantFixture();
    db.raw.exec("UPDATE auth_step_up_grants SET purpose='broadcast.send'; UPDATE admin_sessions SET step_up_at=datetime('now')");
    const a = new Hono<Env>();
    a.use('*', async (c, next) => { c.set('staff', { id: 'actor', name: 'Fixture', role: 'owner', readOnly: false } as never); await next(); });
    a.use('*', sensitiveOperationMiddleware);
    a.post('/api/broadcasts/b/send', (c) => c.text('ok'));
    expect((await a.request('/api/broadcasts/b/send', { method: 'POST', headers: { Authorization: 'Bearer lh_session:session', 'X-Step-Up-Token': 'grant' } }, { DB: db.db } as Env['Bindings'])).status).toBe(200);
    expect(db.raw.prepare('SELECT COUNT(*) n FROM auth_step_up_grants WHERE consumed_at IS NOT NULL').get()).toEqual({ n: 1 });
  });
  it('知らない端末でログインし直しても、本人確認をするまでは聞く', async () => {
    const db = createTestD1(); opened.push(db);
    db.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES ('actor','Fixture','owner','unused-a')");
    const env = { DB: db.db, DEPLOY_ENV: 'test' } as Env['Bindings'];
    const a = new Hono<Env>();
    a.post('/login', async (c) => c.json(await issueSession(c, 'actor', 'Strict')));
    a.use('/api/*', async (c, next) => { c.set('staff', { id: 'actor', name: 'Fixture', role: 'owner', readOnly: false } as never); await next(); });
    a.use('/api/*', sensitiveOperationMiddleware);
    a.post('/api/broadcasts/b/send', (c) => c.text('ok'));
    const login = async (ip: string, agent: string, cookie = '') => {
      const res = await a.request('/login', { method: 'POST', headers: { 'CF-Connecting-IP': ip, 'User-Agent': agent, Cookie: cookie } }, env);
      return { ip, token: (await res.json() as { sessionToken: string }).sessionToken, cookie: /lh_login_device=[^;]+/.exec(res.headers.get('Set-Cookie') ?? '')![0] };
    };
    const send = async ({ ip, token }: { ip: string; token: string }) => (await a.request('/api/broadcasts/b/send', { method: 'POST', headers: { Authorization: `Bearer lh_session:${token}`, 'CF-Connecting-IP': ip } }, env)).status;
    const shop = await login('203.0.113.10', 'Shop Mac');
    expect(await send(shop)).toBe(200);
    const first = await login('198.51.100.20', 'Other PC');
    expect(await send(first)).toBe(401);
    const again = await login('198.51.100.20', 'Other PC', first.cookie);
    expect(await send(again)).toBe(401);
    // 端末の名乗りを店の物に変えても、場所が確かめられていなければ聞く。
    expect(await send((await login('198.51.100.20', 'Shop Mac', first.cookie)))).toBe(401);
    expect(await send(shop)).toBe(200);
    db.raw.prepare('UPDATE admin_sessions SET step_up_at=? WHERE token_hash=?').run(new Date().toISOString(), await sha256Hex(again.token));
    expect(await send(again)).toBe(200);
    expect(await send((await login('198.51.100.20', 'Other PC', first.cookie)))).toBe(200);
  });
  it('送る時の場所がログインした時と違えば、10分以内でも1回聞き、確かめた場所では次から聞かない', async () => {
    const db = createTestD1(); opened.push(db);
    db.raw.exec("INSERT INTO staff_members(id,name,role,api_key) VALUES ('actor','Fixture','owner','unused-a')");
    const token = await sha256Hex('session');
    db.raw.prepare("INSERT INTO admin_sessions(token_hash,staff_id,expires_at,ip_prefix,step_up_at) VALUES (?,'actor',?,'203.0.*.*',?)").run(token, later(), new Date().toISOString());
    const a = new Hono<Env>();
    a.use('*', async (c, next) => { c.set('staff', { id: 'actor', name: 'Fixture', role: 'owner', readOnly: false } as never); await next(); });
    a.use('*', sensitiveOperationMiddleware);
    a.post('/api/broadcasts/b/send', (c) => c.text('ok'));
    const send = async (ip: string) => (await a.request('/api/broadcasts/b/send', { method: 'POST', headers: { Authorization: 'Bearer lh_session:session', 'CF-Connecting-IP': ip } }, { DB: db.db } as Env['Bindings'])).status;
    expect(await send('203.0.113.10')).toBe(200);
    expect(await send('198.51.100.20')).toBe(401);
    await rememberStepUpPlace(db.db, 'actor', '198.51.', new Date().toISOString());
    expect(await send('198.51.7.9')).toBe(200);
    expect(await send('203.0.113.10')).toBe(200);
    expect(await send('2400:4051:1:2::3')).toBe(401);
    await rememberStepUpPlace(db.db, 'actor', '2400:4051:', new Date(Date.now() - 91 * 86400000).toISOString());
    expect(await send('2400:4051:1:2::3')).toBe(401);
    await rememberStepUpPlace(db.db, 'actor', '2400:4051:', new Date().toISOString());
    expect(await send('2400:4051:9:2::3')).toBe(200);
    // ほかの端末のログインをまとめて切った時は、覚えた場所も消す。
    await deleteOtherAdminSessions(db.db, 'actor', token);
    expect(await send('198.51.100.20')).toBe(401);
  });
  it('APIキーで入ったセッションでは、1回目から聞く', async () => {
    const db = createTestD1(); opened.push(db);
    db.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,is_active) VALUES ('actor','Fixture','owner','fixture-login-key',?,1)").run(DEFAULT_TENANT_ID);
    const res = await app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.48' }, body: JSON.stringify({ apiKey: 'fixture-login-key' }) }, { DB: db.db, API_KEY: 'fixture-master', DEPLOY_ENV: 'test' } as Env['Bindings']);
    expect(res.status).toBe(200);
    expect(db.raw.prepare("SELECT COUNT(*) n FROM admin_sessions WHERE staff_id='actor' AND unfamiliar_at IS NOT NULL").get()).toEqual({ n: 1 });
  });
});
