import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { privateImageResponseMiddleware, privateImageSignatureValid, signPrivateImageUrl } from '../services/image-access.js';
import { sha256Hex } from '../middleware/auth.js';

const pushMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('../services/account-access.js', async original => ({ ...await original<typeof import('../services/account-access.js')>(), canAccessAllLineAccounts: async () => true }));
vi.mock('../services/line-proxy-send.js', async original => ({ ...await original<typeof import('../services/line-proxy-send.js')>(), pushViaHarnessProxy: pushMock }));
vi.mock('../services/liff-auth.js', () => ({verifyCallerLineIdentity: async () => ({lineUserId:'u',lineAccountId:'a'})}));
vi.mock('@line-crm/db', async original => ({...await original<typeof import('@line-crm/db')>(),getFriendByLineUserIdForAccount:async()=>({id:'f',is_following:1})}));
vi.mock('../services/nen-tag-sync.js', () => ({refreshAllNenTags:vi.fn(),syncNenHealthTags:vi.fn(),syncNenPetTags:vi.fn(),syncNenPhotoTags:vi.fn()}));
const { nenMembers } = await import('./nen-members.js');
const { images } = await import('./images.js');
const { photoSafetyRechecks } = await import('./photo-safety-rechecks.js');
const { nenPhotoOperations } = await import('./nen-photo-operations.js');
const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
let testDb: SqliteD1;
let env: Record<string,unknown>;
let target: Hono;
beforeEach(() => {
 pushMock.mockClear();
 testDb=createTestD1();
 testDb.raw.exec("INSERT INTO tenants(id,name) VALUES ('default','default'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES ('a','a','a','x','x','default')");
 insertFriend(testDb.raw,'f',{line_account_id:'a',line_user_id:'u'});
 testDb.raw.exec("INSERT INTO nen_pet_profiles(id,friend_id,name,animal_type,created_at,updated_at) VALUES('p','f','p','dog','2026','2026'); INSERT INTO file_scan_configs(line_account_id,external_provider,external_endpoint_url,external_secret_ref) VALUES('a','clamav','https://scan.example.com/scan','FILE_SCAN_SECRET_PRIMARY')");
 const objects=new Map<string,{bytes:Uint8Array;etag:string;httpMetadata:{contentType:string};customMetadata?:Record<string,string>}>();
 const store={
  put:async(key:string,data:Uint8Array,options:{httpMetadata:{contentType:string};customMetadata?:Record<string,string>})=>{const value={bytes:new Uint8Array(data),etag:`etag-${key}`,httpMetadata:options.httpMetadata,customMetadata:options.customMetadata};objects.set(key,value);return value;},
  head:async(key:string)=>objects.get(key) ?? null,
  get:async(key:string, options?:{onlyIf?:{etagMatches?:string}})=>{const value=objects.get(key);if(!value || (options?.onlyIf?.etagMatches && options.onlyIf.etagMatches!==value.etag)) return null;return {...value,size:value.bytes.length,arrayBuffer:async()=>value.bytes.slice().buffer,body:new ReadableStream({start(c){c.enqueue(value.bytes);c.close();}})};},
 };
 env={DB:testDb.db,IMAGES:store,WORKER_PUBLIC_URL:'https://worker.example',API_KEY:'test-image-signing-key-long',FILE_SCAN_ALLOWED_PAIRS:'scan.example.com=FILE_SCAN_SECRET_PRIMARY',FILE_SCAN_SECRET_PRIMARY:'test-scan-secret-long-enough'};
 target=new Hono();target.use('*',async(c,next)=>{c.env=env;c.set('staff' as never,{id:'owner',name:'owner',role:'owner',readOnly:false,tenantId:'default'} as never);await next();});target.use('/api/*',privateImageResponseMiddleware);target.route('/',nenMembers);target.route('/',images);target.route('/',photoSafetyRechecks);target.route('/',nenPhotoOperations);
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();testDb.raw.close();});
async function upload() {
 const response=await target.request('/api/liff/nen/photos',{method:'POST',headers:{Authorization:'Bearer x','Content-Type':'application/json'},body:JSON.stringify({petId:'p',mimeType:'image/png',data:Buffer.from(bytes).toString('base64')})});
 expect(response.status).toBe(201);
 return (await response.json() as {data:{id:string;imageUrl:string|null;scanStatus:string}}).data;
}
async function consent(id:string) {return target.request(`/api/liff/nen/photos/${id}/publication-consent`,{method:'PUT',headers:{Authorization:'Bearer x','Content-Type':'application/json'},body:JSON.stringify({consent:true,consentVersion:'v1'})});}
async function adopt(id:string) {return target.request(`/api/nen-members/photos/${id}/review`,{method:'PUT',headers:{'Content-Type':'application/json','Idempotency-Key':'test-review-key'},body:JSON.stringify({accountId:'a',status:'adopted',expectedVersion:1})});}

