import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { hqBroadcasts } from './hq-broadcasts.js';
import type { Env } from '../worker-env.js';
vi.mock('../lib/step-up.js', async () => ({ ...await vi.importActual('../lib/step-up.js'), sensitiveStepUpSatisfied: vi.fn(async () => true) }));
let f: SqliteD1, app: Hono<Env>;
const tenant = '00000000-0000-4000-8000-000000000001';
beforeEach(() => {
 f = createTestD1();
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','Fixture','channel','unused','token',?)").run(tenant);
 f.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('owner','Fixture','owner','unused',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-friend','shop')");
 app = new Hono<Env>();
 app.use('/api/*', async (c, next) => { c.set('staff', { id: 'owner', name: 'Fixture', role: 'owner', tenantId: tenant, readOnly: false }); await next(); });
 app.route('/', hqBroadcasts);
 vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('consumption') ? { totalUsage: 0 } : { type: 'limited', value: 100 }), { status: 200 })));
});
afterEach(() => { f.raw.close(); vi.unstubAllGlobals(); });
const call = (path: string, method = 'GET', body?: unknown, confirm = false) => app.request(path, {
 method, headers: { 'Content-Type': 'application/json', ...(confirm ? { 'X-Confirm-Irreversible': 'broadcast-send' } : {}) },
 ...(body ? { body: JSON.stringify(body) } : {}),
}, { DB: f.db } as Env['Bindings']);

async function previewTwoAccounts() {
 f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop2','見本支店','channel2','unused','token2',?)").run(tenant);
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend2','U-friend2','shop2')");
 const created=await call('/api/hq/broadcasts','POST',{requestId:'multi-confirm',title:'見本のお知らせ',messageType:'text',messageContent:'見本本文',accountIds:['shop','shop2'],accountTagIds:[],excludedAccountIds:[],audience:{kind:'all'},scheduledAt:null});
 expect(created.status).toBe(201);
 const {data:run}=await created.json() as {data:{id:string;version:number}};
 const response=await call(`/api/hq/broadcasts/${run.id}/send-preview`);
 expect(response.status).toBe(200);
 const {data:preview}=await response.json() as {data:{perAccount:Array<{accountId:string;recipients:number;recipientToken:string}>}};
 expect(preview.perAccount).toHaveLength(2);
 const confirmedAudiences=preview.perAccount.map(p=>({accountId:p.accountId,recipientCount:p.recipients,recipientToken:p.recipientToken}));
 return {run,confirmedAudiences};
}

it.each(['count','membership'] as const)('2店舗の確認後に片方の%sが変わると全店舗の送信を拒否する',async change=>{
 const {run,confirmedAudiences}=await previewTwoAccounts();
 if(change==='membership')f.raw.exec("UPDATE friends SET is_following=0 WHERE id='friend2'");
 f.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id) VALUES('late2','U-late2','shop2')");
 vi.mocked(fetch).mockClear();
 const response=await call(`/api/hq/broadcasts/${run.id}/send`,'POST',{expectedVersion:run.version,confirmedAudiences},true);
 expect(response.status).toBe(409);
 expect(await response.json()).toMatchObject({success:false,data:{count:change==='count'?3:2}});
 expect(f.raw.prepare('SELECT COUNT(*) n FROM broadcasts').get()).toEqual({n:0});
 expect(f.raw.prepare('SELECT status,version FROM hq_broadcast_runs WHERE id=?').get(run.id)).toEqual({status:'prepared',version:run.version});
 expect(vi.mocked(fetch).mock.calls.filter(([url])=>/\/message\/(push|multicast|broadcast)$/.test(String(url)))).toHaveLength(0);
});

it('2店舗とも確認した人数と対象が変わらなければ両店舗分を受け付ける',async()=>{
 const {run,confirmedAudiences}=await previewTwoAccounts();
 vi.mocked(fetch).mockClear();
 const response=await call(`/api/hq/broadcasts/${run.id}/send`,'POST',{expectedVersion:run.version,confirmedAudiences},true);
 expect(response.status).toBe(200);
 expect(f.raw.prepare('SELECT line_account_id FROM broadcasts ORDER BY line_account_id').all()).toEqual([{line_account_id:'shop'},{line_account_id:'shop2'}]);
 expect(vi.mocked(fetch).mock.calls.filter(([url])=>/\/message\/(push|multicast|broadcast)$/.test(String(url)))).toHaveLength(0);
});
