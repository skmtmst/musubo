vi.mock('../middleware/auth.js',async(importOriginal)=>({...await importOriginal<typeof import('../middleware/auth.js')>(),authMiddleware:async(c:any,next:any)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false,tenantId:DEFAULT_TENANT_ID});await next();}}));
import {Hono} from 'hono';
import {DEFAULT_TENANT_ID} from '@line-crm/shared';
import {tags} from './tags.js';
import type {Env} from '../worker-env.js';
import {readFileSync,readdirSync,mkdtempSync,writeFileSync} from 'node:fs';
import Database from 'better-sqlite3';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {friendAttributes} from './friend-attributes.js';
import {Miniflare} from 'miniflare';
import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {getFolderById,swapFolderOrder,FOLDER_KINDS,swapHqFolderOrder} from '@line-crm/db';
let mf:Miniflare,db:D1Database;
beforeAll(async()=>{
 const report=process.env.FOLDER_REORDER_REPORT_DIR ?? tmpdir();
 const persist=mkdtempSync(join(report,'historical-d1-'));
 const options={modules:true as const,script:'export default {fetch(){return new Response("local")}}',d1Databases:['DB'],d1Persist:persist};
 mf=new Miniflare(options);await (await mf.getD1Database('DB')).prepare('SELECT 1').first();await mf.dispose();
 const paths=readdirSync(persist,{recursive:true}).filter(x=>String(x).endsWith('.sqlite'));expect(paths).toHaveLength(1);
 const raw=new Database(join(persist,String(paths[0])));
 raw.exec(readFileSync(new URL('../../../../packages/db/schema.sql',import.meta.url),'utf8'));
 const dir=new URL('../../../../packages/db/migrations/',import.meta.url);
 const files=readdirSync(dir).filter(x=>x.endsWith('.sql')).sort((a,b)=>Number(a.split('_')[0])-Number(b.split('_')[0])||a.localeCompare(b));
 const benign:string[]=[];
 for(const file of files){
  for(const sql of readFileSync(new URL(file,dir),'utf8').split(/;\s*(?:\r?\n|$)/).map(x=>x.trim()).filter(Boolean))try{raw.exec(sql)}catch(error){if(!/duplicate column name|already exists/i.test(String(error)))throw error;benign.push(file);}
  if(file==='088_tag_groups.sql')for(let i=0;i<13;i++)raw.prepare("INSERT INTO tag_groups(id,name,sort_order,created_at,updated_at) VALUES(?,?,?,'2026-01-01','2026-01-01')").run(`history-tag-${i}`,i===0?'お客sま￥￥￥':`履歴分類${i}`,i<2?0:(i-1)*10);
 }

 expect(raw.pragma('integrity_check')).toEqual([{integrity_check:'ok'}]);
 expect(raw.pragma('foreign_key_check')).toEqual([]);
 const objects=raw.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND (tbl_name IN ('folders','tag_groups','friend_add_rule_folders','mileage_reward_folders') OR sql LIKE '%folders%') ORDER BY type,name").all();
 writeFileSync(join(report,'historical-replay.json'),JSON.stringify({files,benignExistingSchema:benign,objects,integrity:raw.pragma('integrity_check'),foreignKeys:raw.pragma('foreign_key_check'),seedTagFolderCount:raw.prepare("SELECT count(*) n FROM folders WHERE kind='tag' AND account_id IS NULL").get()},null,2));raw.close();
 mf=new Miniflare(options);db=await mf.getD1Database('DB') as unknown as D1Database;
 await db.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','local','a','test','test')").run();
},120000);
afterAll(async()=>{await mf?.dispose()});
it('13個・記号入りのタグフォルダを実D1で交換し読み直せる',async()=>{
 for(let i=0;i<13;i++)await db.prepare('INSERT INTO folders(id,kind,name,account_id,display_order) VALUES(?,?,?,?,?)').bind(`native-${i}`,'tag',i===0?'お客sま￥￥￥':`分類${i}`,'a',i).run();
 const a=await getFolderById(db,'native-0'),b=await getFolderById(db,'native-1');
 await swapFolderOrder(db,a!,b!);
 expect((await db.prepare("SELECT id FROM folders WHERE kind='tag' AND account_id='a' ORDER BY display_order,name").all<{id:string}>()).results.map(x=>x.id)).toEqual(['native-1','native-0',...Array.from({length:11},(_,i)=>`native-${i+2}`)]);
},30000);

