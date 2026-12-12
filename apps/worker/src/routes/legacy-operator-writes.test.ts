import {it,expect} from 'vitest';
import {Hono} from 'hono';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import type {Env} from '../worker-env.js';
import {chats} from './chats.js';
it.each([['POST','/api/operators'],['PUT','/api/operators/fixture'],['DELETE','/api/operators/fixture']])('retired operator write %s returns 404',async(method,path)=>{
 const f=createTestD1();try{
 f.raw.exec("INSERT INTO operators(id,name,email) VALUES('fixture','Original','original@test.invalid')");
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false});await next()});app.route('/',chats);
 const res=await app.request(path,{method,headers:{'Content-Type':'application/json'},...(method==='DELETE'?{}:{body:JSON.stringify({name:'Fixture',email:'fixture@test.invalid'})})},{DB:f.db} as Env['Bindings']);
 expect(res.status).toBe(404);
 }finally{f.raw.close()}
});
