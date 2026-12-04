import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { photoImageEvidence } from './photo-image-gate.js';
import { recordPhotoExternalEvidence } from './photo-external-evidence.js';
let raw: Database.Database;
let db: D1Database;
const key = 'nen-photo-public/f/photo.png';
const data = {photoId:'p',accountId:'a',scanId:'s',scanRevision:1,originalKey:'original',reviewKey:key,publicKey:key,originalEtag:'o',reviewEtag:'v1',publicEtag:'v1',originalHash:'hash',actorId:'system'};
beforeEach(() => {
 raw = new Database(':memory:');
 raw.exec(`CREATE TABLE nen_photo_submissions(id TEXT, line_account_id TEXT, r2_key TEXT, review_r2_key TEXT, public_r2_key TEXT, content_hash TEXT,image_url TEXT,review_image_url TEXT,public_image_url TEXT);
 CREATE TABLE media_file_scans(id TEXT,subject_kind TEXT,subject_id TEXT,line_account_id TEXT,status TEXT,confirmation_revision INTEGER);
 CREATE TABLE nen_photo_derivatives(photo_id TEXT,line_account_id TEXT,r2_key TEXT);
 CREATE TABLE photo_safety_rechecks(photo_id TEXT,line_account_id TEXT,status TEXT,lock_token TEXT,original_key TEXT,review_key TEXT,public_key TEXT,original_sha256 TEXT,original_etag TEXT,review_etag TEXT,public_etag TEXT);
 CREATE TABLE photo_safety_recheck_events(id TEXT,photo_id TEXT,line_account_id TEXT,actor_id TEXT,action TEXT,outcome TEXT,reason TEXT,revision INTEGER,scan_id TEXT,scan_revision INTEGER,original_etag TEXT,original_sha256 TEXT,review_etag TEXT,public_etag TEXT,created_at TEXT);
 INSERT INTO nen_photo_submissions VALUES ('p','a','original','${key}','${key}','hash','https://x/images/${key}','https://x/images/${key}','https://x/images/${key}');
 INSERT INTO media_file_scans VALUES ('s','photo','p','a','clean',1);`);
 db = {prepare:(sql:string)=>({bind:(...args:unknown[])=>({run:async()=>({meta:{changes:raw.prepare(sql).run(...args as never[]).changes}}),first:async()=>raw.prepare(sql).get(...args as never[]) ?? null,all:async()=>({results:raw.prepare(sql).all(...args as never[])})})})} as unknown as D1Database;
});
afterEach(()=>raw.close());
it('requires external evidence for a clean photo and pins its object versions', async()=>{
 expect(await photoImageEvidence(db,key)).toEqual({kind:'blocked'});
 expect(await recordPhotoExternalEvidence(db,data)).toBe(true);
 expect(await photoImageEvidence(db,key)).toEqual({kind:'allowed',originalKey:'original',originalEtag:'o',reviewKey:key,reviewEtag:'v1',publicKey:key,publicEtag:'v1',imageEtag:'v1'});
});
it.each(['pending','rejected','quarantined'])('blocks %s',async status=>{
 await recordPhotoExternalEvidence(db,data);raw.prepare('UPDATE media_file_scans SET status=?').run(status);
 expect(await photoImageEvidence(db,key)).toEqual({kind:'blocked'});
});
it('blocks when the scan revision changes',async()=>{
 await recordPhotoExternalEvidence(db,data);raw.exec('UPDATE media_file_scans SET confirmation_revision=2');
 expect(await photoImageEvidence(db,key)).toEqual({kind:'blocked'});
});
it('blocks a pending human recheck even after external evidence',async()=>{
 await recordPhotoExternalEvidence(db,data);raw.exec("INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status) VALUES('p','a','pending')");
 expect(await photoImageEvidence(db,key)).toEqual({kind:'blocked'});
});
it('detects custom image URLs but fails closed if the verified key is different',async()=>{
 raw.exec("UPDATE nen_photo_submissions SET public_image_url='https://x/images/legacy.jpg'");
 await recordPhotoExternalEvidence(db,data);
 expect(await photoImageEvidence(db,'legacy.jpg')).toEqual({kind:'blocked'});
 expect(await photoImageEvidence(db,'unrelated.jpg')).toEqual({kind:'unreferenced'});
});
it('allows a verified legacy custom filename only for its pinned version',async()=>{
 const legacy='nen-photo-public/f/legacy.jpg';
 raw.prepare('UPDATE nen_photo_submissions SET review_r2_key=?,public_r2_key=?,review_image_url=?,public_image_url=?').run(legacy,legacy,`https://x/images/${legacy}`,`https://x/images/${legacy}`);
 expect(await recordPhotoExternalEvidence(db,{...data,reviewKey:legacy,publicKey:legacy})).toBe(true);
 expect(await photoImageEvidence(db,legacy)).toEqual({kind:'allowed',originalKey:'original',originalEtag:'o',reviewKey:legacy,reviewEtag:'v1',publicKey:legacy,publicEtag:'v1',imageEtag:'v1'});
});
it('blocks multiple scan rows even when both claim to be clean',async()=>{
 await recordPhotoExternalEvidence(db,data);
 raw.exec("INSERT INTO media_file_scans VALUES('other','photo','p','a','clean',1)");
 expect(await photoImageEvidence(db,key)).toEqual({kind:'blocked'});
});
it('does not accept evidence for a different account or image',async()=>{
 await recordPhotoExternalEvidence(db,data);
 raw.exec("UPDATE media_file_scans SET line_account_id='other'");
 expect(await photoImageEvidence(db,key)).toEqual({kind:'blocked'});
 raw.exec("UPDATE media_file_scans SET line_account_id='a'; UPDATE nen_photo_submissions SET review_r2_key='changed',public_r2_key='changed'");
 expect(await photoImageEvidence(db,key)).toEqual({kind:'blocked'});
});
it('checks a list with one proof query and deduplicates repeated object keys',async()=>{
 const { filterSafePhotoIds }=await import('./photo-safety-state.js');
 await recordPhotoExternalEvidence(db,data);
 const calls:string[]=[];
 const bucket={head:async(objectKey:string)=>{calls.push(objectKey);return {etag:objectKey==='original'?'o':'v1'} as R2Object;}};
 const safe=await filterSafePhotoIds(db,['p','p'],'a',bucket,'both');
 expect([...safe.keys()]).toEqual(['p']);expect(calls.sort()).toEqual(['original',key].sort());
});
it('does not hide a storage outage as an empty safe list',async()=>{
 const { filterSafePhotoIds }=await import('./photo-safety-state.js');
 await recordPhotoExternalEvidence(db,data);
 await expect(filterSafePhotoIds(db,['p'],'a',{head:async()=>{throw new Error('storage unavailable');}},'public')).rejects.toThrow('storage unavailable');
});
it('limits simultaneous R2 checks for a list',async()=>{
 const {filterSafePhotoIds}=await import('./photo-safety-state.js');
 for(let i=0;i<12;i++) {
  const id=`p${i}`, scanId=`s${i}`, originalKey=`original-${i}`, reviewKey=`review-${i}`;
  raw.prepare('INSERT INTO nen_photo_submissions(id,line_account_id,r2_key,review_r2_key,public_r2_key,content_hash) VALUES (?,?,?,?,?,?)').run(id,'a',originalKey,reviewKey,reviewKey,'hash');
  raw.prepare('INSERT INTO media_file_scans VALUES (?,?,?,?,?,?)').run(scanId,'photo',id,'a','clean',1);
  expect(await recordPhotoExternalEvidence(db,{...data,photoId:id,scanId,originalKey,reviewKey,publicKey:reviewKey})).toBe(true);
 }
 let current=0,maximum=0,calls=0;
 const bucket={head:async(objectKey:string)=>{
  calls++;current++;maximum=Math.max(maximum,current);
  await new Promise<void>(resolve=>setTimeout(resolve,1));current--;
  return {etag:objectKey.startsWith('original-')?'o':'v1'} as R2Object;
 }};
 const ids=Array.from({length:12},(_,i)=>`p${i}`);
 expect((await filterSafePhotoIds(db,ids,'a',bucket,'review')).size).toBe(12);
 expect(calls).toBe(24);expect(maximum).toBeLessThanOrEqual(6);
});

