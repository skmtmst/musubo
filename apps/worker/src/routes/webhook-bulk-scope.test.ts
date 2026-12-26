import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { jstNow, toJstString } from '@line-crm/db';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const retry = vi.hoisted(() => vi.fn(async (_db: unknown, item: {id:string}) => ({...item,status:'succeeded'})));
vi.mock('../services/webhook-interactions.js', async (original) => ({
  ...await original<typeof import('../services/webhook-interactions.js')>(),
  retryWebhookInteraction: retry,
}));
import { webhooks } from './webhooks.js';

let fixture: SqliteD1;
let app: Hono<Env>;
beforeEach(() => {
  fixture=createTestD1({foreignKeys:true});
  fixture.raw.exec("INSERT INTO tenants(id,name) VALUES('t','HQ'); INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('owner','Owner','owner','fixture','t'); INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) VALUES('a','A','a','fixture','fixture','t'); INSERT INTO outgoing_webhooks(id,line_account_id,name,url,event_types,secret,is_active) VALUES('wh','a','見本','https://example.invalid','[\"*\"]','fixture',1)");
  retry.mockClear();
  app=new Hono<Env>(); app.use('*',async(c,next)=>{c.set('staff',{id:'owner',name:'Owner',role:'owner',tenantId:'t',readOnly:false});await next()});app.route('/',webhooks);
  vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('No external service allowed')}));
});
afterEach(()=>{fixture.raw.close();vi.unstubAllGlobals()});
function seed(id:string,at=jstNow()) {
  fixture.raw.prepare(`INSERT INTO webhook_interaction_logs(id,line_account_id,direction,webhook_id,webhook_name,event_type,trigger_summary,status,request_body_json,failure_reason,idempotency_key,started_at,completed_at,created_at)
    VALUES(?,'a','outgoing','wh','見本','friend.added','見本','failed','{}','response_5xx',?,?,?,?)`).run(id,id,at,at,at);
}
const read=()=>app.request('/api/webhooks/interactions?lineAccountId=a&periodDays=30',{}, {DB:fixture.db} as Env['Bindings']);
const send=(scope:unknown)=>app.request('/api/webhooks/interactions/retry-failed?lineAccountId=a',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scope})},{DB:fixture.db} as Env['Bindings']);
test('一覧で確認した期間の失敗だけをやり直し、同じ時刻に増えた記録は送らない',async()=>{
  seed('old',toJstString(new Date(Date.now()-90*86400000)));
  const at=jstNow(); seed('visible',at);
  const response=await read();expect(response.status).toBe(200);
  const scope=(await response.json() as any).data.retryScope;
  expect(scope).toMatchObject({expectedCount:1});
  seed('new',at);
  const result=await send(scope);expect(result.status).toBe(200);
  expect(retry.mock.calls.map(call=>call[1].id)).toEqual(['visible']);
  expect(await result.json()).toMatchObject({data:{requested:1,remaining:0}});
});
test('対象数が減ったら409を返し外へ送らない',async()=>{
  seed('a');seed('b');
  const scope=(await (await read()).json() as any).data.retryScope;
  expect(scope).toMatchObject({expectedCount:2});
  fixture.raw.exec("UPDATE webhook_interaction_logs SET status='retried' WHERE id='a'");
  seed('c');
  const result=await send(scope);expect(result.status).toBe(409);
  expect(await result.json()).toMatchObject({code:'BULK_SCOPE_CHANGED',data:{currentCount:2}});
  expect(retry).not.toHaveBeenCalled();
});
test('不正なscopeは400 INVALID_BULK_SCOPEで断り外へ送らない',async()=>{
  const result=await send({since:'invalid',before:'invalid',maxRowId:0,expectedCount:0,token:'0'.repeat(64)});
  expect(result.status).toBe(400);
  expect(await result.json()).toMatchObject({code:'INVALID_BULK_SCOPE'});
  expect(retry).not.toHaveBeenCalled();
});
