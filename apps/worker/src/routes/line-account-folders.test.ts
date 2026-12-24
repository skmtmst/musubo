import { Hono } from 'hono';
import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { lineAccountFolders } from './line-account-folders.js';
import { lineAccountTags } from './line-account-tags.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import type { Env } from '../worker-env.js';

let sql:ReturnType<typeof createTestD1>,staff:any;
async function call(path:string,method='GET',body?:unknown) {
  const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',staff);await next()});app.route('/',lineAccountFolders);app.route('/',lineAccountTags);
  const res=await app.request(path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)},{DB:sql.db} as Env['Bindings']);
  return {status:res.status,body:await res.json() as any};
}
async function folder(name='渋谷',displayOrder=0) {
  const res=await call('/api/line-account-folders','POST',{name,color:'#2f6fde',displayOrder});expect(res.status).toBe(201);return res.body.data;
}
beforeEach(()=>{
  sql=createTestD1({foreignKeys:true});staff={id:'owner',name:'Owner',role:'owner',readOnly:false,tenantId:DEFAULT_TENANT_ID};
  sql.raw.exec(`INSERT INTO tenants(id,name) VALUES('other','別統括');
    INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES
    ('a','本店','a','test','test','${DEFAULT_TENANT_ID}'),('b','支店','b','test','test','${DEFAULT_TENANT_ID}'),('x','他店','x','test','test','other');`);
});
afterEach(()=>sql.raw.close());
describe('統括のアカウントフォルダ',()=>{
  it('店と同じFolder型でCRUD・色・並び順・件数・未分類を返す',async()=>{
    const f=await folder();await call('/api/line-accounts/a/folder','PUT',{folderId:f.id});
    expect((await call('/api/line-account-folders')).body.data).toMatchObject({total:2,unclassifiedCount:1,folders:[{id:f.id,kind:'line_account',parentId:null,itemCount:1,color:'#2f6fde'}]});
    expect((await call(`/api/line-account-folders/${f.id}`,'PATCH',{name:'イベント',color:'#e07b24',displayOrder:4})).body.data).toMatchObject({name:'イベント',color:'#e07b24',displayOrder:4});
    expect((await folder('テスト',2)).name).toBe('テスト');
    expect((await call('/api/line-account-folders')).body.data.folders.map((f:any)=>f.name)).toEqual(['テスト','イベント']);
    expect((await call('/api/line-account-folders','POST',{name:'テスト'})).status).toBe(409);
    expect((await call(`/api/line-account-folders/${f.id}`,'DELETE')).status).toBe(200);
    expect(sql.raw.prepare("SELECT folder_id FROM line_accounts WHERE id='a'").get()).toEqual({folder_id:null});
    expect(sql.raw.prepare("SELECT COUNT(*) AS n FROM line_accounts").get()).toEqual({n:3});
    expect((await call('/api/line-account-folders')).body.data.unclassifiedCount).toBe(2);
  });
  it('移動は1フォルダだけ、未分類へ戻せ、旧タグAPIにも同じ所属を返す',async()=>{
    const a=await folder(),b=await folder('イベント');
    await call('/api/line-accounts/a/folder','PUT',{folderId:a.id});
    expect((await call('/api/line-accounts/a/folder','PUT',{folderId:b.id})).body.data.folder.id).toBe(b.id);
    expect(sql.raw.prepare("SELECT tag_id FROM line_account_tag_links WHERE line_account_id='a'").all()).toEqual([{tag_id:b.id}]);
    expect((await call('/api/line-accounts/a/folder','PUT',{folderId:null})).body.data.folder).toBeNull();
  });
  it('旧タグAPIからの複数タグ登録は決まった先頭だけをフォルダにする',async()=>{
    const a=await folder('A',3),b=await folder('B',1);
    expect((await call('/api/line-accounts/a/tags','PUT',{tagIds:[a.id,b.id]})).body.data.tags).toHaveLength(2);
    expect(sql.raw.prepare("SELECT folder_id FROM line_accounts WHERE id='a'").get()).toEqual({folder_id:b.id});
  });
  it('608の移行SQLは0・1・複数タグを変換し、旧タグのリンクを残す',async()=>{
    const a=await folder('A',1),b=await folder('B',0);
    for(const [account,tag] of [['a',a.id],['a',b.id],['b',a.id]]) sql.raw.prepare('INSERT INTO line_account_tag_links(line_account_id,tag_id,tenant_id) VALUES(?,?,?)').run(account,tag,DEFAULT_TENANT_ID);
    const migration=readFileSync(new URL('../../../../packages/db/migrations/608_line_account_folders.sql',import.meta.url),'utf8');
    sql.raw.exec(migration.slice(migration.indexOf('UPDATE line_accounts'),migration.indexOf('CREATE TRIGGER')));
    expect(sql.raw.prepare('SELECT id,folder_id FROM line_accounts ORDER BY id').all()).toEqual([{id:'a',folder_id:b.id},{id:'b',folder_id:a.id},{id:'x',folder_id:null}]);
    expect(sql.raw.prepare('SELECT COUNT(*) AS n FROM line_account_tag_links').get()).toEqual({n:3});
  });
  it('閲覧のみは件数を読めるが変更できず、スタッフも変更できない',async()=>{
    const f=await folder();staff.readOnly=true;
    expect((await call('/api/line-account-folders')).status).toBe(200);
    for(const role of ['owner','admin','staff']) {
      staff.role=role;
      for(const [path,method,body] of [['/api/line-account-folders','POST',{name:'追加'}],[`/api/line-account-folders/${f.id}`,'PATCH',{color:null}],[`/api/line-account-folders/${f.id}`,'DELETE',undefined],['/api/line-accounts/a/folder','PUT',{folderId:f.id}]] as const) expect((await call(path,method,body)).status).toBe(403);
    }
  });
  it('統括違い・不正ID・複数指定・アーカイブ済みは変更しない',async()=>{
    const f=await folder();
    expect((await call('/api/line-accounts/x/folder','PUT',{folderId:f.id})).status).toBe(404);
    for(const body of [{folderId:'missing'},{folderId:[f.id]},{folderId:4},{}]) expect((await call('/api/line-accounts/a/folder','PUT',body)).status).toBe(400);
    expect(()=>sql.raw.prepare("UPDATE line_accounts SET folder_id=? WHERE id='x'").run(f.id)).toThrow('ACCOUNT_FOLDER_SCOPE_INVALID');
    sql.raw.exec("UPDATE line_accounts SET archived_at='2026-10-08' WHERE id='a'");
    expect((await call('/api/line-accounts/a/folder','PUT',{folderId:f.id})).status).toBe(409);
    expect((await call('/api/line-account-folders')).body.data.total).toBe(1);
  });
});
describe('統括のアカウントフォルダの並び替え',()=>{
  it('隣との入れ替えは1回の要求で2件を保存し、片方ずつのPATCHを要らなくする',async()=>{
    const a=await folder('A',0),b=await folder('B',1);
    expect((await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:b.id})).status).toBe(200);
    expect((await call('/api/line-account-folders')).body.data.folders.map((f:any)=>f.name)).toEqual(['B','A']);
  });
  it('2件目の保存が失敗したら1件目も戻し、先にほかの人が並べ替えていたら409で何も変えない',async()=>{
    const a=await folder('A',0),b=await folder('B',1);
    sql.raw.exec(`CREATE TRIGGER rv_fail BEFORE UPDATE ON line_account_tags WHEN OLD.id='${b.id}' BEGIN SELECT RAISE(ABORT,'forced'); END;`);
    expect((await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:b.id})).status).toBe(500);
    sql.raw.exec('DROP TRIGGER rv_fail');
    expect(sql.raw.prepare('SELECT name,display_order FROM line_account_tags ORDER BY name').all()).toEqual([{name:'A',display_order:0},{name:'B',display_order:1}]);
    // 読んだあと・保存の前に、ほかの人が先に並べ替えた
    const batch=sql.db.batch.bind(sql.db);
    (sql.db as any).batch=async(statements:any)=>{sql.raw.prepare('UPDATE line_account_tags SET display_order=5 WHERE id=?').run(a.id);return batch(statements)};
    const res=await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:b.id});
    (sql.db as any).batch=batch;
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('VERSION_CONFLICT');
    expect(sql.raw.prepare('SELECT name,display_order FROM line_account_tags ORDER BY name').all()).toEqual([{name:'A',display_order:5},{name:'B',display_order:1}]);
  });
  it('別の統括・消えたフォルダ・自分自身は入れ替えず、閲覧のみとスタッフは変更できない',async()=>{
    const a=await folder('A',0);
    sql.raw.prepare("INSERT INTO line_account_tags(id,tenant_id,name,display_order,created_at,updated_at) VALUES('other-folder','other','他統括',1,'2026-01-01','2026-01-01')").run();
    expect((await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:'other-folder'})).status).toBe(404);
    expect((await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:'missing'})).status).toBe(404);
    expect((await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:a.id})).status).toBe(400);
    staff.readOnly=true;
    expect((await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:'other-folder'})).status).toBe(403);
    staff={...staff,readOnly:false,role:'staff'};
    expect((await call(`/api/line-account-folders/${a.id}/swap-order`,'POST',{withId:'other-folder'})).status).toBe(403);
    expect(sql.raw.prepare("SELECT display_order FROM line_account_tags WHERE id='other-folder'").get()).toEqual({display_order:1});
  });
});
