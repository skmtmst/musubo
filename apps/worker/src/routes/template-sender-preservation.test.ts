import { beforeEach,afterEach,expect,test } from 'vitest';
import { Hono } from 'hono';
import { createTestD1,type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { templates } from './templates.js';
let d:SqliteD1;
function app(){const a=new Hono<Env>();a.use('*',async(c,next)=>{c.env={DB:d.db} as Env['Bindings'];c.set('staff',{id:'o',name:'管理者',role:'owner',readOnly:false,tenantId:'t'});await next()});a.route('/',templates);return a;}
function json(method:string,body:unknown){return {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}}
beforeEach(()=>{d=createTestD1();d.raw.exec(`INSERT INTO tenants(id,name) VALUES('t','店');INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('acc','ch','店','mock','mock','t');INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('o','管理者','owner','key','t');INSERT INTO line_senders(id,account_id,name,visibility,created_by,updated_at,idempotency_key,request_json) VALUES('s','acc','予約係','all','o','2026-12-21','s','{}');`)});
afterEach(()=>d.raw.close());
test('作成・更新・履歴の応答に送り手を返し、無効化済みの控えを本文保存で消さない',async()=>{
 const created=await app().request('/api/templates',json('POST',{accountId:'acc',name:'案内',category:'general',messageType:'text',messageContent:'本文',senderId:'s'}));expect(created.status).toBe(201);const {data}=await created.json() as any;expect(data).toMatchObject({senderId:'s',sender:{name:'予約係'}});
 d.raw.exec("UPDATE line_senders SET status='inactive' WHERE id='s'");
 const saved=await app().request(`/api/templates/${data.id}`,json('PUT',{messageContent:'本文だけ変更',senderId:'s',expectedVersion:0,expectedDraftRevision:1}));expect(saved.status).toBe(200);expect((await saved.json() as any).data).toMatchObject({senderId:'s',sender:{name:'予約係'}});
 expect(d.raw.prepare('SELECT draft_sender_id,draft_sender_snapshot_json FROM templates WHERE id=?').get(data.id)).toEqual({draft_sender_id:'s',draft_sender_snapshot_json:'{"name":"予約係"}'});
 const published=await app().request(`/api/templates/${data.id}/publish`,{...json('POST',{expectedVersion:0,expectedDraftRevision:2}),headers:{'Content-Type':'application/json','Idempotency-Key':'publish-template'}});expect(published.status).toBe(200);expect((await published.json() as any).data).toMatchObject({senderId:'s',sender:{name:'予約係'}});
 const versions=await app().request(`/api/templates/${data.id}/versions`);expect(versions.status).toBe(200);expect((await versions.json() as any).data[0]).toMatchObject({senderId:'s',sender:{name:'予約係'}});
});
