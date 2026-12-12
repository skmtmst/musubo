import {it,expect} from 'vitest';
import {Hono} from 'hono';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import type {Env} from '../worker-env.js';
import {trafficPools} from './traffic-pools.js';
it.each(['PUT','DELETE'])('tenant boundary: pool member %s checks parent',async method=>{
 const f=createTestD1();try{
 f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other','Other');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','a','A','fixture','fixture',NULL),('b','b','B','fixture','fixture','other');
 INSERT INTO traffic_pools(id,slug,name,active_account_id,created_at,updated_at) VALUES('own','own','Own','a','fixture','fixture'),('other','other','Other','b','fixture','fixture');
 INSERT INTO pool_accounts(id,pool_id,line_account_id,created_at) VALUES('own-member','own','a','fixture'),('other-member','other','b','fixture');`);
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false});await next()});app.route('/',trafficPools);
 const request=(id:string)=>app.request('/api/traffic-pools/own/accounts/'+id,{method,headers:{'Content-Type':'application/json'},...(method==='PUT'?{body:JSON.stringify({isActive:false})}:{})},{DB:f.db} as Env['Bindings']);
 expect((await request('other-member')).status).toBe(404);
 expect(f.raw.prepare("SELECT is_active FROM pool_accounts WHERE id='other-member'").get()).toEqual({is_active:1});
 expect((await request('own-member')).status).toBe(200);
 }finally{f.raw.close()}
});
