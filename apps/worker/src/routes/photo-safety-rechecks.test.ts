import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, insertFriend } from '../test-utils/d1-sqlite.js';
import { photoSafetyRechecks } from './photo-safety-rechecks.js';
import { markFileScanPendingRetry, markFileScanClean, markFileScanQuarantined } from '../services/file-scan.js';
import { images } from './images.js';
import { processDueFileScans } from './file-scan.js';
import type { Env } from '../worker-env.js';
import { stripImageMetadata } from '../features/media/media-metadata/index.js';

vi.mock('../services/account-access.js', () => ({canAccessAllLineAccounts: async (_db:unknown,_staff:unknown,ids:string[]) => ids.every(id => id === 'a')}));
const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
beforeEach(()=>vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({verdict:'clean'})))));
afterEach(()=>vi.unstubAllGlobals());
async function setup(role='owner', permissions:string[] = [], external=true, readOnly=false, photoBytes:Uint8Array=bytes) {
 const d = createTestD1();
 d.raw.exec("INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret) VALUES ('a','a','a','x','x')");
 insertFriend(d.raw,'f',{line_account_id:'a'});
 d.raw.exec("INSERT INTO nen_pet_profiles (id,friend_id,name,animal_type,created_at,updated_at) VALUES ('p','f','pet','dog','2026','2026')");
 const hash = Buffer.from(await crypto.subtle.digest('SHA-256',photoBytes as unknown as BufferSource)).toString('hex');
 const original='nen-photo-originals/f/x.png', derivative='nen-photo-public/f/x.png';
 d.raw.prepare(`INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,review_image_url,public_image_url,content_type,content_hash,created_at,updated_at) VALUES ('x','f','p','a',?,'https://x/images/nen-photo-public/f/x.png','https://x/images/nen-photo-public/f/x.png','https://x/images/nen-photo-public/f/x.png','image/png',?,'2026','2026')`).run(original,hash);
 d.raw.exec("INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status,updated_at) VALUES('x','a','pending','2026')");
 const content = new Map([[original,photoBytes],[derivative,stripImageMetadata(photoBytes,'image/png')]]); let version='v1'; let reviewVersion:string|null=null; let fail=false;
 const store={ get: async (key:string, opts?:{onlyIf?:{etagMatches?:string}}) => {if(fail) throw Error('storage unavailable'); const data=content.get(key),etag=key===original ? version : reviewVersion ?? version; if (!data || (opts?.onlyIf?.etagMatches && opts.onlyIf.etagMatches!==etag)) return null; return {etag,size:data.length,arrayBuffer:async()=>data.slice().buffer,body:new ReadableStream(),httpMetadata:{contentType:'image/png'}};}, head: async (key:string)=>content.has(key)?{etag:version}:null };
 const env={DB:d.db,IMAGES:store,FILE_SCAN_ALLOWED_PAIRS:'scan.example.com=FILE_SCAN_SECRET_PRIMARY',FILE_SCAN_SECRET_PRIMARY:'test-only-token-long'};
 let staffId='u';
 const app=new Hono(); app.use('*', async(c,next)=>{c.set('staff' as never,{id:staffId,role,readOnly,permissionKeys:permissions} as never); c.env=env as never; await next();}); app.route('/',photoSafetyRechecks); app.route('/',images);
 const post=(path:string,body:object)=>{
  if (external && path.endsWith('/recheck') && !d.raw.prepare("SELECT 1 FROM file_scan_configs WHERE line_account_id='a'").get()) d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  return app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 };
 const preview=(revision:number)=>app.request(`/api/nen-members/photos/x/safety/preview?accountId=a&revision=${revision}`);
 return {d,app,post,preview,env,asActor:(id:string)=>{staffId=id;},change:()=>{version='v2';},changeReview:()=>{reviewVersion='v2';}, fail:()=>{fail=true;}};
}
describe('photo safety',()=>{
 it.each([undefined,'','short'])('never sends an image when the scanner secret is invalid: %s',async token=>{
  const t=await setup();
  t.env.FILE_SCAN_SECRET_PRIMARY=token as string;
  const fetchMock=vi.mocked(fetch); fetchMock.mockClear();
  try {
   expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(409);
   expect(fetchMock).not.toHaveBeenCalled();
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'pending'});
  } finally { t.d.raw.close(); }
 });
 it('keeps revision zero and builtin-clean photos blocked when the scanner is unavailable',async()=>{
  const t=await setup('owner',[],false);
  t.d.raw.exec("DELETE FROM photo_safety_rechecks WHERE photo_id='x'; INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES('builtin','a','photo','x','x.png','image/png',1,'clean')");
  try {
   const history=await (await t.app.request('/api/nen-members/photos/x/safety/history?accountId=a')).json() as {data:{revision:number}};
   expect(history.data.revision).toBe(0);
   const queue=await (await t.app.request('/api/nen-members/photos/safety?accountId=a')).json() as {data:{items:Array<{id:string;revision:number}>}};
   expect(queue.data.items).toContainEqual(expect.objectContaining({id:'x',revision:0}));
   expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:0})).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'pending'});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally {t.d.raw.close();}
 });
 it('never reaches ready when the external scanner is not configured',async()=>{
  const t=await setup('owner',[],false);
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(409);
  expect(t.d.raw.prepare("SELECT status FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'pending'});
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  t.d.raw.close();
 });
 it.each(['failed','unknown'])('keeps the photo pending when the external result is %s',async failure=>{
  const t=await setup();
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>failure==='failed' ? new Response('',{status:503}) : new Response(JSON.stringify({verdict:'unknown'})));
  try {
   expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'pending'});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally {fetchMock.mockRestore();t.d.raw.close();}
 });
 it('sends the complete review image to the external scanner even when larger than 256 KiB',async()=>{
  const chunk=Buffer.alloc(270_000+12,65);
  chunk.writeUInt32BE(270_000,0);chunk.write('IDAT',4,'ascii');chunk.writeUInt32BE(0,chunk.length-4);
  const large=Uint8Array.from(Buffer.concat([Buffer.from(bytes.subarray(0,bytes.length-12)),chunk,Buffer.from(bytes.subarray(bytes.length-12))]));
  const t=await setup('owner',[],true,false,large);
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,init)=>{
   expect(init?.body).toEqual(stripImageMetadata(large,'image/png'));
   return new Response(JSON.stringify({verdict:'clean'}));
  });
  try { expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200); }
  finally {fetchMock.mockRestore();t.d.raw.close();}
 });
 it('sends the derived image without original text metadata to the external scanner',async()=>{
  const text=Buffer.from('private-location'); const chunk=Buffer.alloc(text.length+12);
  chunk.writeUInt32BE(text.length,0);chunk.write('tEXt',4,'ascii');text.copy(chunk,8);
  const original=Uint8Array.from(Buffer.concat([Buffer.from(bytes.subarray(0,bytes.length-12)),chunk,Buffer.from(bytes.subarray(bytes.length-12))]));
  const t=await setup('owner',[],true,false,original);
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,init)=>{
   expect(Buffer.from(init?.body as Uint8Array).includes(text)).toBe(false);
   return new Response(JSON.stringify({verdict:'clean'}));
  });
  try {expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200);}
  finally {fetchMock.mockRestore();t.d.raw.close();}
 });
 it('does not preview or approve a legacy ready state without proof of authenticated external scanning',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   t.d.raw.exec("DELETE FROM photo_safety_recheck_events WHERE action='external_ready_v1'");
   expect((await t.preview(2)).status).toBe(409);
   const history=await (await t.app.request(path+'history?accountId=a')).json() as {data:{previewAvailable:boolean}};
   expect(history.data.previewAvailable).toBe(false);
   expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  } finally {t.d.raw.close();}
 });
 it('rolls back approval when recording external evidence fails',async()=>{
  const t=await setup();const path='/api/nen-members/photos/x/safety/';
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect((await t.preview(2)).status).toBe(200);
   t.d.raw.exec("CREATE TRIGGER deny_external_proof BEFORE INSERT ON photo_safety_recheck_events WHEN NEW.action='external_clean_v1' BEGIN SELECT RAISE(ABORT,'proof unavailable'); END");
   const decision=await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'});
   expect(decision.status).toBe(409);expect((await decision.json() as {code:string}).code).toBe('PHOTO_EVIDENCE_RECORD_FAILED');
   expect(t.d.raw.prepare("SELECT status,revision FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'ready',revision:2});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
   t.d.raw.exec('DROP TRIGGER deny_external_proof');
   expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  } finally {t.d.raw.close();}
 });
 it('permits a new external check and human approval with two released scan records',async()=>{
  const t=await setup();const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES('clean1','a','photo','x','x.png','image/png',1,'clean'),('clean2','a','photo','x','x.png','image/png',1,'clean')");
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect((await t.preview(2)).status).toBe(200);
   expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(200);
  } finally {t.d.raw.close();}
 });
 it('approves using the pending scan identity even when an older clean record sorts first',async()=>{
  const t=await setup();const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES('a-clean','a','photo','x','x.png','image/png',1,'clean'),('z-pending','a','photo','x','x.png','image/png',1,'pending')");
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect((await t.preview(2)).status).toBe(200);
   expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
   expect(t.d.raw.prepare("SELECT scan_id FROM photo_safety_recheck_events WHERE action='external_clean_v1'").get()).toEqual({scan_id:'z-pending'});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(200);
  } finally {t.d.raw.close();}
 });
 it('requires the same actor to preview the same revision before approval',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.preview(1)).status).toBe(409);
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  const history=await (await t.app.request(path+'history?accountId=a')).json() as {data:{previewAvailable:boolean}};
  expect(history.data.previewAvailable).toBe(true);
  t.d.raw.exec("UPDATE photo_safety_rechecks SET original_etag=NULL WHERE photo_id='x'");
  const incomplete=await (await t.app.request(path+'history?accountId=a')).json() as {data:{previewAvailable:boolean}};
  expect(incomplete.data.previewAvailable).toBe(false);
  t.d.raw.exec("UPDATE photo_safety_rechecks SET original_etag='v1' WHERE photo_id='x'");
  expect((await t.preview(1)).status).toBe(409);
  expect((await t.app.request(path+'preview?accountId=other&revision=2')).status).toBe(403);
  const response=await t.preview(2);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('content-type')).toBe('image/png');
  expect(response.headers.get('location')).toBeNull();
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(stripImageMetadata(bytes,'image/png'));
  expect(t.d.raw.prepare("SELECT actor_id,action,revision,review_etag FROM photo_safety_recheck_events WHERE action='preview'").get()).toEqual({actor_id:'u',action:'preview',revision:2,review_etag:'v1'});
  t.asActor('other-admin');
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  t.asActor('u');
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  t.d.raw.close();
 });
 it('rejects approval without a preview before locking or contacting storage or scanner',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  const get=vi.spyOn(t.env.IMAGES,'get'),head=vi.spyOn(t.env.IMAGES,'head');
  const scanner=vi.mocked(globalThis.fetch); scanner.mockClear();
  const prepare=vi.spyOn(t.d.db,'prepare');
  try {
   expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
   expect(get).not.toHaveBeenCalled(); expect(head).not.toHaveBeenCalled(); expect(scanner).not.toHaveBeenCalled();
   expect(prepare.mock.calls.some(([sql])=>sql.includes('SET lock_token=?'))).toBe(false);
   expect(t.d.raw.prepare("SELECT lock_token,status FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({lock_token:null,status:'ready'});
  } finally {prepare.mockRestore();get.mockRestore();head.mockRestore();t.d.raw.close();}
 });
 it('does not treat an unsuccessful preview as loaded even during a concurrent change',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  const batch=t.d.db.batch.bind(t.d.db);
  const spy=vi.spyOn(t.d.db,'batch').mockImplementationOnce(async statements=>{
   t.d.raw.exec("UPDATE photo_safety_recheck_events SET outcome='failed' WHERE action='preview'");
   return batch(statements);
  });
  try {
   expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'ready'});
  } finally {spy.mockRestore();t.d.raw.close();}
 });
 it('accepts only one of two simultaneous approvals',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  const responses=await Promise.all([t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'}),t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})]);
  expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
  expect(t.d.raw.prepare("SELECT COUNT(*) AS n FROM photo_safety_recheck_events WHERE action='decision' AND outcome='approved'").get()).toEqual({n:1});
  t.d.raw.close();
 });
 it('refuses preview when the original etag changes',async()=>{
  const t=await setup();
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200);
  t.change();
  expect((await t.preview(2)).status).toBe(409);
  expect(t.d.raw.prepare("SELECT COUNT(*) AS n FROM photo_safety_recheck_events WHERE action='preview'").get()).toEqual({n:0});
  t.d.raw.close();
 });
 it('does not preview if the object etag changed or the user lacks permission',async()=>{
  const t=await setup();
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200);
  t.changeReview(); expect((await t.preview(2)).status).toBe(409);
  expect(t.d.raw.prepare("SELECT COUNT(*) AS n FROM photo_safety_recheck_events WHERE action='preview'").get()).toEqual({n:0});
  t.d.raw.close();
  const staff=await setup('staff',['photo.publication.manage']);
  expect((await staff.preview(2)).status).toBe(403); staff.d.raw.close();
  const viewer=await setup('admin',[],true,true);
  expect((await viewer.preview(2)).status).toBe(403); viewer.d.raw.close();
 });
 it('fails closed if image bytes or the audit record cannot be read or saved',async()=>{
  const t=await setup();
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200);
  const originalGet=t.env.IMAGES.get.bind(t.env.IMAGES);
  const read=vi.spyOn(t.env.IMAGES,'get').mockImplementation(async(...args)=>{
   const object=await originalGet(...args);
   return object ? {...object,arrayBuffer:async()=>{throw new Error('read failed');}} : null;
  });
  expect((await t.preview(2)).status).toBe(409); read.mockRestore();
  const prepare=t.d.db.prepare.bind(t.d.db);
  const audit=vi.spyOn(t.d.db,'prepare').mockImplementation(sql=>{
   const statement=prepare(sql);
   if (!sql.includes("'preview','loaded'")) return statement;
   return {bind:()=>({run:async()=>{throw new Error('D1 unavailable');}})} as never;
  });
  expect((await t.preview(2)).status).toBe(409); audit.mockRestore();
  expect(t.d.raw.prepare("SELECT COUNT(*) AS n FROM photo_safety_recheck_events WHERE action='preview'").get()).toEqual({n:0});
  expect((await t.post('/api/nen-members/photos/x/safety/decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  t.d.raw.close();
 });
 it('requires a fresh preview after rechecking creates a new revision',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'recheck',{accountId:'a',revision:2})).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:3,decision:'approved'})).status).toBe(409);
  expect((await t.preview(3)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:3,decision:'approved'})).status).toBe(200);
  t.d.raw.close();
 });
 it('lists recovery and missing records in priority order without storage data',async()=>{
  const t=await setup('admin');
  t.d.raw.exec(`INSERT INTO line_accounts (id,channel_id,name,channel_access_token,channel_secret) VALUES ('b','b','b','x','x');
   UPDATE photo_safety_rechecks SET status='ready',lock_token='secret-lock',lock_actor_id='u',lock_acquired_at='2026' WHERE photo_id='x';
   INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES ('missing','f','p','a','secret-key','https://secret.example/image','image/png','2025','2025'),('clean','f','p','a','secret-key2','https://secret.example/image2','image/png','2024','2024'),('other-account','f','p','b','secret-key3','https://secret.example/image3','image/png','2027','2027');
   INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('clean-scan','a','photo','clean','p.png','image/png',1,'clean');`);
  const res=await t.app.request('/api/nen-members/photos/safety?accountId=a&limit=2');
  expect(res.status).toBe(200);
  const body=await res.json() as {data:{items:Array<{id:string;status:string;revision:number;checking:boolean;checkingBy:string|null}>;limit:number;offset:number}};
  expect(body.data.items).toMatchObject([{id:'x',status:'ready',revision:1,checking:true,checkingBy:'u'},{id:'missing',status:'missing',revision:0,checking:false}]);
  expect(body.data).toMatchObject({limit:2,offset:0});
  expect(JSON.stringify(body)).not.toMatch(/secret|r2_key|image_url|https:/);
  const next=await (await t.app.request('/api/nen-members/photos/safety?accountId=a&limit=1&offset=1')).json() as {data:{items:Array<{id:string}>}};
  expect(next.data.items.map(x=>x.id)).toEqual(['missing']);
  expect((await t.app.request('/api/nen-members/photos/safety?accountId=a&limit=no')).status).toBe(400);
  expect((await t.app.request('/api/nen-members/photos/safety?accountId=a&limit=0')).status).toBe(400);
  expect((await t.app.request('/api/nen-members/photos/safety?accountId=a&limit=101')).status).toBe(400);
  const emptyLimit=await (await t.app.request('/api/nen-members/photos/safety?accountId=a&limit=')).json() as {data:{limit:number}};
  expect(emptyLimit.data.limit).toBe(50);
  t.d.raw.close();
 });
 it('places approved photos after photos needing attention',async()=>{
  const t=await setup();
  t.d.raw.exec(`UPDATE photo_safety_rechecks SET status='approved' WHERE photo_id='x';
    INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES('urgent','f','p','a','k','u','image/png','2025','2025');
    INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status,updated_at) VALUES('urgent','a','ready','2026');`);
  const body=await (await t.app.request('/api/nen-members/photos/safety?accountId=a')).json() as {data:{items:Array<{id:string;status:string}>}};
  expect(body.data.items).toMatchObject([{id:'urgent',status:'ready'},{id:'x',status:'approved'}]);
  t.d.raw.close();
 });
 it('uses an account-scoped scan index and joins pet data after selecting the page',async()=>{
  const t=await setup(); let query='';
  const prepare=t.d.db.prepare.bind(t.d.db);
  const spy=vi.spyOn(t.d.db,'prepare').mockImplementation(sql=>{if(sql.includes('WITH scan_summary')) query=sql;return prepare(sql);});
  try {
   expect((await t.app.request('/api/nen-members/photos/safety?accountId=a')).status).toBe(200);
   const plan=t.d.raw.prepare(`EXPLAIN QUERY PLAN ${query}`).all('a','a',50,0) as Array<{detail:string}>;
   const details=plan.map(row=>row.detail);
   expect(details.join('\n')).toMatch(/SEARCH media_file_scans USING INDEX idx_media_file_scans_account_subject \(line_account_id=\? AND subject_kind=\?\)/);
   const materialize=details.findIndex(detail=>detail.includes('MATERIALIZE page'));
   const scanPage=details.findIndex(detail=>detail.includes('SCAN page'));
   const joinFriend=details.findIndex(detail=>detail.includes('SEARCH f '));
   const joinPet=details.findIndex(detail=>detail.includes('SEARCH pet '));
   expect(materialize).toBeGreaterThanOrEqual(0);
   expect(scanPage).toBeGreaterThan(materialize);
   expect(joinFriend).toBeGreaterThan(scanPage);
   expect(joinPet).toBeGreaterThan(scanPage);
  } finally { spy.mockRestore();t.d.raw.close(); }
 });
 it('denies safety listing to staff and other accounts',async()=>{
  const staff=await setup('staff',['photo.publication.manage']);
  expect((await staff.app.request('/api/nen-members/photos/safety?accountId=a')).status).toBe(403);
  staff.d.raw.close();
  const admin=await setup('admin');
  expect((await admin.app.request('/api/nen-members/photos/safety?accountId=other')).status).toBe(403);
  admin.d.raw.close();
 });
 it('includes mixed, pending, blocked and builtin-only clean scans',async()=>{
  const t=await setup();
  t.d.raw.exec(`DELETE FROM photo_safety_rechecks WHERE photo_id='x';
   INSERT INTO nen_photo_submissions(id,friend_id,pet_id,line_account_id,r2_key,image_url,content_type,created_at,updated_at) VALUES ('one-clean','f','p','a','p1','u1','image/png','2026','2026'),('pending-only','f','p','a','p2','u2','image/png','2026','2026'),('blocked-only','f','p','a','p3','u3','image/png','2026','2026');
   INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('s1','a','photo','x','a.png','image/png',1,'clean'),('s2','a','photo','x','b.png','image/png',1,'pending'),('s3','a','photo','one-clean','c.png','image/png',1,'clean'),('s4','a','photo','pending-only','d.png','image/png',1,'pending'),('s5','a','photo','blocked-only','e.png','image/png',1,'quarantined');`);
  const body=await (await t.app.request('/api/nen-members/photos/safety?accountId=a')).json() as {data:{items:Array<{id:string;status:string;scanCounts:{total:number;pending:number;blocked:number}}>}};
  expect(body.data.items.map(item=>item.id).sort()).toEqual(['blocked-only','one-clean','pending-only','x']);
  expect(body.data.items.find(item=>item.id==='x')).toMatchObject({status:'missing',scanCounts:{total:2,pending:1}});
  expect(body.data.items.find(item=>item.id==='blocked-only')).toMatchObject({scanStatus:'quarantined',scanCounts:{blocked:1}});
  t.d.raw.close();
 });
 it('does not expose a pet name if the photo and pet have different owners',async()=>{
  const t=await setup();
  insertFriend(t.d.raw,'f2',{line_account_id:'a'});
  t.d.raw.exec("INSERT INTO nen_pet_profiles(id,friend_id,name,animal_type,created_at,updated_at) VALUES('p2','f2','other-pet','dog','2026','2026'); UPDATE nen_photo_submissions SET pet_id='p2' WHERE id='x'");
  const body=await (await t.app.request('/api/nen-members/photos/safety?accountId=a')).json() as {data:{items:Array<{petName:string|null}>}};
  expect(body.data.items[0].petName).toBeNull();
  t.d.raw.close();
 });
 it('keeps rechecked photos blocked until a human decides; changed version is blocked',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('auto','a','photo','x','x.png','image/png',1,'clean')");
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  t.change(); expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  expect((await t.post(path+'recheck',{accountId:'a',revision:2})).status).toBe(200); t.d.raw.close();
 });
 it('records the decision and only then returns the pinned image',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(200);
  const history=await (await t.app.request(path+'history?accountId=a')).json() as {data:{events:unknown[]}};
  expect(history.data.events).toHaveLength(3);
  expect(t.d.raw.prepare("SELECT status,released_by FROM media_file_scans WHERE subject_kind='photo' AND subject_id='x'").get()).toEqual({status:'clean',released_by:'u'});
  expect((await t.post(path+'recheck',{accountId:'a',revision:3})).status).toBe(409);
  const oldHash = (t.d.raw.prepare("SELECT content_hash FROM nen_photo_submissions WHERE id='x'").get() as {content_hash:string}).content_hash;
  t.d.raw.exec("UPDATE nen_photo_submissions SET content_hash='changed' WHERE id='x'");
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  t.d.raw.prepare("UPDATE nen_photo_submissions SET content_hash=? WHERE id='x'").run(oldHash);
  t.d.raw.exec("UPDATE nen_photo_submissions SET public_r2_key='changed' WHERE id='x'");
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  t.d.raw.exec("UPDATE nen_photo_submissions SET public_r2_key='nen-photo-public/f/x.png' WHERE id='x'");
  t.change(); expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409); t.d.raw.close();
 });
 it('only reopens an approval when the operator explicitly gives a reason',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  expect((await t.post(path+'recheck',{accountId:'a',revision:3,reopen:true})).status).toBe(409);
  expect((await t.post(path+'recheck',{accountId:'a',revision:3,reopen:true,reason:'changed evidence'})).status).toBe(200);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  expect(t.d.raw.prepare("SELECT reason FROM photo_safety_recheck_events WHERE revision=4").get()).toEqual({reason:'changed evidence'}); t.d.raw.close();
 });
 it('keeps a later quarantined scan from being bypassed',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('s','a','photo','x','x.png','image/png',1,'quarantined')");
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409); t.d.raw.close();
 });
 it('retains safety history after the photo is deleted',async()=>{
  const t=await setup();
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200);
  t.d.raw.pragma('foreign_keys = ON');
  t.d.raw.exec("DELETE FROM nen_photo_submissions WHERE id='x'");
  expect(t.d.raw.prepare('SELECT photo_id,photo_id_history FROM photo_safety_recheck_events').get()).toEqual({photo_id:null,photo_id_history:'x'}); t.d.raw.close();
 });
 it('starts a recovery for a photo whose scan record was never created',async()=>{
  const t=await setup(); t.d.raw.exec("DELETE FROM photo_safety_rechecks WHERE photo_id='x'");
  const result=await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:0});
  expect(result.status).toBe(200);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  expect(t.d.raw.prepare('SELECT COUNT(*) AS n FROM photo_safety_recheck_events').get()).toEqual({n:3});
  expect(t.d.raw.prepare("SELECT outcome FROM photo_safety_recheck_events WHERE action='external_ready_v1'").get()).toEqual({outcome:'clean'}); t.d.raw.close();
 });
 it('does not allow a duplicate revision zero request',async()=>{
  const t=await setup(); t.d.raw.exec("DELETE FROM photo_safety_rechecks WHERE photo_id='x'");
  const path='/api/nen-members/photos/x/safety/recheck';
  expect((await t.post(path,{accountId:'a',revision:0})).status).toBe(200);
  expect((await t.post(path,{accountId:'a',revision:0})).status).toBe(409);
  t.d.raw.close();
 });
 it('can reject and close a pending scan even if storage is unavailable',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('pending','a','photo','x','x.png','image/png',1,'pending')");
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  t.fail();
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'rejected'})).status).toBe(200);
  expect(t.d.raw.prepare("SELECT status,reason_code,scanned_at IS NOT NULL AS recorded FROM media_file_scans WHERE id='pending'").get()).toEqual({status:'rejected',reason_code:'photo_safety_rejected',recorded:1});
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  t.d.raw.close();
 });
 it.each(['approved','rejected'])('does not %s a pending scan while its deletion is locked',async decision=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('pending','a','photo','x','x.png','image/png',1,'pending')");
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  t.d.raw.exec("INSERT INTO operation_audit(id,target_kind,target_id,action,actor_id,detail_json) VALUES ('file-scan-delete:scan:pending','file_deletion_lock','pending','deleting','u','{}')");
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision})).status).toBe(409);
  expect(t.d.raw.prepare("SELECT status FROM media_file_scans WHERE id='pending'").get()).toEqual({status:'pending'});
  t.d.raw.close();
 });
 it('rejects approval after the stored original key changes',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  t.d.raw.exec("UPDATE nen_photo_submissions SET r2_key='different' WHERE id='x'");
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  t.d.raw.close();
 });
 it.each(['r2_key','review_r2_key','public_r2_key','content_hash'])('rejects approval when %s changes during the final check',async column=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  const batch=t.d.db.batch.bind(t.d.db);
  const spy=vi.spyOn(t.d.db,'batch').mockImplementationOnce(async statements=>{
   t.d.raw.prepare(`UPDATE nen_photo_submissions SET ${column}=? WHERE id='x'`).run('changed');
   return batch(statements);
  });
  try { expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409); }
  finally { spy.mockRestore(); t.d.raw.close(); }
 });
 it('resolves an unchanged pending scan only after the human approval',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('pending','a','photo','x','x.png','image/png',1,'pending')");
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect(t.d.raw.prepare("SELECT status FROM media_file_scans WHERE id='pending'").get()).toEqual({status:'pending'});
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  expect(t.d.raw.prepare("SELECT status,released_by FROM media_file_scans WHERE id='pending'").get()).toEqual({status:'clean',released_by:'u'});
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(200); t.d.raw.close();
 });
 it('blocks approval when a new pending scan appears after rechecking',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('new','a','photo','x','x.png','image/png',1,'pending')");
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409); t.d.raw.close();
 });
 it('releases the lock when the scan changes during a clean recheck',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY'); INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('pending','a','photo','x','x.png','image/png',1,'pending')");
  let release!:()=>void, started!:()=>void, calls=0;
  const waiting=new Promise<void>(resolve=>{release=resolve;}); const entered=new Promise<void>(resolve=>{started=resolve;});
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{ if (++calls===1) { started(); await waiting; } return new Response(JSON.stringify({verdict:'clean'})); });
  try {
   const first=t.post(path+'recheck',{accountId:'a',revision:1}); await entered;
   t.d.raw.exec("UPDATE media_file_scans SET confirmation_revision=confirmation_revision+1 WHERE id='pending'"); release();
   expect((await first).status).toBe(409);
   expect(t.d.raw.prepare("SELECT lock_token FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({lock_token:null});
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  } finally { release(); fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('does not approve if the pending scan changed after rechecking',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('pending','a','photo','x','x.png','image/png',1,'pending')");
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  t.d.raw.exec("UPDATE media_file_scans SET confirmation_revision=confirmation_revision+1 WHERE id='pending'");
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
  expect(t.d.raw.prepare("SELECT status FROM media_file_scans WHERE id='pending'").get()).toEqual({status:'pending'});
  expect(t.d.raw.prepare("SELECT status,revision FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'ready',revision:2}); t.d.raw.close();
 });
 it('keeps an approval when an earlier cron request fails later',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY'); INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('pending','a','photo','x','x.png','image/png',1,'pending')");
  let release!:()=>void, started!:()=>void, calls=0;
  const waiting=new Promise<void>(resolve=>{release=resolve;});
  const entered=new Promise<void>(resolve=>{started=resolve;});
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{
   if (++calls===2) { started(); await waiting; return new Response('',{status:503}); }
   return new Response(JSON.stringify({verdict:'clean'}),{headers:{'content-type':'application/json'}});
  });
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   const cron=processDueFileScans(t.env as unknown as Env['Bindings']);
   await entered;
   expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
   release(); await cron;
   expect(t.d.raw.prepare("SELECT status FROM media_file_scans WHERE id='pending'").get()).toEqual({status:'clean'});
  } finally { release(); fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('does not let a stale background result overwrite a human approval',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('pending','a','photo','x','x.png','image/png',1,'pending')");
  expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  await markFileScanPendingRetry(t.d.db,'pending',0,undefined,1);
  expect(await markFileScanClean(t.d.db,'pending',1)).toBe(false);
  expect(await markFileScanQuarantined(t.d.db,'pending','external_flagged','flag',1)).toBe(false);
  expect(t.d.raw.prepare("SELECT status FROM media_file_scans WHERE id='pending'").get()).toEqual({status:'clean'}); t.d.raw.close();
 });
 it('quarantines an interrupted check only after the safety margin',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("UPDATE nen_photo_submissions SET image_byte_size=13 WHERE id='x'; UPDATE photo_safety_rechecks SET lock_token='old',lock_actor_id='original',lock_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE photo_id='x'");
  expect((await t.post(path+'interrupt',{accountId:'a',revision:1,reason:'interrupted'})).status).toBe(409);
  t.d.raw.exec("UPDATE photo_safety_rechecks SET lock_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 minutes') WHERE photo_id='x'");
  expect((await t.post(path+'interrupt',{accountId:'a',revision:1,reason:'interrupted'})).status).toBe(200);
  expect(t.d.raw.prepare("SELECT status,lock_token FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'rejected',lock_token:null});
  expect(t.d.raw.prepare("SELECT status,reason_code,size_bytes FROM media_file_scans WHERE subject_id='x'").get()).toEqual({status:'quarantined',reason_code:'check_interrupted',size_bytes:13});
  expect(t.d.raw.prepare("SELECT action,reason,interrupted_actor_id FROM photo_safety_recheck_events WHERE photo_id='x'").get()).toEqual({action:'interrupt',reason:'interrupted',interrupted_actor_id:'original'});
  t.d.raw.exec("UPDATE media_file_scans SET status='clean',released_at='2026' WHERE subject_id='x'");
  expect((await t.post(path+'recheck',{accountId:'a',revision:2,reopen:true,reason:'reviewed'})).status).toBe(200);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409); t.d.raw.close();
 });
 it('does not let an interrupted operation publish after takeover',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let release!:()=>void, started!:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve;}); const entered=new Promise<void>(resolve=>{started=resolve;});
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{started(); await waiting; return new Response(JSON.stringify({verdict:'clean'}));});
  try {
   const first=t.post(path+'recheck',{accountId:'a',revision:1}); await entered;
   t.d.raw.exec("UPDATE photo_safety_rechecks SET lock_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 minutes') WHERE photo_id='x'");
   expect((await t.post(path+'interrupt',{accountId:'a',revision:1,reason:'interrupted'})).status).toBe(200);
   release(); expect((await first).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'rejected'});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally { release(); fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('keeps a late external finding quarantined after takeover',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let release!:()=>void, started!:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve;}); const entered=new Promise<void>(resolve=>{started=resolve;});
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{started(); await waiting; return new Response(JSON.stringify({verdict:'quarantined'}));});
  try {
   const first=t.post(path+'recheck',{accountId:'a',revision:1}); await entered;
   t.d.raw.exec("UPDATE photo_safety_rechecks SET lock_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 minutes') WHERE photo_id='x'");
   expect((await t.post(path+'interrupt',{accountId:'a',revision:1,reason:'interrupted'})).status).toBe(200);
   release(); expect((await first).status).toBe(409);
   expect(t.d.raw.prepare("SELECT COUNT(*) AS n FROM media_file_scans WHERE subject_id='x' AND status='quarantined'").get()).toEqual({n:2});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally { release(); fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('rolls back an interrupted-check takeover if the audit cannot be written',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("UPDATE photo_safety_rechecks SET lock_token='old',lock_actor_id='original',lock_acquired_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 minutes') WHERE photo_id='x'; CREATE TRIGGER deny_interrupt_audit BEFORE INSERT ON photo_safety_recheck_events BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;");
  expect((await t.post(path+'interrupt',{accountId:'a',revision:1,reason:'interrupted'})).status).toBe(409);
  expect(t.d.raw.prepare("SELECT status,lock_token FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'pending',lock_token:'old'});
  expect(t.d.raw.prepare("SELECT COUNT(*) AS n FROM media_file_scans WHERE subject_id='x'").get()).toEqual({n:0}); t.d.raw.close();
 });
 it('denies users without permission',async()=>{
  const t=await setup('staff');
  expect((await t.post('/api/nen-members/photos/x/safety/decision',{accountId:'a',revision:1,decision:'approved'})).status).toBe(403);
  expect((await t.post('/api/nen-members/photos/x/safety/interrupt',{accountId:'a',revision:1,reason:'test'})).status).toBe(403); t.d.raw.close();
 });
 it('allows only an owner or an administrator',async()=>{
  const admin=await setup('admin');
  expect((await admin.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200); admin.d.raw.close();
  const staff=await setup('staff',['photo.publication.manage']);
  expect((await staff.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(403); staff.d.raw.close();
 });
 it('denies another account',async()=>{
  const t=await setup('admin');
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'other',revision:1})).status).toBe(403);
  t.d.raw.close();
 });
 it('keeps unknown scan results blocked and records the failed attempt',async()=>{
  const t=await setup(); t.fail();
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(409);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  expect(t.d.raw.prepare('SELECT outcome FROM photo_safety_recheck_events').get()).toEqual({outcome:'pending'}); t.d.raw.close();
 });
 it('requires an enabled external scanner to return clean at recheck and decision',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async () => new Response(JSON.stringify({verdict:'clean'}),{headers:{'content-type':'application/json'}}));
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
   expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally { fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('caps the external scanner timeout below the check deadline',async()=>{
  const t=await setup();
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref,external_timeout_ms) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY',999999)");
  const timers=vi.spyOn(globalThis,'setTimeout');
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify({verdict:'clean'})));
  try {
   expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect(timers.mock.calls.some(([,delay])=>delay===30000)).toBe(true);
  } finally { timers.mockRestore(); fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('records an external finding and refuses further approval',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async () => new Response(JSON.stringify({verdict:'quarantined'}),{headers:{'content-type':'application/json'}}));
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status,reason_code FROM media_file_scans WHERE subject_id='x'").get()).toEqual({status:'quarantined',reason_code:'external_flagged'});
   expect(t.d.raw.prepare("SELECT outcome FROM photo_safety_recheck_events WHERE photo_id='x'").get()).toEqual({outcome:'external_flagged'});
   expect((await t.post(path+'recheck',{accountId:'a',revision:2})).status).toBe(409);
  } finally { fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('records an external flag raised during the final decision',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let calls=0;
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async () => new Response(JSON.stringify({verdict:++calls === 1 ? 'clean' : 'quarantined'}),{headers:{'content-type':'application/json'}}));
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect((await t.preview(2)).status).toBe(200);
   expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status,reason_code FROM media_file_scans WHERE subject_id='x'").get()).toEqual({status:'quarantined',reason_code:'external_flagged'});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally { fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('keeps a flagged verdict even if another operator advanced the revision',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let release!:()=>void, started!:()=>void;
  const waiting=new Promise<void>(resolve=>{release=resolve;}); const entered=new Promise<void>(resolve=>{started=resolve;});
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{started(); await waiting; return new Response(JSON.stringify({verdict:'quarantined'}),{headers:{'content-type':'application/json'}});});
  try {
   const request=t.post(path+'recheck',{accountId:'a',revision:1}); await entered;
   t.d.raw.exec("UPDATE photo_safety_rechecks SET revision=2,status='ready' WHERE photo_id='x'");
   release(); expect((await request).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status FROM media_file_scans WHERE subject_id='x'").get()).toEqual({status:'quarantined'});
   expect(t.d.raw.prepare("SELECT outcome FROM photo_safety_recheck_events WHERE photo_id='x'").get()).toEqual({outcome:'external_flagged'});
  } finally { release(); fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('keeps the photo blocked when recording a concurrent external flag fails',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let release!:()=>void, started!:()=>void, calls=0;
  const waiting=new Promise<void>(resolve=>{release=resolve;}); const entered=new Promise<void>(resolve=>{started=resolve;});
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>{
   if (++calls===1) { started(); await waiting; return new Response(JSON.stringify({verdict:'quarantined'})); }
   return new Response(JSON.stringify({verdict:'clean'}));
  });
  try {
   const first=t.post(path+'recheck',{accountId:'a',revision:1}); await entered;
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(409);
   expect((await t.post(path+'decision',{accountId:'a',revision:1,decision:'approved'})).status).toBe(409);
   const batchSpy=vi.spyOn(t.d.db,'batch').mockRejectedValueOnce(new Error('database unavailable'));
   release(); expect((await first).status).toBe(409); batchSpy.mockRestore();
   const history=await (await t.app.request(path+'history?accountId=a')).json() as {data:{checking:boolean;checkingBy:string;checkingAt:string}};
   expect(history.data).toMatchObject({checking:true,checkingBy:'u'});
   expect(history.data.checkingAt).toBeTruthy();
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally { release(); fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('quarantines an approved photo when a reopened check detects a threat',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let flagged=false;
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify({verdict:flagged ? 'quarantined' : 'clean'})));
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
   flagged=true;
   expect((await t.post(path+'recheck',{accountId:'a',revision:3,reopen:true,reason:'new concern'})).status).toBe(409);
   expect(t.d.raw.prepare("SELECT COUNT(*) AS n FROM media_file_scans WHERE subject_id='x' AND status='quarantined'").get()).toEqual({n:1});
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally { fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('keeps an approved photo blocked if a new flag cannot be saved',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let flagged=false;
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify({verdict:flagged ? 'quarantined' : 'clean'})));
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(200);
   expect((await t.preview(2)).status).toBe(200);
  expect((await t.post(path+'decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
   flagged=true; const batchSpy=vi.spyOn(t.d.db,'batch').mockRejectedValueOnce(new Error('database unavailable'));
   expect((await t.post(path+'recheck',{accountId:'a',revision:3,reopen:true,reason:'new concern'})).status).toBe(409); batchSpy.mockRestore();
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally { fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('requires a released external flag and a reason before reopening',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  let verdict='quarantined';
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify({verdict}),{headers:{'content-type':'application/json'}}));
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(409);
   expect((await t.post(path+'recheck',{accountId:'a',revision:2,reopen:true,reason:'false positive'})).status).toBe(409);
   t.d.raw.exec("UPDATE media_file_scans SET status='clean',released_at='2026' WHERE subject_id='x'"); verdict='clean';
   expect((await t.post(path+'recheck',{accountId:'a',revision:2,reopen:true,reason:'false positive'})).status).toBe(200);
   expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409);
  } finally { fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('releases the lock when a reopened rejected photo is flagged again',async()=>{
  const t=await setup(); const path='/api/nen-members/photos/x/safety/';
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES ('a','test','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
  const fetchMock=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify({verdict:'quarantined'})));
  try {
   expect((await t.post(path+'recheck',{accountId:'a',revision:1})).status).toBe(409);
   t.d.raw.exec("UPDATE media_file_scans SET status='clean',released_at='2026' WHERE subject_id='x'");
   expect((await t.post(path+'recheck',{accountId:'a',revision:2,reopen:true,reason:'review'})).status).toBe(409);
   expect(t.d.raw.prepare("SELECT status,lock_token,revision FROM photo_safety_rechecks WHERE photo_id='x'").get()).toEqual({status:'rejected',lock_token:null,revision:3});
  } finally { fetchMock.mockRestore(); t.d.raw.close(); }
 });
 it('keeps the result unknown when a configured external scanner is unavailable',async()=>{
  const t=await setup();
  t.d.raw.exec("INSERT INTO file_scan_configs(line_account_id,external_provider) VALUES ('a','configured')");
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(409);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409); t.d.raw.close();
 });
 it('does not allow a photo whose original cannot be verified',async()=>{
  const t=await setup(); t.d.raw.exec("UPDATE nen_photo_submissions SET content_hash=NULL WHERE id='x'");
  expect((await t.post('/api/nen-members/photos/x/safety/recheck',{accountId:'a',revision:1})).status).toBe(409);
  expect((await t.app.request('/images/nen-photo-public/f/x.png')).status).toBe(409); t.d.raw.close();
 });
});
