import {it,expect,vi} from 'vitest';
import {createHmac} from 'node:crypto';
import {Hono} from 'hono';
import {createTestD1,insertFriend} from '../test-utils/d1-sqlite.js';
import type {Env} from '../worker-env.js';
const sourceMode=vi.hoisted(()=>({value:'musubo'}));
vi.mock('../services/mileage-ec-source.js',()=>({resolveMileageSource:async()=>sourceMode.value}));
const apply=vi.hoisted(()=>vi.fn(async()=>({event:{id:'event'}})));
vi.mock('@line-crm/db',async original=>{
 const actual=await original<typeof import('@line-crm/db')>();
 return {...actual,applyMileageRulesForEvent:apply,
  getFriendById:async(db:D1Database,id:string)=>id.startsWith('deleted-customer:')?{...await actual.getFriendById(db,'own'),id}:actual.getFriendById(db,id)};
});
import {instagramEngagement} from './instagram-engagement.js';
it('tenant boundary: external engagement requires signature, role and visible friend',async()=>{
 const f=createTestD1();try{
 f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other','Other');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','a','A','fixture','fixture',NULL),('b','b','B','fixture','fixture','other');`);
 insertFriend(f.raw,'deleted-customer:a',{line_account_id:'a'});
 insertFriend(f.raw,'own',{line_account_id:'a'});insertFriend(f.raw,'other',{line_account_id:'b'});
 const call=(friendId:string,signature=true,role:'owner'|'staff'='owner',age=0)=>{
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role,readOnly:false});await next()});app.route('/',instagramEngagement);
 const body=JSON.stringify({friendId,eventType:'instagram_comment_created',sourceEventId:'fixture'});
 const timestamp=String(Math.floor(Date.now()/1000)-age);
 return app.request('/api/integrations/ig-harness/engagement',{method:'POST',headers:{'Content-Type':'application/json',...(signature?{'X-IG-Harness-Timestamp':timestamp,'X-IG-Harness-Signature':'sha256='+createHmac('sha256','fixture').update(timestamp+'.'+body).digest('hex')}:{})},body},{DB:f.db,IG_HARNESS_LINK_SECRET:'fixture'} as Env['Bindings']);};
 expect((await call('own',false)).status).toBe(401);
 expect((await call('own',true,'owner',600)).status).toBe(401);
 expect((await call('own',true,'staff')).status).toBe(403);
 expect((await call('other')).status).toBe(404);
 expect((await call('deleted-customer:a')).status).toBe(404);
 expect(apply).not.toHaveBeenCalled();
 expect((await call('own')).status).toBe(202);expect(apply).toHaveBeenCalledOnce();
 sourceMode.value='ec';
 expect((await call('own')).status).toBe(409);expect(apply).toHaveBeenCalledOnce();
 }finally{f.raw.close()}
});
