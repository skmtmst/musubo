import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {purgeInvocationBudget} from './hq-media-invocation.js';
import {createReferenceScan,referenceScanChunk,hqReferenceQueries} from './hq-media-reference-scan.js';
let t:SqliteD1,bucket:R2Bucket;
const context={jobId:'scan-job',tenantId:'cursor-tenant',mediaId:'original',keys:['private/hq-media/cursor-tenant/original.png'],identity:true};
beforeEach(()=>{
 t=createTestD1({foreignKeys:true});t.raw.exec("INSERT INTO tenants(id,name) VALUES('cursor-tenant','fixture');INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('original','image','fixture','image/png',1,'private/hq-media/cursor-tenant/original.png');INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('hqm-original','cursor-tenant','original','upload')");
 bucket={get:vi.fn(),list:vi.fn()} as unknown as R2Bucket;
});
afterEach(()=>t.raw.close());
it('限定した表の続きから別の起動で確認できる',async()=>{
 let scan=await createReferenceScan(t.db,context),chunks=0;
 while(scan.stage!=='ready'){
  const budget=purgeInvocationBudget(t.db,'free');scan=await referenceScanChunk(budget.db,bucket,context,scan);
  expect(budget.used).toBeLessThanOrEqual(20);chunks++;
 }
 expect(chunks).toBeGreaterThan(1);expect(chunks).toBeLessThan(10);expect(bucket.list).not.toHaveBeenCalled();
});
it('初期確認を終えた後の参照も、確定用SQLの再評価で検知する',async()=>{
 let scan=await createReferenceScan(t.db,context);while(scan.stage!=='ready')scan=await referenceScanChunk(t.db,bucket,context,scan);
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','cursor-tenant','template','fixture');INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('v','cursor-tenant','template',1,'{\"imageId\":\"original\"}','fixture')");
 const q=hqReferenceQueries(context,scan).find(q=>q.table==='hq_template_versions')!;
 expect(await t.db.prepare(q.sql).bind(...q.values).first()).toBeDefined();
});
