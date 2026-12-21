import {expect,it,vi} from 'vitest';
import {Hono} from 'hono';
import type {Env} from '../worker-env.js';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {trashShopMedia} from '../services/shop-media-trash.js';
import {discoverShopMediaCleanup} from '../services/shop-media-maintenance.js';
import {runShopMediaCleanup} from '../services/shop-media-cleanup.js';
vi.mock('../services/account-access.js',()=>({canAccessAllLineAccounts:async()=>true}));
import {get__api_media_7,get__api_media_id_8} from './contents-uploads-handlers.js';
it('完了したゴミ箱メディアは選択用・管理一覧・直接取得のAPIに出さない',async()=>{
 const t=createTestD1(),now=new Date('2030-06-01');try{
  t.raw.exec("INSERT INTO tenants(id,name) VALUES('tenant','T');INSERT INTO line_accounts(id,name,tenant_id,channel_id,channel_secret,channel_access_token) VALUES('account','A','tenant','c','s','t');INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES('removed','account','image','test.png','image/png',1,'media/account/final/test.png');INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,scan_status) VALUES('version','removed',1,'media/account/final/test.png','image/png',1,'verified');INSERT INTO shop_media_publication_history VALUES('version','removed','media/account/final/test.png','unpublished','2030-01-01')");
  await trashShopMedia(t.db,'removed','account',null,new Date('2030-01-01'));
  const id=await discoverShopMediaCleanup(t.db,now),bucket={delete:vi.fn(async()=>{})} as unknown as R2Bucket;
  let outcome='continued';for(let i=0;i<100&&outcome==='continued';i++)outcome=await runShopMediaCleanup(t.db,bucket,id!,now);
  expect(outcome).toBe('done');
  const app=new Hono<Env>();app.get('/api/media',get__api_media_7);app.get('/api/media/:id',get__api_media_id_8);
  const env={DB:t.db} as Env['Bindings'];
  for(const suffix of ['', '&archived=all','&archived=only']){
   const result=await app.request(`/api/media?accountId=account${suffix}`,{},env);
   expect(result.status).toBe(200);
   expect(await result.json()).toMatchObject({success:true,data:{items:[],total:0}});
  }
  expect((await app.request('/api/media/removed?accountId=account',{},env)).status).toBe(404);
 }finally{t.raw.close();}
});
