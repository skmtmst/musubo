import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {createReferenceScan,referenceScanChunk} from './hq-media-reference-scan.js';
import {assertReferenceCoverage,referenceColumns} from './hq-media-references.js';
let t:SqliteD1,bucket:R2Bucket;
const key='private/hq-media/scan-a/original.png';
beforeEach(()=>{
 t=createTestD1({foreignKeys:true});
 t.raw.exec("INSERT INTO tenants(id,name) VALUES('scan-a','A'),('scan-b','B');INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('shop','channel','fixture','','','scan-a');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('original','image','fixture','image/png',1,'private/hq-media/scan-a/original.png');INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('hqm-original','scan-a','original','upload')");
 bucket={get:vi.fn(async()=>{throw new Error('R2 definitions are not canonical');}),list:vi.fn(async()=>{throw new Error('R2 definitions are not canonical');})} as unknown as R2Bucket;
});
afterEach(()=>t.raw.close());
async function scan(){
 const context={jobId:'unused',mediaId:'original',keys:[key],identity:true,tenantId:'scan-a'};
 let progress=await createReferenceScan(t.db,context);
 for(let i=0;i<20&&progress.stage!=='ready';i++)progress=await referenceScanChunk(t.db,bucket,context,progress);
 expect(progress.stage).toBe('ready');
}
it('他統括の正本は対象統括の使用先に数えない',async()=>{
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('other-template','scan-b','template','fixture')");
 t.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('v','scan-b','other-template',1,?,'fixture')").run(JSON.stringify({image:key}));
 await scan();
});
it('同じ統括の別原本の鍵・public_urlは使用先である',async()=>{
 t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,public_url) VALUES('other-hq','image','fixture','image/png',1,'other-key',?)").run(`https://example.test/${key}`);
 t.raw.exec("INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('hqm-other','scan-a','other-hq','upload')");
 await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('無関係な817の表・列・生成列の追加は計画を更新せず通す',async()=>{
 t.raw.exec('CREATE TABLE unrelated(id TEXT,extra TEXT GENERATED ALWAYS AS(id) VIRTUAL);ALTER TABLE hq_broadcast_runs ADD COLUMN unrelated_column TEXT;ALTER TABLE hq_template_versions ADD COLUMN unrelated_column TEXT');
 await assertReferenceCoverage(t.db);await scan();expect(referenceColumns.some(c=>c.table==='unrelated')).toBe(false);
});
it('計画で使う正本を読めなければ未使用にしない',async()=>{
 t.raw.exec('DROP TABLE hq_template_owned_r2_keys');await expect(assertReferenceCoverage(t.db)).rejects.toMatchObject({code:'USAGE_UNVERIFIED'});
 await expect(scan()).rejects.toMatchObject({code:'USAGE_UNVERIFIED'});
});
it('R2の定義を列挙・読取せず、DB正本だけで確認する',async()=>{
 await scan();expect(bucket.get).not.toHaveBeenCalled();expect(bucket.list).not.toHaveBeenCalled();
});
it('統括フォームの正本と旧版の画像も確認する',async()=>{
 t.raw.exec("INSERT INTO forms(id,name,fields) VALUES('form','fixture','[]');INSERT INTO form_accounts(form_id,line_account_id) VALUES('form','shop')");
 t.raw.prepare('UPDATE forms SET layout=? WHERE id=?').run(JSON.stringify({image:key}),'form');
 await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
 t.raw.exec("UPDATE forms SET layout=NULL WHERE id='form'");
 t.raw.prepare("INSERT INTO form_versions(id,form_id,version_number,source_content_revision,name,fields,layout,save_to_metadata,status,published_at,created_at) VALUES('fv','form',999,999,'fixture','[]',?,0,'published','2030-01-01','2030-01-01')").run(JSON.stringify({image:key}));
 await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('壊れたDB正本のJSONを未使用にはしない',async()=>{
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','scan-a','template','fixture');INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('v','scan-a','template',1,'broken','fixture')");
 await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('検査・監査の記録は消さず、画像を使う正本には数えない',async()=>{
 t.raw.prepare("INSERT INTO audit_events(id,source_kind,source_id,tenant_id,category,actor_principal_id,actor_role,action,target_kind,target_id,result,after_json) VALUES('audit','worker','fixture','scan-a','business','system','system','media.upload','media','original','success',?)").run(JSON.stringify({key}));
 await scan();expect(t.raw.prepare('SELECT COUNT(*) n FROM audit_events').get()).toEqual({n:1});
});
it('バナー画像IDだけで参照するDBの定義も拾う',async()=>{
 t.raw.exec("INSERT INTO banner_projects(id,tenant_id,name) VALUES('p','scan-a','fixture');INSERT INTO banner_images(id,tenant_id,project_id,media_id,source,deleted_at) VALUES('banner-alias','scan-a','p','original','generated','2000-01-01');INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','scan-a','template','fixture');INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('v','scan-a','template',1,'{\"imageId\":\"banner-alias\"}','fixture')");
 await expect(scan()).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