it('does not serve an unverified derivative even if its parent photo is clean',async()=>{
 await recordPhotoExternalEvidence(db,data);
 raw.exec("INSERT INTO nen_photo_derivatives VALUES('p','a','media/f/old.jpg')");
 expect(await photoImageEvidence(db,'media/f/old.jpg')).toEqual({kind:'blocked'});
});

it('blocks legacy r2_key and query-string photo URLs so originals never pass as unreferenced', async () => {
 raw.exec("UPDATE nen_photo_submissions SET r2_key='legacy-orig.jpg', image_url='https://x/images/legacy-q.jpg?v=1'");
 expect(await photoImageEvidence(db, 'legacy-orig.jpg')).toEqual({ kind: 'blocked' });
 expect(await photoImageEvidence(db, 'legacy-q.jpg')).toEqual({ kind: 'blocked' });
 expect(await recordPhotoExternalEvidence(db, { ...data, originalKey: 'legacy-orig.jpg' })).toBe(true);
 // 外部clean済みであっても原本キー自体は /images/ 公開対象外（blocked）。
 expect(await photoImageEvidence(db, 'legacy-orig.jpg')).toEqual({ kind: 'blocked' });
 expect(await photoImageEvidence(db, 'legacy-q.jpg')).toEqual({ kind: 'blocked' });
});

it('photo URLs require a trusted origin and safe verified photo key', async () => {
 const {photoImageUrl}=await import('./photo-safety-state.js');
 expect(photoImageUrl({WORKER_PUBLIC_URL:'https://worker.example'},'nen-photo-review/f/x.jpg')).toBe('https://worker.example/images/nen-photo-review/f/x.jpg');
 for (const key of ['nen-photo-review/../secret','nen-photo-review/x?redirect=evil','nen-photo-review/x%2f..','nen-photo-review/x\\y','media/x.jpg']) expect(photoImageUrl({WORKER_PUBLIC_URL:'https://worker.example'},key)).toBeNull();
 expect(photoImageUrl({},'nen-photo-review/f/x.jpg')).toBeNull();
 expect(photoImageUrl({WORKER_PUBLIC_URL:'https://user:pass@worker.example'},'nen-photo-review/f/x.jpg')).toBeNull();
});