it('タグ画面の2 PATCHを実D1へ送り保存できる',async()=>{
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false,tenantId:DEFAULT_TENANT_ID});await next();});app.route('/',tags);
 const responses=await Promise.all(['native-0','native-1'].map((id,i)=>app.request(`/api/tag-groups/${id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({sortOrder:i,accountId:'a'})},{DB:db} as Env['Bindings'])));
 for(const r of responses)expect({status:r.status,body:await r.text()}).toMatchObject({status:200});
},30000);

it('所属なしの既存タグフォルダも同じPATCHで保存できる',async()=>{
 await db.batch(['legacy-0','legacy-1'].map((id,i)=>db.prepare('INSERT INTO folders(id,kind,name,account_id,display_order) VALUES(?,?,?,NULL,?)').bind(id,'tag',`未所属${i}`,i)));
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false,tenantId:DEFAULT_TENANT_ID});await next();});app.route('/',tags);
 for(const [i,id] of ['legacy-0','legacy-1'].entries()){
  const r=await app.request(`/api/tag-groups/${id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({sortOrder:1-i,accountId:null})},{DB:db} as Env['Bindings']);
  expect({status:r.status,body:await r.text()}).toMatchObject({status:200});
 }
},30000);

it('全middlewareを通した既存分類のPATCHも保存できる',async()=>{
 const {app}=await import('../index.js');
 await db.prepare("INSERT INTO folders(id,kind,name,display_order) VALUES('full-legacy','tag','お悩み',10)").run();
 const r=await app.request('/api/tag-groups/full-legacy',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({sortOrder:3,accountId:null})},{DB:db,DEPLOY_ENV:'test'} as Env['Bindings'],{waitUntil:(p:Promise<unknown>)=>{p.catch(()=>{});},passThroughOnException(){},props:{}});
 expect({status:r.status,body:await r.text()}).toMatchObject({status:200});
},30000);

