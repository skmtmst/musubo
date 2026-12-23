import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {enqueueHqMediaCleanup,runHqMediaCleanupJob} from './hq-media-cleanup.js';
import {runHqMediaMaintenance} from './hq-media-maintenance.js';
let t:SqliteD1,bucket:R2Bucket;
const now=new Date('2030-04-01'),key='private/hq-media/scoped/original.png';
beforeEach(()=>{
 t=createTestD1({foreignKeys:true});
 t.raw.exec("INSERT INTO tenants(id,name) VALUES('scoped','fixture');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('original','image','fixture','image/png',1,'private/hq-media/scoped/original.png');INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('hqm-original','scoped','original','upload');INSERT INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES('hqm-original','scoped','2030-01-01','manual')");
 bucket={delete:vi.fn(async()=>{}),head:vi.fn(async()=>null),get:vi.fn(async()=>null),list:vi.fn(async()=>({objects:[],truncated:false}))} as unknown as R2Bucket;
});
afterEach(()=>t.raw.close());
async function run(){
 const id=await enqueueHqMediaCleanup(t.db,{tenantId:'scoped',mediaId:'original',kind:'media',subjectId:'hqm-original',keys:[key]});
 for(let i=0;i<100;i++){const result=await runHqMediaCleanupJob(t.db,bucket,id,now);if(result!=='continued')return result;}
 throw new Error('not finished');
}
it('無関係な817の表・列追加で停止せず、R2の定義を読まない',async()=>{
 t.raw.exec('CREATE TABLE unrelated_future_table(id TEXT);ALTER TABLE hq_broadcast_runs ADD COLUMN unrelated_column TEXT;ALTER TABLE hq_template_versions ADD COLUMN unrelated_column TEXT');
 expect(await run()).toBe('done');expect(bucket.list).not.toHaveBeenCalled();expect(bucket.get).not.toHaveBeenCalled();
});
it('DBの正本の統括テンプレート旧版が原本を使えば保護する',async()=>{
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','scoped','template','fixture')");
 t.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('v','scoped','template',1,?,'fixture')").run(JSON.stringify({media:[{r2Key:key}]}));
 expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('公開台帳がなくてもpublic_urlがある原本は保護する',async()=>{
 t.raw.exec("UPDATE media SET public_url='https://example.test/existing' WHERE id='original'");expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('privateの保存途中の予約実体は発見後すぐには削除しない',async()=>{
 t.raw.exec("DELETE FROM hq_media_trash;INSERT INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at,last_error) VALUES('orphan','scoped','private/hq-media/scoped/orphan.png',10,'2000-01-01','PURGE_DEFERRED')");
 await runHqMediaMaintenance({DB:t.db,IMAGES:bucket},{now:new Date()});
 expect(t.raw.prepare("SELECT 1 FROM hq_media_cleanup_jobs WHERE kind='reservation'").get()).toBeDefined();expect(bucket.delete).not.toHaveBeenCalled();
});
it('コピーが原本と同じID/鍵なら配布受領票を除外しない',async()=>{
 t.raw.exec("INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('shop','scoped','channel','fixture','','');INSERT INTO hq_media_deliveries(hq_media_id,line_account_id,media_id) VALUES('hqm-original','shop','original')");
 expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('R2後にDBの正本の参照が増えたら確定せず通知へ',async()=>{
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','scoped','template','fixture')");
 vi.mocked(bucket.delete).mockImplementationOnce(async()=>{t.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('late','scoped','template',1,?,'fixture')").run(JSON.stringify({image:key}));});
 expect(await run()).not.toBe('done');expect(bucket.delete).toHaveBeenCalled();expect(t.raw.prepare('SELECT COUNT(*) n FROM hq_media_cleanup_alerts').get()).toEqual({n:1});
});

it('正本のR2 get/listは削除が正常完了する場合にも呼ばない',async()=>{
 expect(await run()).toBe('done');expect(bucket.list).not.toHaveBeenCalled();expect(bucket.get).not.toHaveBeenCalled();
});
it.each(['independent','broken-key'])('配布コピーが%sの場合を区別し、独立コピーは保持して原本だけ消す',async mode=>{
 const copyId='12345678-1234-4234-8234-123456789012',copyKey=mode==='independent'?'media/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png':'media/broken';
 t.raw.exec("INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('shop','scoped','channel','fixture','','')");
 t.raw.prepare("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES(?,'shop','image','fixture','image/png',1,?)").run(copyId,copyKey);
 t.raw.prepare("INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes) VALUES('copy-v',?,1,?,'image/png',1)").run(copyId,copyKey);
 t.raw.prepare("INSERT INTO hq_media_deliveries(hq_media_id,line_account_id,media_id) VALUES('hqm-original','shop',?)").run(copyId);
 expect(await run()).toBe(mode==='independent'?'done':'held');
 expect(t.raw.prepare('SELECT id FROM media WHERE id=?').get(copyId)).toBeDefined();
 expect(t.raw.prepare('SELECT media_id FROM hq_media_readonly_copies WHERE media_id=?').get(copyId)).toBeDefined();
 expect(bucket.delete).not.toHaveBeenCalledWith(copyKey);
});
it('削除中の原本への新しいDB定義の参照を同じ書き込みtransactionで拒否する',async()=>{
 const id=await enqueueHqMediaCleanup(t.db,{tenantId:'scoped',mediaId:'original',kind:'media',subjectId:'hqm-original',keys:[key]});
 t.raw.prepare("UPDATE hq_media_cleanup_jobs SET state='deleting',destructive_started=1,tokens_json=? WHERE id=?").run(JSON.stringify([key,'original','hqm-original']),id);
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','scoped','template','fixture')");
 expect(()=>t.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('blocked','scoped','template',1,?,'fixture')").run(JSON.stringify({image:key}))).toThrow('HQ_MEDIA_DELETING');
 t.raw.exec("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('allowed','scoped','template',1,'{}','fixture')");
});
it('参照fenceが未適用なら、表と列が存在していても削除しない',async()=>{
 const {referenceFenceName,referenceFenceColumns}=await import('./hq-media-reference-plan.js');
 const name=referenceFenceName('hq_template_versions',referenceFenceColumns.hq_template_versions,'insert');
 t.raw.exec(`DROP TRIGGER "${name}"`);expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('fenceを故意に外して参照を増やしても、最終確定batchで保護する',async()=>{
 const {referenceFenceName,referenceFenceColumns}=await import('./hq-media-reference-plan.js');
 const name=referenceFenceName('hq_template_versions',referenceFenceColumns.hq_template_versions,'insert');
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','scoped','template','fixture')");
 vi.mocked(bucket.delete).mockImplementationOnce(async()=>{
  t.raw.exec(`DROP TRIGGER "${name}"`);
  t.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('late-unfenced','scoped','template',1,?,'fixture')").run(JSON.stringify({image:key}));
 });
 expect(await run()).not.toBe('done');expect(t.raw.prepare("SELECT id FROM media WHERE id='original'").get()).toBeDefined();
 expect(t.raw.prepare('SELECT COUNT(*) n FROM hq_media_cleanup_alerts').get()).toEqual({n:1});
});
it('旧版の作成日時を解釈できなければ90日経過と見なさず原本も保護する',async()=>{
 t.raw.exec("INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,created_at) VALUES('unknown-age','original',2,'private/hq-media/scoped/unknown-age.png','image/png',1,'invalid-date')");
 expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
