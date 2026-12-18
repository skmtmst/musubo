import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {createReferenceScan,referenceScanChunk} from './hq-media-reference-scan.js';

// The production scanner persists progress between invocations; this test helper drains its chunks.
async function assertHqMediaUnused(db:D1Database,mediaId:string,keys:string[],identity:boolean,options:{tenantId:string;bucket:R2Bucket;versionId?:string}){
  const jobId=crypto.randomUUID();
  await db.prepare("INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json,state) VALUES(?,?,?,'media',?,?,'scanning')")
    .bind(jobId,options.tenantId,mediaId,jobId,JSON.stringify(keys)).run();
  const context={jobId,tenantId:options.tenantId,mediaId,keys,identity,versionId:options.versionId};
  let progress=await createReferenceScan(db,context);
  for(let i=0;i<10000 && progress.stage!=='ready';i++)progress=await referenceScanChunk(db,options.bucket,context,progress);
  expect(progress.stage).toBe('ready');
}
let t:SqliteD1,bucket:R2Bucket;
const key='private/hq-media/scan-a/original.png';
beforeEach(()=>{
  t=createTestD1({foreignKeys:true});
  t.raw.exec("INSERT INTO tenants(id,name) VALUES('scan-a','A'),('scan-b','B');INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('shop','channel','fixture','','','scan-a')");
  bucket={list:vi.fn(async()=>({objects:[],truncated:false})),get:vi.fn(async()=>null)} as unknown as R2Bucket;
});
afterEach(()=>t.raw.close());
const scan=()=>assertHqMediaUnused(t.db,'original',[key],true,{tenantId:'scan-a',bucket});
it('店の既定OG画像も使用先に含める',async()=>{
  t.raw.prepare('UPDATE line_accounts SET og_default_image_url=? WHERE id=?').run(`https://example.test/images/${key}`,'shop');
  await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('他統括の本文を対象統括の使用先に数えない',async()=>{
  t.raw.prepare("INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json) VALUES('run','scan-b','request','actor',?)").run(JSON.stringify({image:key}));
  await expect(scan()).resolves.toBeUndefined();
});
it('同じ統括の別mediaのpublic_urlも使用先である',async()=>{
  t.raw.prepare("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key,public_url) VALUES('copy','shop','image','fixture','image/png',1,'another-key',?)").run(`https://example.test/images/${key}`);
  await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('店に属さない同じ統括の別原本からのpublic_urlも拾う',async()=>{
  t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,public_url) VALUES('hq-copy','image','fixture','image/png',1,'another-hq-key',?)").run(`https://example.test/images/${key}`);
  t.raw.exec("INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('hqm-copy','scan-a','hq-copy','upload')");
  await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('未登録の新しい列が増えたときは未使用にしない',async()=>{
  t.raw.exec('ALTER TABLE hq_broadcast_runs ADD COLUMN opaque_new_column TEXT');
  await expect(scan()).rejects.toMatchObject({code:'USAGE_UNVERIFIED'});
});
it('統括テンプレートのR2にある定義を読む',async()=>{
  vi.mocked(bucket.list).mockResolvedValue({objects:[{key:'hq-templates/scan-a/definitions/old.json'}],truncated:false} as R2Objects);
  vi.mocked(bucket.get).mockResolvedValue({text:async()=>JSON.stringify({nested:{image:key}})} as R2ObjectBody);
  await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('R2定義を列挙できない場合も0件と見なさない',async()=>{
  vi.mocked(bucket.list).mockRejectedValue(new Error('fixture-list-failed'));
  await expect(scan()).rejects.toMatchObject({code:'USAGE_UNVERIFIED'});
});
it('bootstrapの全表全列と照合し、列を落とした確認計画は拒む',async()=>{
  const module=await import('./hq-media-references.js');
  expect(typeof module.assertReferenceCoverage).toBe('function');
  await module.assertReferenceCoverage(t.db);
  t.raw.exec('ALTER TABLE hq_broadcast_runs ADD COLUMN hidden_reference BLOB');
  await expect(module.assertReferenceCoverage(t.db)).rejects.toThrow();
});
it('旧版の鍵が現在のmedia.public_urlに使われていれば旧版を消さない',async()=>{
  t.raw.prepare("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key,public_url) VALUES('original','shop','image','fixture','image/png',1,'current-key',?)").run(`https://example.test/images/${key}`);
  await expect(assertHqMediaUnused(t.db,'original',[key],false,{tenantId:'scan-a',bucket,versionId:'old-version'})).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('SQLiteのINTEGER宣言でも保存できる文字列を見落とさない',async()=>{
  t.raw.prepare("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key,width) VALUES('numeric-copy','shop','image','fixture','image/png',1,'different',?)").run(key);
  await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('所属の分からないmediaの公開URLも未使用にしない',async()=>{
  t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,public_url) VALUES('unowned','image','fixture','image/png',1,'different',?)").run(key);
  await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('生成列も含めてbootstrapの全列を洗い出す',async()=>{
  const {referenceColumns}=await import('./hq-media-references.js');
  const actual=t.raw.prepare("SELECT m.name AS table_name,p.name AS column_name FROM sqlite_master m JOIN pragma_table_xinfo(m.name) p WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%'").all() as Array<{table_name:string;column_name:string}>;
  expect(referenceColumns.map(row=>`${row.table}.${row.column}`).sort()).toEqual(actual.map(row=>`${row.table_name}.${row.column_name}`).sort());
});
it('検査・監査の記録だけは画像の使用先にせず、その記録を保持する',async()=>{
  t.raw.exec("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('original','image','fixture','image/png',1,'private/hq-media/scan-a/original.png');INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('hqm-original','scan-a','original','upload')");
  t.raw.prepare("INSERT INTO audit_events(id,source_kind,source_id,tenant_id,category,actor_principal_id,actor_role,action,target_kind,target_id,result,after_json) VALUES('audit','worker','fixture','scan-a','business','system','system','media.upload','media','original','success',?)").run(JSON.stringify({key}));
  await expect(scan()).resolves.toBeUndefined();expect(t.raw.prepare('SELECT COUNT(*) AS n FROM audit_events').get()).toEqual({n:1});
});
it('バナー画像IDだけの参照も見つける',async()=>{
  t.raw.exec("INSERT INTO banner_projects(id,tenant_id,name) VALUES('p','scan-a','fixture');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('original','image','fixture','image/png',1,'private/hq-media/scan-a/original.png');INSERT INTO banner_images(id,tenant_id,project_id,media_id,source,deleted_at) VALUES('banner-alias','scan-a','p','original','generated','2000-01-01')");
  t.raw.exec("INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json) VALUES('alias-run','scan-a','alias-request','actor','{\"imageId\":\"banner-alias\"}')");
  await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