async function assertBlockedEverywhere(id:string) {
 expect((await consent(id)).status).toBe(409);expect((await adopt(id)).status).toBe(409);
 const url=(testDb.raw.prepare('SELECT review_image_url FROM nen_photo_submissions WHERE id=?').get(id) as {review_image_url:string}).review_image_url;
 const signed=await signPrivateImageUrl(new URL(url),String(env.API_KEY));
 expect((await target.request(signed)).status).toBe(409);
 // 既に掲載状態になっている旧データも、一覧には出さない。
 testDb.raw.prepare("UPDATE nen_photo_submissions SET status='adopted',publication_consent_at='2026' WHERE id=?").run(id);
 testDb.raw.prepare("INSERT INTO nen_photo_publications(id,photo_id,line_account_id,status,published_at,updated_at) VALUES('blocked-pub',?,'a','published','2026','2026')").run(id);
 testDb.raw.exec("INSERT INTO nen_photo_publication_placements(id,publication_id,line_account_id,placement_type,placement_label,active,created_at) VALUES('blocked-place','blocked-pub','a','site','site',1,'2026')");
 const publish=await target.request(`/api/nen-members/photos/${id}/publish`,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':'test-publish-key'},body:JSON.stringify({accountId:'a',expectedVersion:1})});expect(publish.status).toBe(409);
 const submissions=await (await target.request('/api/nen-members/photos?accountId=a')).json() as {data:Array<{id:string}>};expect(submissions.data.map(row=>row.id)).not.toContain(id);
 const gallery=await (await target.request('/api/public/nen/adopted-photos?lineAccountId=a')).json() as {data:unknown[]};expect(gallery.data).toEqual([]);
 const listings=await (await target.request('/api/nen-members/photos/publications?accountId=a')).json() as {data:{items:unknown[]}};expect(listings.data.items).toEqual([]);
 const member=await (await target.request('/api/liff/nen/member',{headers:{Authorization:'Bearer x'}})).json() as {data:{photos:Array<{id:string;imageUrl:string|null}>}};
 expect(member.data.photos.find(row=>row.id===id)?.imageUrl).toBeNull();
 const friend=await (await target.request('/api/nen-members/friends/f')).json() as {data:{photos:Array<{id:string;review_image_url:string|null;public_image_url:string|null}>}};
 expect(friend.data.photos.find(row=>row.id===id)).toMatchObject({review_image_url:null,public_image_url:null});
 expect((await target.request(`/api/nen-members/photos/${id}/assets/derivatives?accountId=a`)).status).toBe(409);
}

describe('new photo external scanner and HTTP gates',()=>{
 it.each([undefined,'','short'])('does not send or expose a photo with invalid key %s',async token=>{
  env.FILE_SCAN_SECRET_PRIMARY=token;const fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);
  const photo=await upload();expect(fetchMock).not.toHaveBeenCalled();expect(photo.imageUrl).toBeNull();await assertBlockedEverywhere(photo.id);
 });
 it.each(['failed','unknown','quarantined'])('does not expose a photo when scan is %s',async outcome=>{
  vi.stubGlobal('fetch',vi.fn(async()=>outcome==='failed' ? new Response('',{status:503}) : Response.json({verdict:outcome})));
  const photo=await upload();expect(photo.imageUrl).toBeNull();await assertBlockedEverywhere(photo.id);
 });
 it('does not expose the image on a fetch exception',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>{throw new Error('connection failed');}));
  const photo=await upload();expect(photo.imageUrl).toBeNull();await assertBlockedEverywhere(photo.id);
 });
 it('does not expose the image when the scanner times out',async()=>{
  vi.useFakeTimers();
  testDb.raw.exec("UPDATE file_scan_configs SET external_timeout_ms=1000 WHERE line_account_id='a'");
  let started!: () => void;
  const sent = new Promise<void>(resolve=>{started=resolve;});
  vi.stubGlobal('fetch',vi.fn((_url:string,init:RequestInit)=>new Promise((_resolve,reject)=>{
    init.signal?.addEventListener('abort',()=>reject(new Error('aborted')));started();
  })));
  const pending=upload();await sent;await vi.advanceTimersByTimeAsync(1100);const photo=await pending;
  expect(photo.imageUrl).toBeNull();await assertBlockedEverywhere(photo.id);
 });
 it.each([
  ['no scan',"DELETE FROM media_file_scans"],
  ['pending',"UPDATE media_file_scans SET status='pending'"],
  ['rejected',"UPDATE media_file_scans SET status='rejected'"],
  ['quarantined',"UPDATE media_file_scans SET status='quarantined'"],
  ['builtin clean only',"DELETE FROM photo_safety_recheck_events WHERE action='external_clean_v1'"],
  ['old external scan',"UPDATE media_file_scans SET confirmation_revision=confirmation_revision+1"],
  ['human approval pending',"INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status,updated_at) SELECT id,line_account_id,'pending','2026' FROM nen_photo_submissions"],
 ])('blocks every exposure path for %s',async(_label,sql)=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({verdict:'clean'})));
  const photo=await upload();expect(photo.imageUrl).toBeTruthy();testDb.raw.exec(sql);
  await assertBlockedEverywhere(photo.id);
 });
 it('allows every publication path after the current external scan and human approval',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({verdict:'clean'})));
  const photo=await upload();const base=`/api/nen-members/photos/${photo.id}/safety/`;
  testDb.raw.prepare("INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status,updated_at) VALUES(?,'a','pending','2026')").run(photo.id);
  const post=async (name:string,body:unknown)=>target.request(base+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  expect((await post('recheck',{accountId:'a',revision:1})).status).toBe(200);
  expect((await target.request(base+'preview?accountId=a&revision=2')).status).toBe(200);
  expect((await post('decision',{accountId:'a',revision:2,decision:'approved'})).status).toBe(200);
  expect((await adopt(photo.id)).status).toBe(200);expect((await consent(photo.id)).status).toBe(200);
  const publication=testDb.raw.prepare('SELECT version FROM nen_photo_publications WHERE photo_id=?').get(photo.id) as {version:number};
  const publish=await target.request(`/api/nen-members/photos/${photo.id}/publish`,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':'test-publish-key'},body:JSON.stringify({accountId:'a',expectedVersion:publication.version})});expect(publish.status).toBe(200);
  const list=await (await target.request('/api/nen-members/photos/publications?accountId=a')).json() as {data:{items:Array<{photo_id:string}>}};expect(list.data.items.map(row=>row.photo_id)).toContain(photo.id);
  const gallery=await (await target.request('/api/public/nen/adopted-photos?lineAccountId=a')).json() as {data:Array<{id:string}>};expect(gallery.data.map(row=>row.id)).toContain(photo.id);
  const member=await (await target.request('/api/liff/nen/member',{headers:{Authorization:'Bearer x'}})).json() as {data:{photos:Array<{id:string;imageUrl:string|null}>}};expect(member.data.photos.find(row=>row.id===photo.id)?.imageUrl).toBeTruthy();
  const signed=await signPrivateImageUrl(new URL(photo.imageUrl!),String(env.API_KEY));expect((await target.request(signed)).status).toBe(200);
 });
 it('constructs photo URLs from verified keys instead of stored external URLs',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({verdict:'clean'})));
  const photo=await upload();
  testDb.raw.prepare("UPDATE nen_photo_submissions SET image_url='https://evil.example/images/other.png', review_image_url=replace(review_image_url,'worker.example','evil.example'), public_image_url=replace(public_image_url,'worker.example','evil.example'), status='adopted', publication_consent_at='2026' WHERE id=?").run(photo.id);
  const member=await (await target.request('/api/liff/nen/member',{headers:{Authorization:'Bearer x'}})).json() as {data:{photos:Array<{id:string;imageUrl:string|null}>}};
  expect(member.data.photos.find(row=>row.id===photo.id)?.imageUrl).toMatch(/^https:\/\/worker\.example\/images\/nen-photo-review\//);
  testDb.raw.prepare("INSERT INTO nen_photo_publications(id,photo_id,line_account_id,status,published_at,updated_at) VALUES('hostile-pub',?,'a','published','2026','2026')").run(photo.id);
  testDb.raw.exec("INSERT INTO nen_photo_publication_placements(id,publication_id,line_account_id,placement_type,placement_label,active,created_at) VALUES('hostile-place','hostile-pub','a','site','site',1,'2026')");
  const gallery=await (await target.request('/api/public/nen/adopted-photos?lineAccountId=a')).json();
  const publications=await (await target.request('/api/nen-members/photos/publications?accountId=a')).json();
  const detail=await (await target.request(`/api/nen-members/photos/${photo.id}?accountId=a`)).json();
  const friend=await (await target.request('/api/nen-members/friends/f')).json();
  const derivatives=await (await target.request(`/api/nen-members/photos/${photo.id}/assets/derivatives?accountId=a`)).json();
  for (const result of [detail,friend,derivatives,gallery,publications]) { expect(JSON.stringify(result)).not.toContain('evil.example'); expect(JSON.stringify(result)).toContain('worker.example'); }
 });
 it('verifies duplicate photos and never returns their stored external URL',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({verdict:'clean'})));
  const old=await upload(); const current=await upload();
  testDb.raw.prepare("UPDATE nen_photo_submissions SET status='adopted',awarded_points=5,review_image_url=replace(review_image_url,'worker.example','evil.example') WHERE id=?").run(old.id);
  const read=async()=>await (await target.request(`/api/nen-members/photos/${current.id}?accountId=a`)).json() as {data:{duplicate:{photoId:string;imageUrl:string|null}}};
  const safe=await read(); expect(safe.data.duplicate.photoId).toBe(old.id); expect(safe.data.duplicate.imageUrl).toMatch(/^https:\/\/worker\.example\/images\/nen-photo-review\//); expect(JSON.stringify(safe)).not.toContain('evil.example');
  testDb.raw.prepare("DELETE FROM photo_safety_recheck_events WHERE photo_id=? AND action='external_clean_v1'").run(old.id);
  const blocked=await read(); expect(blocked.data.duplicate.photoId).toBe(old.id); expect(blocked.data.duplicate.imageUrl).toBeNull();
 });
 it('permits adoption only after an external clean result for the current photo',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({verdict:'clean'})));
  const photo=await upload();
  expect((await adopt(photo.id)).status).toBe(200);
  expect(testDb.raw.prepare('SELECT status FROM nen_photo_submissions WHERE id=?').get(photo.id)).toEqual({status:'adopted'});
 });
 it('records an external clean result for the uploaded version and permits consent and the signed image',async()=>{
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({verdict:'clean'})));
  const photo=await upload();expect(photo.imageUrl).toBeTruthy();expect(photo.scanStatus).toBe('clean');expect((await consent(photo.id)).status).toBe(200);
  testDb.raw.prepare("UPDATE nen_photo_submissions SET status='adopted' WHERE id=?").run(photo.id);
  testDb.raw.prepare("INSERT INTO nen_photo_publications(id,photo_id,line_account_id,status,published_at,updated_at) VALUES('pub',?,'a','published','2026','2026')").run(photo.id);
  testDb.raw.exec("INSERT INTO nen_photo_publication_placements(id,publication_id,line_account_id,placement_type,placement_label,active,created_at) VALUES('place','pub','a','site','site',1,'2026')");
  const gallery=async()=>await (await target.request('/api/public/nen/adopted-photos?lineAccountId=a')).json() as {data:unknown[]};
  expect((await gallery()).data).toHaveLength(1);
  testDb.raw.prepare("INSERT INTO nen_photo_derivatives(id,photo_id,line_account_id,kind,source_version,r2_key,content_type,created_at) VALUES('other-derivative',?,'a','thumbnail',1,'media/f/unverified.png','image/png','2026')").run(photo.id);
  const unverifiedStore=env.IMAGES as {put:(key:string,data:Uint8Array,options:{httpMetadata:{contentType:string}})=>Promise<unknown>};
  await unverifiedStore.put('media/f/unverified.png',bytes,{httpMetadata:{contentType:'image/png'}});
  expect((await target.request('/images/media/f/unverified.png')).status).toBe(409);
  const signed=await signPrivateImageUrl(new URL(photo.imageUrl!),String(env.API_KEY));
  const delivered=await target.request(signed);expect(delivered.status).toBe(200);
  expect(delivered.headers.get('Referrer-Policy')).toBe('no-referrer');expect(delivered.headers.get('Content-Disposition')).toBe('inline');expect(delivered.headers.get('ETag')).toBeTruthy();
  const imageKey=new URL(photo.imageUrl!).pathname.slice('/images/'.length);
  const store=env.IMAGES as {put:(key:string,data:Uint8Array,options:{httpMetadata:{contentType:string}})=>Promise<unknown>};
  await store.put(imageKey,bytes,{httpMetadata:{contentType:'image/png'}});
  // 強制的な上書きを、前に検査した版とは異なる ETag として再現する。
  const originalHead=store as unknown as {head:(key:string)=>Promise<{etag:string}|null>};
  const changed=await originalHead.head(imageKey);if (!changed) throw new Error('missing object');changed.etag='changed';
  expect((await target.request(signed)).status).toBe(409);
  expect((await gallery()).data).toEqual([]);
  expect((await consent(photo.id)).status).toBe(409);
  const member=await target.request('/api/liff/nen/member',{headers:{Authorization:'Bearer x'}});
  expect(member.status).toBe(200);
  const memberBody=await member.json() as {data:{photos:Array<{id:string;imageUrl:string|null}>}};
  expect(memberBody.data.photos.find(row=>row.id===photo.id)?.imageUrl).toBeNull();
  changed.etag=`etag-${imageKey}`;
  testDb.raw.prepare("UPDATE media_file_scans SET confirmation_revision=confirmation_revision+1 WHERE subject_id=?").run(photo.id);
  expect((await target.request(signed)).status).toBe(409);expect((await consent(photo.id)).status).toBe(409);
 });

 it('gates original download on external clean, idempotency retry, and pinned R2 ETag', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ verdict: 'clean' })));
  const photo = await upload();
  const grantStepUp = async (rawToken: string) => {
   const tokenHash = await sha256Hex(rawToken);
   testDb.raw.prepare(
    `INSERT INTO auth_step_up_grants(token_hash,staff_id,purpose,session_token_hash,expires_at,created_at)
     VALUES (?,'owner','photo.original.download',NULL,'2099-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')`,
   ).run(tokenHash);
  };
  const issue = async (stepUpToken: string, idempotencyKey: string) => {
   await grantStepUp(stepUpToken);
   return target.request(`/api/nen-members/photos/${photo.id}/original-download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey, 'X-Step-Up-Token': stepUpToken },
    body: JSON.stringify({ lineAccountId: 'a', expectedVersion: 1 }),
   });
  };

  // 1) 外部cleanありなら発行・原本ダウンロードが通り、nosniff/no-referrer が付く。
  const okIssue = await issue('step-ok-1', 'orig-dl-key-1');
  expect(okIssue.status).toBe(201);
  const { data: { downloadUrl } } = await okIssue.json() as { data: { downloadUrl: string } };
  const okGet = await target.request(downloadUrl);
  expect(okGet.status).toBe(200);
  expect(okGet.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(okGet.headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(okGet.headers.get('Cache-Control')).toBe('private, no-store');

  // 2) 安全な状態で発行した後に原本のR2実物が差し替わると、GET も同一Idempotency-Key再送も 409 で止まる。
  const issued2 = await issue('step-ok-2', 'orig-dl-key-2');
  expect(issued2.status).toBe(201);
  const { data: { downloadUrl: url2 } } = await issued2.json() as { data: { downloadUrl: string } };
  const origKey = (testDb.raw.prepare('SELECT r2_key FROM nen_photo_submissions WHERE id=?').get(photo.id) as { r2_key: string }).r2_key;
  const storeHead = env.IMAGES as { head: (k: string) => Promise<{ etag: string } | null> };
  const origObj = await storeHead.head(origKey);
  if (!origObj) throw new Error('missing original object');
  origObj.etag = 'tampered-original-etag';
  expect((await target.request(url2)).status).toBe(409);
  expect((await issue('step-retry-stale', 'orig-dl-key-2')).status).toBe(409);
  origObj.etag = `etag-${origKey}`;

  // 3) 発行後に外部clean欠落・隔離・再確認待ちになると、GET も同一Idempotency-Key再送も新規発行も 409 で止まる。
  const issued3 = await issue('step-ok-3', 'orig-dl-key-3');
  expect(issued3.status).toBe(201);
  const { data: { downloadUrl: url3 } } = await issued3.json() as { data: { downloadUrl: string } };
  testDb.raw.prepare("DELETE FROM photo_safety_recheck_events WHERE photo_id=? AND action='external_clean_v1'").run(photo.id);
  expect((await target.request(url3)).status).toBe(409);
  expect((await issue('step-retry-no-ext', 'orig-dl-key-3')).status).toBe(409);
  expect((await issue('step-new-no-ext', 'orig-dl-key-4')).status).toBe(409);
 });

 it('blocks adopted notification retry without external clean, while still allowing rejected notification retry', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ verdict: 'clean' })));
  const adoptedPhoto = await upload();
  const rejectedPhoto = await upload();
  testDb.raw.prepare(`
    INSERT INTO nen_photo_review_events
      (id,photo_id,line_account_id,from_status,to_status,awarded_points,reviewed_by,reviewed_by_name,notification_status,created_at,updated_at)
    VALUES
      ('ev-adopted',?,'a','pending','adopted',5,'owner','owner','failed','2026','2026'),
      ('ev-rejected',?,'a','pending','rejected',0,'owner','owner','failed','2026','2026')
  `).run(adoptedPhoto.id, rejectedPhoto.id);
  testDb.raw.exec("DELETE FROM photo_safety_recheck_events WHERE action='external_clean_v1'");
  // 未安全写真の採用通知再送は 409 で止め、LINE送信しない。
  const blockedAdopted = await target.request(`/api/nen-members/photos/${adoptedPhoto.id}/notification/retry`, {
   method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'notify-retry-blocked-1' },
   body: JSON.stringify({ accountId: 'a' }),
  });
  expect(blockedAdopted.status).toBe(409);
  expect(pushMock).not.toHaveBeenCalled();
  // 不採用通知の再送は安全確認対象外なので通る。
  const allowedRejected = await target.request(`/api/nen-members/photos/${rejectedPhoto.id}/notification/retry`, {
   method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'notify-retry-rejected-1' },
   body: JSON.stringify({ accountId: 'a' }),
  });
  expect(allowedRejected.status).toBe(200);
  expect(pushMock).toHaveBeenCalledTimes(1);
 });

 it('blocks legacy photo r2_key via /images/* and /api/images/:key while allowing unreferenced owned images', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ verdict: 'clean' })));
  const photo = await upload();
  const store = env.IMAGES as { put: (k: string, d: Uint8Array, o: { httpMetadata: { contentType: string }; customMetadata?: Record<string, string> }) => Promise<unknown> };
  await store.put('legacy-orig.jpg', bytes, { httpMetadata: { contentType: 'image/png' }, customMetadata: { lineAccountId: 'a', tenantId: 'default' } });
  await store.put('owned-normal.png', bytes, { httpMetadata: { contentType: 'image/png' }, customMetadata: { lineAccountId: 'a', tenantId: 'default' } });
  testDb.raw.prepare("UPDATE nen_photo_submissions SET r2_key='legacy-orig.jpg' WHERE id=?").run(photo.id);
  // 原本キーが nen-photo-originals/ 外でも /images/ と /api/images/:key の両方で 409 に止める。
  expect((await target.request('/images/legacy-orig.jpg')).status).toBe(409);
  expect((await target.request('/api/images/legacy-orig.jpg?account_id=a')).status).toBe(409);
  // 写真から参照されない通常の管理画像は /api/images/:key で引き続き 200。
  expect((await target.request('/api/images/owned-normal.png?account_id=a')).status).toBe(200);
 });

 it('blocks bulk adoption over HTTP when external clean is missing or R2 is swapped, and succeeds when verified', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ verdict: 'clean' })));
  const photo = await upload();
  testDb.raw.prepare("INSERT INTO nen_photo_risk_assessments(id,photo_id,line_account_id,flag,confidence,assessed_at,created_at) VALUES('risk-low',?,'a','safe',0.99,'2026','2026')").run(photo.id);
  const bulk = (key: string) => target.request('/api/nen-members/photos/decisions/bulk', {
   method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
   body: JSON.stringify({ lineAccountId: 'a', decisions: [{ photoId: photo.id, decision: 'approve', expectedVersion: 1 }] }),
  });
  // 外部clean欠落時は 409 で採用されない。
  testDb.raw.prepare("DELETE FROM photo_safety_recheck_events WHERE photo_id=? AND action='external_clean_v1'").run(photo.id);
  expect((await bulk('bulk-no-ext-1')).status).toBe(409);
  expect(testDb.raw.prepare('SELECT status FROM nen_photo_submissions WHERE id=?').get(photo.id)).toEqual({ status: 'pending' });
  // 外部cleanありなら 201 で採用される。
  const cleanPhoto = await upload();
  testDb.raw.prepare("INSERT INTO nen_photo_risk_assessments(id,photo_id,line_account_id,flag,confidence,assessed_at,created_at) VALUES('risk-low-2',?,'a','safe',0.99,'2026','2026')").run(cleanPhoto.id);
  const okBulk = await target.request('/api/nen-members/photos/decisions/bulk', {
   method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'bulk-ok-1' },
   body: JSON.stringify({ lineAccountId: 'a', decisions: [{ photoId: cleanPhoto.id, decision: 'approve', expectedVersion: 1 }] }),
  });
  expect(okBulk.status).toBe(201);
  expect(testDb.raw.prepare('SELECT status FROM nen_photo_submissions WHERE id=?').get(cleanPhoto.id)).toEqual({ status: 'adopted' });
 });

 it('mounted privateImageResponseMiddleware signs review URLs only when external clean and R2 ETags match', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ verdict: 'clean' })));
  const photo = await upload();
  const reviewUrl = (testDb.raw.prepare('SELECT review_image_url FROM nen_photo_submissions WHERE id=?').get(photo.id) as { review_image_url: string }).review_image_url;
  const leakApp = new Hono();
  leakApp.use('*', async (c, next) => {
   c.env = env;
   c.set('staff' as never, { id: 'owner', name: 'owner', role: 'owner', readOnly: false, tenantId: 'default' } as never);
   await next();
  });
  leakApp.use('/api/*', privateImageResponseMiddleware);
  leakApp.get('/api/nen-members/synthetic-leak', (c) => c.json({ data: { reviewImageUrl: reviewUrl } }));
  const readUrl = async () => ((await (await leakApp.request('/api/nen-members/synthetic-leak')).json()) as { data: { reviewImageUrl: string } }).data.reviewImageUrl;

  // 外部clean＋R2一致なら署名される。
  const signed = await readUrl();
  expect(await privateImageSignatureValid(new URL(signed), String(env.API_KEY))).toBe(true);
  // 内蔵cleanのみ（外部clean削除）なら署名されない。
  testDb.raw.prepare("DELETE FROM photo_safety_recheck_events WHERE photo_id=? AND action='external_clean_v1'").run(photo.id);
  expect(await readUrl()).toBe(reviewUrl);
 });
});
