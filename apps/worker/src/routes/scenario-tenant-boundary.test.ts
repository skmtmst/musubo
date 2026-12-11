import {it,expect} from 'vitest';
import {Hono} from 'hono';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import type {Env} from '../worker-env.js';
import {scenarios} from './scenarios.js';
it.each(['owner','admin'] as const)('tenant boundary: scenario steps for %s',async role=>{
 const f=createTestD1();try{
 f.raw.exec(`INSERT INTO tenants(id,name) VALUES('other','Other');
 INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a','a','A','fixture','fixture',NULL),('b','b','B','fixture','fixture','other');
 INSERT INTO scenarios(id,name,line_account_id,trigger_type) VALUES('own','Own','a','manual'),('other','Other','b','manual');
 INSERT INTO scenario_steps(id,scenario_id,step_order,message_type,message_content) VALUES('own-step','own',1,'text','Own'),('other-step','other',1,'text','Other');
 INSERT INTO templates(id,name,message_type,message_content,line_account_id) VALUES('own-template','Own','text','Own','a'),('other-template','Other','text','Other','b');
 INSERT INTO tags(id,name,line_account_id) VALUES('own-tag','Own','a'),('other-tag','Other','b');`);
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role,readOnly:false});await next()});app.route('/',scenarios);
 const request=(step:string,method:string,body:unknown={})=>app.request('/api/scenarios/own/steps/'+step,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},{DB:f.db} as Env['Bindings']);
 expect((await request('other-step','PUT',{stepOrder:2})).status).toBe(404);
 expect((await request('other-step','DELETE')).status).toBe(404);
 for(const body of [{templateId:'other-template'},{onReachTagId:'other-tag'}])expect((await request('own-step','PUT',body)).status).toBe(404);
 expect((await request('own-step','PUT',{templateId:'own-template',onReachTagId:'own-tag'})).status).toBe(200);
 expect((await request('own-step','DELETE')).status).toBe(200);
 expect(f.raw.prepare("SELECT message_content FROM scenario_steps WHERE id='other-step'").get()).toEqual({message_content:'Other'});
 }finally{f.raw.close()}
});
