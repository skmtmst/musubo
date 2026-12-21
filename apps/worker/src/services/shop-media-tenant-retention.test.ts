import {expect,it,vi} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {processTenantDataPurge} from './tenant-data-purge.js';
it('退会期限後は複合キーの参照を消し、同じtokenを持つ別統括は残す',async()=>{
 const t=createTestD1({foreignKeys:true});
 try{
  for(const tenant of ['expired','other']){
   t.raw.prepare("INSERT INTO tenants(id,name,plan_status,retention_anchor_at,purge_requested_at) VALUES(?,?,'canceled',?,?)").run(tenant,tenant,tenant==='expired'?'2020-01-01':null,tenant==='expired'?'2020-01-01':null);
   t.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,tenant_id,channel_secret,channel_access_token) VALUES(?,?,?,?,'s','t')").run(tenant,tenant,tenant,tenant);
   t.raw.prepare("INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES(?,?,'image','fixture.png','image/png',1,?)").run(tenant,tenant,`media/${tenant}/final/fixture.png`);
   t.raw.prepare("INSERT INTO shop_media_publication_history VALUES(?,?,?,'published','2020-01-01')").run(`v-${tenant}`,tenant,`media/${tenant}/final/fixture.png`);
   t.raw.prepare("INSERT INTO shop_media_reference_tokens VALUES('shared-token',?,'key')").run(`v-${tenant}`);
   t.raw.prepare("INSERT INTO shop_media_trash VALUES(?,?,'g','2020-01-01',NULL)").run(tenant,tenant);
   t.raw.prepare("INSERT INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,state,tokens_json,keys_json,next_attempt_at) VALUES(?,?,?,?,'media',?,'g','pending','[]','[]','2020-01-01')").run(tenant,tenant,tenant,tenant,tenant);
  }
  const bucket={delete:vi.fn(async()=>{})} as unknown as R2Bucket;
  const result=await processTenantDataPurge({DB:t.db,IMAGES:bucket},{now:'2030-01-01T00:00:00Z'});
  expect(result.failedTenants).toBe(0);expect(result.completed).toBe(1);
  expect(t.raw.prepare("SELECT version_id FROM shop_media_reference_tokens WHERE token='shared-token'").all()).toEqual([{version_id:'v-other'}]);
  expect(t.raw.prepare('SELECT media_id FROM shop_media_trash').all()).toEqual([{media_id:'other'}]);
  expect(t.raw.prepare('SELECT id FROM shop_media_cleanup_jobs').all()).toEqual([{id:'other'}]);
  expect(t.raw.prepare("SELECT id FROM media WHERE id='expired'").get()).toBeUndefined();
  expect(t.raw.prepare("SELECT id FROM media WHERE id='other'").get()).toBeDefined();
  expect(bucket.delete).not.toHaveBeenCalledWith('media/other/final/fixture.png');
 }finally{t.raw.close();}
},30000);
