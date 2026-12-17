import { runHqMediaMaintenance } from '../services/hq-media-maintenance.js';
import { deleteFolder } from '@line-crm/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { hqMediaLibrary } from './hq-media-library.js';
import { contents } from './contents.js';
import { images } from './images.js';
import { hqBanners } from './hq-banners.js';
import { getHqMediaQuota, reserveHqMedia, abandonHqMedia } from '../services/hq-media-storage.js';

const validPng = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR1sAAAAASUVORK5CYII='), c => c.charCodeAt(0));
const admin: AuthenticatedStaff = { id: 'hq-admin', name: 'synthetic', role: 'admin', tenantId: 'tenant-a', readOnly: false };
let t: SqliteD1;
let objects: Map<string, Uint8Array>;
let bucket: R2Bucket;
function seed() {
  t.raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant-a','A'),('tenant-b','B');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('shop-a','channel-a','A','','','tenant-a'),('shop-b','channel-b','B','','','tenant-b');
    INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,access_level,role_bundle,assigned_line_account_id) VALUES
      ('hq-admin','admin','admin','synthetic-a','tenant-a','all','full',NULL,NULL),
      ('hq-b','admin','admin','synthetic-b','tenant-b','all','full',NULL,NULL),
      ('store-admin','shop','admin','synthetic-s','tenant-a','accounts','full',NULL,'shop-a'),
      ('store-staff','shop','staff','synthetic-st','tenant-a','accounts','full',NULL,'shop-a'),
      ('operator','operator','staff','synthetic-op','tenant-a','all','full','hq_operator',NULL),
      ('viewer','viewer','staff','synthetic-view','tenant-a','all','read_only','hq_viewer',NULL);
    INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('store-admin','shop-a','2026-12-18'),('store-staff','shop-a','2026-12-18');
    INSERT INTO media_storage_quotas(line_account_id,limit_bytes) VALUES('shop-a',1000000);`);
}
function app(staff: AuthenticatedStaff = admin) {
  const a = new Hono<Env>();
  a.use('*', async (c, next) => { c.set('staff', staff); return next(); });
  a.route('/', hqMediaLibrary); a.route('/', contents); a.route('/', images); a.route('/', hqBanners);
  return a;
}
async function call(path: string, method = 'GET', body?: unknown, staff = admin) {
  return app(staff).request(path, { method, headers: { 'Content-Type': 'application/json', 'If-Match': '1' }, body: body === undefined || ['GET','HEAD'].includes(method) ? undefined : JSON.stringify(body) },
    { DB: t.db, IMAGES: bucket, WORKER_URL: 'https://media.example.test' } as Env['Bindings']);
}
async function upload() {
  const res = await call('/api/hq/media', 'POST', { filename: 'pixel.png', mimeType: 'image/png', data: btoa(String.fromCharCode(...validPng)) });
  expect(res.status).toBe(201);
  return (await res.json<{data: {id:string; mediaId:string; url:string}}>()).data;
}
beforeEach(() => {
  t = createTestD1(); seed(); objects = new Map();
  bucket = {
    put: vi.fn(async (key: string, bytes: Uint8Array) => { objects.set(key, bytes); }),
    get: vi.fn(async (key: string) => { const bytes = objects.get(key); return bytes ? { body: bytes, arrayBuffer: async () => bytes.slice().buffer, etag: 'synthetic-etag', httpMetadata: {contentType:'image/png'} } : null; }),
    delete: vi.fn(async (key: string) => { objects.delete(key); }),
  } as unknown as R2Bucket;
});
afterEach(() => t.raw.close());

describe('統括の所属・原本・配布コピーの境界', () => {
  it.each(['store-admin','store-staff','missing'])('統括権限のない%sは全APIを403にしR2を触らない', async id => {
    const staff = {...admin, id, role: id === 'store-staff' ? 'staff' as const : 'admin' as const};
    for (const [method,path] of [['GET','/api/hq/media'],['GET','/api/hq/media/quota'],['POST','/api/hq/media'],['DELETE','/api/hq/media/x'],['GET','/api/hq/media/x/content']]) {
      expect((await call(path, method, {}, staff)).status).toBe(403);
    }
    expect(bucket.put).not.toHaveBeenCalled(); expect(bucket.get).not.toHaveBeenCalled();
  });
  it('所属欠落と認証情報・DB所属の不一致を拒否する', async () => {
    expect((await call('/api/hq/media', 'GET', undefined, {...admin,tenantId:null})).status).toBe(403);
    expect((await call('/api/hq/media', 'GET', undefined, {...admin,tenantId:'tenant-b'})).status).toBe(403);
  });
  it('operatorは変更可能、viewerとreadOnly管理者は閲覧だけ', async () => {
    const operator = {...admin,id:'operator',role:'staff' as const,hqRole:'operator' as const};
    expect((await call('/api/hq/media/folders','POST',{name:'shared'},operator)).status).toBe(201);
    for (const staff of [{...admin,readOnly:true},{...admin,id:'viewer',role:'staff' as const,hqRole:'viewer' as const,readOnly:true}]) {
      expect((await call('/api/hq/media','GET',undefined,staff)).status).toBe(200);
      expect((await call('/api/hq/media/quota','GET',undefined,staff)).status).toBe(200);
      for (const [method,path] of [['POST','/api/hq/media'],['PATCH','/api/hq/media/x'],['DELETE','/api/hq/media/x'],['POST','/api/hq/media/x/publish']]) expect((await call(path,method,{},staff)).status).toBe(403);
    }
  });
  it('他統括は一覧・容量に混ざらず、原本・公開・削除も404', async () => {
    const item = await upload(), other = {...admin,id:'hq-b',tenantId:'tenant-b'};
    expect((await (await call('/api/hq/media','GET',undefined,other)).json<any>()).data.total).toBe(0);
    expect((await (await call('/api/hq/media/quota','GET',undefined,other)).json<any>()).data.usageBytes).toBe(0);
    for (const [method,path] of [['GET',`/api/hq/media/${item.id}`],['GET',`/api/hq/media/${item.id}/content`],['POST',`/api/hq/media/${item.id}/publish`],['DELETE',`/api/hq/media/${item.id}/publish`],['DELETE',`/api/hq/media/${item.id}`]]) expect((await call(path,method,undefined,other)).status).toBe(404);
  });
  it('非公開原本は認証した統括だけが読み、明示公開した別実体だけをURLで読める', async () => {
    const item = await upload();
    const raw = t.raw.prepare('SELECT r2_key FROM media WHERE id=?').get(item.mediaId) as {r2_key:string};
    const publicApp = new Hono<Env>(); publicApp.route('/', images);
    const env = {DB:t.db,IMAGES:bucket} as Env['Bindings'];
    expect((await publicApp.request(`/images/${raw.r2_key}`,{},env)).status).toBe(404);
    expect((await call(`/api/hq/media/${item.id}/content`)).status).toBe(200);
    const published = await call(`/api/hq/media/${item.id}/publish`,'POST'); expect(published.status).toBe(201);
    const url = (await published.json<any>()).data.url;
    expect((await publicApp.request(new URL(url).pathname,{},env)).status).toBe(200);
    expect((await publicApp.request('/images/hq-media-published/unknown.png',{},env)).status).toBe(404);
    expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(validPng.length * 2);
    expect((await call(`/api/hq/media/${item.id}`,'DELETE')).status).toBe(200);
  });
  it('新規配布分は店で選択・読取できるが名前・版・削除は変更できない', async () => {
    const item = await upload();
    const delivered = await call(`/api/hq/media/${item.id}/deliver`,'POST',{lineAccountIds:['shop-a']}); expect(delivered.status).toBe(200);
    const id = (await delivered.json<any>()).data.deliveries[0].mediaId;
    const staff = {...admin,id:'store-admin',assignedLineAccountId:'shop-a'};
    const listing = await call('/api/media?accountId=shop-a','GET',undefined,staff); expect(listing.status).toBe(200);
    expect((await listing.json<any>()).data.items.map((row:any)=>row.id)).toContain(id);
    expect((await call(`/api/media/${id}?accountId=shop-a`,'GET',undefined,staff)).status).toBe(200);
    expect((await call(`/api/media/${item.mediaId}?accountId=shop-a`,'GET',undefined,staff)).status).toBe(404);
    for (const [method,path,body] of [['PATCH',`/api/media/${id}?accountId=shop-a`,{filename:'changed.png'}],['POST',`/api/media/${id}/versions?accountId=shop-a`,{}],['DELETE',`/api/media/${id}?accountId=shop-a`,{}],['POST','/api/media/upload-sessions',{accountId:'shop-a',files:[{targetMediaId:id}]}]] as const) {
      expect((await call(path,method,body,staff)).status).toBe(403);
    }
    expect(()=>t.raw.prepare('UPDATE media SET filename=? WHERE id=?').run('changed',id)).toThrow('HQ_MEDIA_COPY_READ_ONLY');
    expect(()=>t.raw.prepare('DELETE FROM media WHERE id=?').run(id)).toThrow('HQ_MEDIA_COPY_READ_ONLY');
  });
});

describe('配布コピーでも店の整理を妨げない', () => {
  it.each([false,true])('コピー入りフォルダを親ごと削除できる（親削除=%s）', async parent => {
    t.raw.pragma('foreign_keys = ON');
    const folder = (await (await call('/api/hq/media/folders','POST',{name:'media-folder'})).json<any>()).data;
    const item=(await (await call('/api/hq/media','POST',{filename:'pixel.png',mimeType:'image/png',data:btoa(String.fromCharCode(...validPng)),folderId:folder.id})).json<any>()).data;
    const result=(await (await call(`/api/hq/media/${item.id}/deliver`,'POST',{lineAccountIds:['shop-a']})).json<any>()).data;
    const id=result.deliveries[0].mediaId;
    const copy=t.raw.prepare('SELECT folder_id FROM media WHERE id=?').get(id) as {folder_id:string};
    let folderId=copy.folder_id;
    if(parent) {
      t.raw.exec("INSERT INTO folders(id,kind,name,account_id) VALUES('parent','media','parent','shop-a')");
      t.raw.prepare("UPDATE folders SET parent_id='parent' WHERE id=?").run(folderId);folderId='parent';
    }
    expect(await deleteFolder(t.db,folderId)).toBe(true);
    expect(t.raw.prepare('SELECT folder_id FROM media WHERE id=?').get(id)).toEqual({folder_id:null});
  });
  it('フォルダ移動とアーカイブは店でもできる', async () => {
    const item=await upload();
    const id=(await (await call(`/api/hq/media/${item.id}/deliver`,'POST',{lineAccountIds:['shop-a']})).json<any>()).data.deliveries[0].mediaId;
    t.raw.exec("INSERT INTO folders(id,kind,name,account_id) VALUES('move-target','media','target','shop-a')");
    expect((await call(`/api/media/${id}?accountId=shop-a`,'PATCH',{folderId:'move-target'})).status).toBe(200);
    expect((await call(`/api/media/${id}/archive?accountId=shop-a`,'POST',{reason:'整理'})).status).toBe(200);
  });
});

describe('統括の容量予約', () => {
  it.each([[79,'normal'],[80,'notice'],[90,'warning'],[100,'full']] as const)('%i%%の状態を実集計する',async (size,state)=>{
    t.raw.exec("INSERT INTO hq_media_storage_quotas(tenant_id,limit_bytes) VALUES('tenant-a',100)");
    await reserveHqMedia(t.db,'tenant-a','pending',size);
    expect(await getHqMediaQuota(t.db,'tenant-a')).toMatchObject({scope:'hq-media-library',excludedScopes:['hq-templates'],usageBytes:0,reservedBytes:size,state});
  });
  it('同時予約で上限を越えず、期限切れと失敗解放後は再予約できる', async () => {
    t.raw.exec("INSERT INTO hq_media_storage_quotas(tenant_id,limit_bytes) VALUES('tenant-a',100)");
    const results=await Promise.allSettled([reserveHqMedia(t.db,'tenant-a','a',60),reserveHqMedia(t.db,'tenant-a','b',60)]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect((await getHqMediaQuota(t.db,'tenant-a')).reservedBytes).toBe(60);
    t.raw.exec("UPDATE hq_media_storage_reservations SET expires_at='2000-01-01'");
    const id=await reserveHqMedia(t.db,'tenant-a','c',100);
    await abandonHqMedia(t.db,bucket,id,'c');
    expect((await getHqMediaQuota(t.db,'tenant-a')).reservedBytes).toBe(0);
    await expect(reserveHqMedia(t.db,'tenant-a','d',101)).rejects.toThrow('保存容量');
  });
  it('同じ原本を同じ店へ同時に配っても1コピーだけを読み取り専用で残す', async () => {
    const item = await upload();
    const responses = await Promise.all([call(`/api/hq/media/${item.id}/deliver`,'POST',{lineAccountIds:['shop-a']}),call(`/api/hq/media/${item.id}/deliver`,'POST',{lineAccountIds:['shop-a']})]);
    expect(responses.map(r=>r.status)).toEqual([200,200]);
    expect(t.raw.prepare("SELECT COUNT(*) AS n FROM media WHERE line_account_id='shop-a'").get()).toEqual({n:1});
    expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_readonly_copies').get()).toEqual({n:1});
    expect(objects.size).toBe(2);
  });
  it('原本・旧版・アーカイブ・バナーを含み、店とhq-templatesは含めない', async () => {
    const item=await upload();
    t.raw.prepare('INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,scan_status) VALUES(?,?,2,?,?,7,?)').run('old',item.mediaId,'old-key','image/png','verified');
    await call(`/api/hq/media/${item.id}/archive`,'POST');
    t.raw.exec("INSERT INTO banner_projects(id,tenant_id,name) VALUES('banner','tenant-a','B');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('banner-media','image','banner.png','image/png',5,'banner/old.png');INSERT INTO banner_images(id,tenant_id,project_id,media_id,source) VALUES('banner-image','tenant-a','banner','banner-media','generated');INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES('store-media','shop-a','image','store.png','image/png',200,'media/store.png');INSERT INTO broadcast_media_upload_sessions(id,line_account_id,created_by,r2_key,filename,mime_type,expected_size,expires_at,created_at) VALUES('audio',NULL,'hq-admin','hq-templates/tenant-a/pending/audio','audio.m4a','audio/mp4',500,'2099-01-01','2026-12-18');");
    expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(validPng.length+12);
  });
  it('枠ちょうどは登録でき、1byte超過とバナー追加はR2書込前に拒否する', async () => {
    t.raw.prepare('INSERT INTO hq_media_storage_quotas(tenant_id,limit_bytes) VALUES(?,?)').run('tenant-a',validPng.length);
    await upload();
    const count=objects.size;
    expect((await call('/api/hq/media','POST',{filename:'next.png',mimeType:'image/png',data:btoa(String.fromCharCode(...validPng))})).status).toBe(409);
    t.raw.exec("INSERT INTO banner_projects(id,tenant_id,name) VALUES('banner','tenant-a','B')");
    expect((await call('/api/hq/banners/projects/banner/uploads','POST',{filename:'next.png',mimeType:'image/png',data:btoa(String.fromCharCode(...validPng))})).status).toBe(409);
    expect(objects.size).toBe(count);
  });
  it('R2またはDB登録の失敗時に予約と未公開実体を片付ける', async () => {
    vi.mocked(bucket.put).mockRejectedValueOnce(new Error('synthetic-put-failure'));
    expect((await call('/api/hq/media','POST',{filename:'a.png',mimeType:'image/png',data:btoa(String.fromCharCode(...validPng))})).status).toBe(500);
    expect((await getHqMediaQuota(t.db,'tenant-a')).reservedBytes).toBe(0);
    t.raw.exec("CREATE TRIGGER synthetic_failure BEFORE INSERT ON hq_media BEGIN SELECT RAISE(ABORT,'synthetic-db-failure'); END");
    expect((await call('/api/hq/media','POST',{filename:'a.png',mimeType:'image/png',data:btoa(String.fromCharCode(...validPng))})).status).toBe(500);
    expect((await getHqMediaQuota(t.db,'tenant-a'))).toMatchObject({usageBytes:0,reservedBytes:0});
    expect(t.raw.prepare('SELECT COUNT(*) AS n FROM media').get()).toEqual({n:0});
    expect(objects.size).toBe(0);
  });
});

it('815前後で既存の店の全行・一覧/詳細/容量/件数のHTTP応答が一致する',async()=>{
  t.raw.close();
  const beforeSql=execFileSync('git',['show','ac00b164667395d1d0f05b5268ef36d9f0411934:packages/db/bootstrap.sql'],{encoding:'utf8'});
  const Database=(await import('better-sqlite3')).default;
  const {mkdtempSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'hq-media-compat-')),file=join(dir,'before.sqlite');
  const old=new Database(file);old.exec(beforeSql);old.close();t=createTestD1({file,attach:true});
  try {
    seed();
    t.raw.exec("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES('existing-store','shop-a','image','existing.png','image/png',17,'media/existing.png');INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,scan_status) VALUES('existing-version','existing-store',1,'media/existing.png','image/png',17,'verified');INSERT INTO media_upload_sessions(id,line_account_id,filename,kind,expected_mime,expected_size,r2_key,status,expires_at,created_at) VALUES('pending','shop-a','pending.png','image','image/png',3,'private/media-uploads/pending','pending','2099-01-01','2026-12-18');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('existing-hq','image','hq.png','image/png',7,'hq-media/existing.png');INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('existing-hqm','tenant-a','existing-hq','upload');INSERT INTO hq_media_deliveries(hq_media_id,line_account_id,media_id) VALUES('existing-hqm','shop-a','existing-store');");
    const tables=['media','media_versions','media_upload_sessions','media_storage_quotas','hq_media','hq_media_deliveries'];
    const snapshot=()=>Object.fromEntries(tables.map(table=>[table,t.raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
    const urls=['/api/media?accountId=shop-a','/api/media/existing-store?accountId=shop-a','/api/media/quota?accountId=shop-a','/api/media/counts?accountId=shop-a'];
    const http=async()=>Promise.all(urls.map(async url=>{const response=await call(url);expect(response.status).toBe(200);return response.json();}));
    const values=snapshot(),responses=await http();
    t.raw.exec(readFileSync(new URL('../../../../packages/db/migrations/815_hq_media_boundaries.sql',import.meta.url),'utf8'));
    const afterValues = snapshot(), afterResponses = await http();
    expect(afterValues).toEqual(values);expect(afterResponses).toEqual(responses);
    expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_readonly_copies').get()).toEqual({n:0});
    expect((await call('/api/media/existing-store?accountId=shop-a','PATCH',{filename:'still-editable.png'})).status).toBe(200);
    const sha=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
    const evidence = {base:'ac00b164667395d1d0f05b5268ef36d9f0411934',tables,valuesBeforeSha256:sha(values),valuesAfterSha256:sha(afterValues),httpBeforeSha256:sha(responses),httpAfterSha256:sha(afterResponses),unchanged:true};
    if(process.env.HQ_MEDIA_COMPATIBILITY_FILE) writeFileSync(process.env.HQ_MEDIA_COMPATIBILITY_FILE, JSON.stringify(evidence,null,2)+'\n');
  } finally {t.raw.close();rmSync(dir,{recursive:true,force:true});t=createTestD1();}
});


it('アーカイブ済み原本は統括が見本を読めるが新しく公開できない',async()=>{
  const item=await upload();await call(`/api/hq/media/${item.id}/archive`,'POST');
  expect((await call(`/api/hq/media/${item.id}/content`)).status).toBe(200);
  expect((await call(`/api/hq/media/${item.id}/publish`,'POST')).status).toBe(404);
});
it('公開の繰り返しは同じ派生画像を返して容量を増やさない',async()=>{
  const item=await upload();const first=await call(`/api/hq/media/${item.id}/publish`,'POST');
  const value=(await first.json<any>()).data;const before=await getHqMediaQuota(t.db,'tenant-a');
  const second=await call(`/api/hq/media/${item.id}/publish`,'POST');
  expect((await second.json<any>()).data).toEqual(value);
  expect(await getHqMediaQuota(t.db,'tenant-a')).toEqual(before);
});
it('保存済み原本の予約は回復時にも消す',async()=>{
  const item=await upload();const key=(t.raw.prepare('SELECT r2_key FROM media WHERE id=?').get(item.mediaId) as {r2_key:string}).r2_key;
  const reservation=await reserveHqMedia(t.db,'tenant-a',key,validPng.length);
  await abandonHqMedia(t.db,bucket,reservation,key);
  expect((await getHqMediaQuota(t.db,'tenant-a')).reservedBytes).toBe(0);
  expect(objects.has(key)).toBe(true);
});
it('予約がR2書込中に失効しても500でなく409を返す',async()=>{
  vi.mocked(bucket.put).mockImplementationOnce(async(key,bytes)=>{
    objects.set(String(key),bytes as Uint8Array);t.raw.exec("UPDATE hq_media_storage_reservations SET expires_at='2000-01-01'");
    return {} as R2Object;
  });
  expect((await call('/api/hq/media','POST',{filename:'x.png',mimeType:'image/png',data:btoa(String.fromCharCode(...validPng))})).status).toBe(409);
});
it('壊れたパーセント符号のメディアIDは400',async()=>{
  expect((await call('/api/media/%ZZ?accountId=shop-a','DELETE')).status).toBe(400);
});

it('削除は30日のゴミ箱へ入れ、保管中も容量を数える',async()=>{
  const item=await upload();const size=(await getHqMediaQuota(t.db,'tenant-a')).usageBytes;
  expect((await call(`/api/hq/media/${item.id}`,'DELETE')).status).toBe(200);
  expect(t.raw.prepare('SELECT id FROM media WHERE id=?').get(item.mediaId)).toBeDefined();
  expect(t.raw.prepare('SELECT hq_media_id FROM hq_media_trash WHERE hq_media_id=?').get(item.id)).toBeDefined();
  expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(size);
  expect((await (await call('/api/hq/media/trash')).json<any>()).data.total).toBe(1);
  expect((await call(`/api/hq/media/${item.id}/deliver`,'POST',{lineAccountIds:['shop-a']})).status).toBe(404);
  expect((await call(`/api/hq/media/${item.id}`,'PATCH',{filename:'change.png'})).status).toBe(409);
  expect((await call(`/api/hq/media/${item.id}/restore`,'POST')).status).toBe(200);
  expect(t.raw.prepare('SELECT hq_media_id FROM hq_media_trash WHERE hq_media_id=?').get(item.id)).toBeUndefined();
});
it('公開取消は未使用なら容量を戻し、使用中・走査不明なら消さない',async()=>{
  const item=await upload();const published=await call(`/api/hq/media/${item.id}/publish`,'POST');const pub=(await published.json<any>()).data;
  t.raw.prepare("INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json) VALUES('use','tenant-a','use','hq-admin',?)").run(JSON.stringify({image:pub.url}));
  expect((await call(`/api/hq/media/${item.id}/publish`,'DELETE')).status).toBe(409);
  t.raw.exec("DELETE FROM hq_broadcast_runs WHERE id='use'; DROP TABLE hq_support_messages");
  expect((await call(`/api/hq/media/${item.id}/publish`,'DELETE')).status).toBe(409);
  expect(objects.has(new URL(pub.url).pathname.slice('/images/'.length))).toBe(true);
});


describe('統括の保管期間と再開可能な完全削除',()=>{
  const env=()=>({DB:t.db,IMAGES:bucket});
  it('未使用の公開を取り消すと原本を残して派生分だけ容量が戻る',async()=>{
    const item=await upload();await call(`/api/hq/media/${item.id}/publish`,'POST');
    expect((await call(`/api/hq/media/${item.id}/publish`,'DELETE')).status).toBe(200);
    expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(validPng.length);
    expect(objects.size).toBe(1);
  });
  it('全参照元の削除から30日たった共有バナーだけを完全削除する',async()=>{
    t.raw.exec("INSERT INTO banner_projects(id,tenant_id,name) VALUES('p1','tenant-a','one'),('p2','tenant-a','two');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('shared','image','shared.png','image/png',1,'private/hq-media/shared.png');INSERT INTO banner_images(id,tenant_id,project_id,media_id,source) VALUES('b1','tenant-a','p1','shared','generated'),('b2','tenant-a','p2','shared','generated');UPDATE banner_images SET deleted_at='2029-12-01T00:00:00Z' WHERE id='b1';");
    objects.set('private/hq-media/shared.png',validPng);
    await runHqMediaMaintenance(env(),{now:new Date('2030-02-01')});
    expect(t.raw.prepare("SELECT id FROM media WHERE id='shared'").get()).toBeDefined();
    expect(t.raw.prepare('SELECT * FROM hq_media_trash').all()).toHaveLength(0);
    t.raw.exec("UPDATE banner_images SET deleted_at='2030-01-01T00:00:00Z' WHERE id='b2'");
    expect(t.raw.prepare('SELECT deleted_at FROM hq_media_trash').get()).toEqual({deleted_at:'2030-01-01T00:00:00Z'});
    await runHqMediaMaintenance(env(),{now:new Date('2030-01-30T23:59:59Z')});
    expect(objects.size).toBe(1);
    await runHqMediaMaintenance(env(),{now:new Date('2030-01-31T00:00:00Z')});
    expect(t.raw.prepare("SELECT id FROM media WHERE id='shared'").get()).toBeUndefined();
    expect(objects.size).toBe(0);expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(0);
  });
  it('ゴミ箱の送信履歴・走査失敗は保留し、R2を消さない',async()=>{
    const item=await upload();await call(`/api/hq/media/${item.id}`,'DELETE');
    t.raw.exec("UPDATE hq_media_trash SET deleted_at='2030-01-01'");
    t.raw.prepare("INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json) VALUES('history','tenant-a','history','hq-admin',?)").run(JSON.stringify({media:item.mediaId}));
    expect((await runHqMediaMaintenance(env(),{now:new Date('2030-02-01')})).held).toBe(1);
    expect(objects.size).toBe(1);
    t.raw.exec("DELETE FROM hq_broadcast_runs;DROP TABLE hq_support_messages");
    expect((await runHqMediaMaintenance(env(),{now:new Date('2030-02-02')})).held).toBe(1);
    expect(objects.size).toBe(1);
  });
  it('R2削除失敗は台帳・容量を保持し、復元を止めて次回再開する',async()=>{
    const item=await upload();await call(`/api/hq/media/${item.id}`,'DELETE');
    t.raw.exec("UPDATE hq_media_trash SET deleted_at='2030-01-01'");
    vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('synthetic-r2-failure'));
    expect((await runHqMediaMaintenance(env(),{now:new Date('2030-02-01')})).failed).toBe(1);
    expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(validPng.length);
    expect((await call(`/api/hq/media/${item.id}/restore`,'POST')).status).toBe(409);
    expect((await runHqMediaMaintenance(env(),{now:new Date('2030-02-01T02:00:00Z')})).done).toBe(1);
    expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(0);
    expect(objects.size).toBe(0);
  });
  it('古い版は90日保ち、使用していない別キーだけを消す',async()=>{
    const item=await upload();
    t.raw.prepare("INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,scan_status,created_at) VALUES('old',?,2,'old-version-key','image/png',7,'verified','2030-01-01')").run(item.mediaId);
    objects.set('old-version-key',validPng);
    await runHqMediaMaintenance(env(),{now:new Date('2030-03-31')});expect(objects.has('old-version-key')).toBe(true);
    await runHqMediaMaintenance(env(),{now:new Date('2030-04-01')});expect(objects.has('old-version-key')).toBe(false);
    expect((await getHqMediaQuota(t.db,'tenant-a')).usageBytes).toBe(validPng.length);
  });
  it('失敗した予約の掃除を飛ばし、次の予約を片付ける',async()=>{
    const a=await reserveHqMedia(t.db,'tenant-a','expired-a',1),b=await reserveHqMedia(t.db,'tenant-a','expired-b',1);
    objects.set('expired-a',validPng);objects.set('expired-b',validPng);t.raw.exec("UPDATE hq_media_storage_reservations SET expires_at='2000-01-01'");
    vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('retry'));
    await runHqMediaMaintenance(env(),{limit:1});
    await runHqMediaMaintenance(env(),{limit:1});
    expect(t.raw.prepare('SELECT id,last_error FROM hq_media_storage_reservations WHERE id IN (?,?)').all(a,b)).toHaveLength(1);
    expect(objects.size).toBe(1);
    await expect(reserveHqMedia(t.db,'tenant-a',[...objects.keys()][0],1)).rejects.toMatchObject({code:'HQ_MEDIA_CLEANUP_PENDING'});
  });
});

it('同じ保存キーの同時予約は二重に数えない',async()=>{
  const result=await Promise.all([reserveHqMedia(t.db,'tenant-a','same-key',10),reserveHqMedia(t.db,'tenant-a','same-key',10)]);
  expect(result[0]).toBe(result[1]);expect((await getHqMediaQuota(t.db,'tenant-a')).reservedBytes).toBe(10);
});


it('個別APIキーも現在の統括所属と権限の範囲で従来どおり使える',async()=>{
  const {authMiddleware}=await import('../middleware/auth.js');
  const a=new Hono<Env>();a.use('*',authMiddleware);a.route('/',hqMediaLibrary);
  const env={DB:t.db,IMAGES:bucket,API_KEY:'synthetic-unused-env-key'} as Env['Bindings'];
  t.raw.exec("INSERT OR REPLACE INTO platform_settings(key,value) VALUES('auth.mfa.required:tenant-a','false')");
  expect((await a.request('/api/hq/media/quota',{headers:{Authorization:'Bearer synthetic-a'}},env)).status).toBe(200);
  expect((await a.request('/api/hq/media/quota',{headers:{Authorization:'Bearer synthetic-s'}},env)).status).toBe(403);
});
it('配ったコピーを変えず、使用先だけ別の店メディアへ差し替えられる',async()=>{
  const item=await upload();const delivery=(await (await call(`/api/hq/media/${item.id}/deliver`,'POST',{lineAccountIds:['shop-a']})).json<any>()).data;
  const id=delivery.deliveries[0].mediaId;const original=t.raw.prepare('SELECT * FROM media WHERE id=?').get(id) as {r2_key:string};
  t.raw.exec("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES('replacement','shop-a','image','other.png','image/png',7,'media/replacement.png')");
  t.raw.prepare("INSERT INTO templates(id,name,line_account_id,message_type,message_content) VALUES('target','target','shop-a','image',?)").run(JSON.stringify({type:'image',originalContentUrl:`https://media.example.test/images/${original.r2_key}`,previewImageUrl:`https://media.example.test/images/${original.r2_key}`}));
  const plan=await call(`/api/media/${id}/replacement-impact?accountId=shop-a&replacementId=replacement`);expect(plan.status).toBe(200);
  const revision=(await plan.json<any>()).data.revision;
  const result=await call(`/api/media/${id}/replace-usages?accountId=shop-a`,'POST',{replacementMediaId:'replacement',expectedRevision:revision,scope:'all'});
  expect(result.status).toBe(200);
  expect(t.raw.prepare('SELECT * FROM media WHERE id=?').get(id)).toEqual(original);
  expect((t.raw.prepare("SELECT message_content FROM templates WHERE id='target'").get() as {message_content:string}).message_content).toContain('media/replacement.png');
});

it('共有バナーを復元してから再削除した場合は30日の起点を数え直す',async()=>{
  t.raw.exec("INSERT INTO banner_projects(id,tenant_id,name) VALUES('p','tenant-a','p');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('shared-again','image','shared.png','image/png',1,'private/hq-media/shared-again.png');INSERT INTO banner_images(id,tenant_id,project_id,media_id,source) VALUES('b','tenant-a','p','shared-again','generated');UPDATE banner_images SET deleted_at='2030-01-01' WHERE id='b';UPDATE banner_images SET deleted_at=NULL WHERE id='b';");
  expect(t.raw.prepare('SELECT * FROM hq_media_trash').all()).toHaveLength(0);
  t.raw.exec("UPDATE banner_images SET deleted_at='2030-02-01' WHERE id='b'");
  expect(t.raw.prepare('SELECT deleted_at FROM hq_media_trash').get()).toEqual({deleted_at:'2030-02-01'});
});
