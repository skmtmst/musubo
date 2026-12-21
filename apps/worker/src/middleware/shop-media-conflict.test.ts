import {afterEach,beforeEach,expect,it} from 'vitest';
import {Hono} from 'hono';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {shopMediaConflictBoundary} from './shop-media-conflict.js';
import {unhandledWorkerError} from '../lib/unhandled-error.js';
import type {Env} from '../worker-env.js';
let t:SqliteD1;
beforeEach(()=>{t=createTestD1();t.raw.exec(`INSERT INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,state,tokens_json,keys_json,next_attempt_at,destructive_started)
 VALUES('job','account','tenant','media','media','media','g','deleting','["media/account/final/fixture.png"]','[]','2030-01-01',1);`);});
afterEach(()=>t.raw.close());
it.each(['throw','catch-500','catch-success'])('保存側が%sでも拒否は理由つき409になる',async mode=>{
 const app=new Hono<Env>();app.use('*',shopMediaConflictBoundary);app.onError(unhandledWorkerError);
 app.post('/api/save',async c=>{
  try{await c.env.DB.prepare("INSERT INTO staff(id,name,display_name,profile_image_url) VALUES('s','S','S','https://example.test/media/account/final/fixture.png')").run();}
  catch(e){if(mode==='throw')throw e;if(mode==='catch-500')return c.json({error:'wrapped'},500);}
  return c.json({success:true});
 });
 const response=await app.request('/api/save',{method:'POST'},{DB:t.db} as Env['Bindings']);
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({success:false,code:'SHOP_MEDIA_DELETING'});
 expect(t.raw.prepare("SELECT id FROM staff WHERE id='s'").get()).toBeUndefined();
});
it('batchでの拒否は先行する書込も巻き戻して409になる',async()=>{
 const app=new Hono<Env>();app.use('*',shopMediaConflictBoundary);app.onError(unhandledWorkerError);
 app.post('/api/save',async c=>{await c.env.DB.batch([
  c.env.DB.prepare("INSERT INTO staff(id,line_account_id,name,display_name) VALUES('safe','account','S','S')"),
  c.env.DB.prepare("UPDATE staff SET profile_image_url='https://example.test/media/account/final/fixture.png' WHERE id='safe'"),
 ]);return c.json({success:true});});
 expect((await app.request('/api/save',{method:'POST'},{DB:t.db} as Env['Bindings'])).status).toBe(409);
 expect(t.raw.prepare("SELECT id FROM staff WHERE id='safe'").get()).toBeUndefined();
});