it('履歴で作られた所属なしタグ分類の順序も保存できる',async()=>{
 const rows=(await db.prepare("SELECT id FROM folders WHERE kind='tag' AND account_id IS NULL AND id NOT LIKE 'legacy-%' AND id<>'full-legacy' ORDER BY display_order,name LIMIT 2").all<{id:string}>()).results;expect(rows).toHaveLength(2);
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false,tenantId:DEFAULT_TENANT_ID});await next();});app.route('/',tags);
 for(const [i,row] of rows.entries()){
 const r=await app.request(`/api/tag-groups/${encodeURIComponent(row.id)}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({sortOrder:1-i,accountId:null})},{DB:db} as Env['Bindings']);expect({status:r.status,body:await r.text()}).toMatchObject({status:200});
 }
},30000);

function folderApp(){
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false,tenantId:DEFAULT_TENANT_ID});await next();});
 app.route('/',friendAttributes);return app;
}
it.each(FOLDER_KINDS)('%s: 同順序番号も単一POSTで交換し、再読込・逆順を保存できる',async(kind)=>{
 const ids=[`all-${kind}-0`,`all-${kind}-1`];
 for(const [i,id] of ids.entries())await db.prepare('INSERT INTO folders(id,kind,name,account_id,display_order) VALUES(?,?,?,?,0)').bind(id,kind,`全種${kind}${i}`,'a').run();
 const app=folderApp();
 const read=async()=> (await db.prepare('SELECT id,revision FROM folders WHERE id IN (?,?) ORDER BY display_order,name').bind(...ids).all<{id:string;revision:number}>()).results;
 expect((await read()).map(r=>r.id)).toEqual(ids);
 for(let round=0;round<2;round++){
  const res=await app.request(`/api/folders/${ids[0]}/swap-order`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({withId:ids[1],accountId:'a',expectedRevision:round+1,withExpectedRevision:round+1})},{DB:db} as Env['Bindings']);
  expect({status:res.status,body:await res.text()}).toMatchObject({status:200});
  const rows=await read();expect(rows.map(r=>r.id)).toEqual(round===0?[ids[1],ids[0]]:ids);expect(rows.map(r=>r.revision)).toEqual([round+2,round+2]);
 }
},30000);
it.each([
 ['hq_template_folders',undefined],['hq_broadcast_folders',undefined],['hq_banner_folders','project'],['hq_banner_folders','image'],
] as const)('%s/%s: 統括の分類も同順序番号から交換・再読込できる',async(table,kind)=>{
 const ids=[`hq-${table}-${kind}-0`,`hq-${table}-${kind}-1`];
 for(const [i,id] of ids.entries())await db.prepare(`INSERT INTO ${table}(id,tenant_id,name,display_order${kind?',kind':''}) VALUES(?,?,?,0${kind?',?':''})`).bind(id,DEFAULT_TENANT_ID,`分類${i}`,...(kind?[kind]:[])).run();
 await swapHqFolderOrder(db,table,DEFAULT_TENANT_ID,ids[0],{withId:ids[1],expectedRevision:1,withExpectedRevision:1},kind);
 const read=async()=> (await db.prepare(`SELECT id,revision FROM ${table} WHERE id IN (?,?) ORDER BY display_order,name`).bind(...ids).all<{id:string;revision:number}>()).results;
 expect((await read()).map(r=>r.id)).toEqual([ids[1],ids[0]]);
 expect((await read()).map(r=>r.revision)).toEqual([2,2]);
 await expect(swapHqFolderOrder(db,table,DEFAULT_TENANT_ID,ids[0],{withId:ids[1],expectedRevision:1,withExpectedRevision:1},kind)).rejects.toMatchObject({code:'VERSION_CONFLICT'});
 expect((await read()).map(r=>r.id)).toEqual([ids[1],ids[0]]);
},30000);
it('2件目の保存が失敗したら、1件目の順序・版・時刻も実D1で元に戻る',async()=>{
 for(const [i,id] of ['rollback-a','rollback-b'].entries())await db.prepare("INSERT INTO folders(id,kind,name,account_id,display_order) VALUES(?,'tag',?,'a',?)").bind(id,id,i).run();
 const read=async()=> (await db.prepare("SELECT * FROM folders WHERE id IN ('rollback-a','rollback-b') ORDER BY id").all()).results;
 const before=await read();
 await db.exec("CREATE TRIGGER test_folder_rollback BEFORE UPDATE ON folders WHEN OLD.id='rollback-b' BEGIN SELECT RAISE(ABORT,'test_forced_failure'); END;");
 try {await expect(swapFolderOrder(db,(await getFolderById(db,'rollback-a'))!,(await getFolderById(db,'rollback-b'))!)).rejects.toThrow();expect(await read()).toEqual(before);}
 finally {await db.exec('DROP TRIGGER test_folder_rollback');}
},30000);
it('履歴の所属なし・数値文字列・重複番号も原子的に保存できる',async()=>{
 await db.prepare("INSERT INTO folders(id,kind,name,display_order) VALUES('old-type-a','tag','古い型A','10'),('old-type-b','tag','古い型B','10')").run();
 const res=await folderApp().request('/api/folders/old-type-a/swap-order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({withId:'old-type-b',accountId:null})},{DB:db} as Env['Bindings']);
 expect({status:res.status,body:await res.text()}).toMatchObject({status:200});
 expect((await db.prepare("SELECT id FROM folders WHERE id IN ('old-type-a','old-type-b') ORDER BY display_order,name").all<{id:string}>()).results.map(r=>r.id)).toEqual(['old-type-b','old-type-a']);
},30000);

it('同じ組織の別アカウントや消えた分類を混ぜても、どちらの順序も変えない',async()=>{
 await db.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('other-account','local','other','test','test')").run();
 await db.prepare("INSERT INTO folders(id,kind,name,account_id,display_order) VALUES('foreign-tag','tag','別店舗の分類','other-account',7)").run();
 const before=(await db.prepare("SELECT * FROM folders WHERE id IN ('native-0','foreign-tag') ORDER BY id").all()).results;
 for(const withId of ['foreign-tag','missing-tag']){
  const res=await folderApp().request('/api/folders/native-0/swap-order',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({withId,accountId:'a'})},{DB:db} as Env['Bindings']);
  expect(res.status).toBe(404);
 }
 expect((await db.prepare("SELECT * FROM folders WHERE id IN ('native-0','foreign-tag') ORDER BY id").all()).results).toEqual(before);
},30000);

it('タグPATCHの実SQLiteエラーを安全な分類だけに変換する',async()=>{
 const {FolderWriteFailure}=await import('../lib/folder-write-failure.js');
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('staff',{id:'env-owner',name:'Owner',role:'owner',readOnly:false,tenantId:DEFAULT_TENANT_ID});await next();});app.route('/',tags);
 const caught:unknown[]=[];app.onError((error,c)=>{caught.push(error);return c.json({failed:true},500);});
 const before=await db.prepare("SELECT * FROM folders WHERE id='native-0'").first();
 await db.exec("CREATE TRIGGER test_folder_diagnostic BEFORE UPDATE ON folders WHEN OLD.id='native-0' BEGIN SELECT RAISE(ABORT,'folder_assignment_invalid'); END;");
 try {
  const response=await app.request('/api/tag-groups/native-0',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({sortOrder:5,accountId:'a'})},{DB:db} as Env['Bindings']);
  expect(response.status).toBe(500);expect(caught).toHaveLength(1);expect(caught[0]).toBeInstanceOf(FolderWriteFailure);
  expect(caught[0]).toMatchObject({operation:'tag_group_update',reason:'raise_folder_assignment_invalid',message:'folder_write_failed'});
  expect((caught[0] as Error).cause).toBeUndefined();
  expect(await db.prepare("SELECT * FROM folders WHERE id='native-0'").first()).toEqual(before);
 }finally{await db.exec('DROP TRIGGER test_folder_diagnostic');}
},30000);
