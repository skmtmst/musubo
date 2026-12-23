import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {DEFAULT_TENANT_ID} from '@line-crm/shared';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {abandonHqMedia,getHqMediaQuota,HqMediaStorageError,reservationFence,reserveHqMedia,rethrowHqMediaStorageError,retainHqMediaObject} from './hq-media-storage.js';

let t:SqliteD1;
beforeEach(()=>{t=createTestD1({foreignKeys:true});});
afterEach(()=>t.raw.close());

it.each(['malformed JSON','workflow_lease_lost'])('予約由来でない%sは元のエラーのまま渡す',message=>{
  const original=Object.assign(new Error(message),{code:'workflow_lease_lost'});
  try {rethrowHqMediaStorageError(original);}catch(error){expect(error).toBe(original);}
});
it('失効した予約のSQL guardだけを予約コード付きの409用エラーにする',async()=>{
  let failure:unknown;
  try {await t.db.batch([reservationFence(t.db,'missing')]);}catch(error){failure=error;}
  expect(failure).toBeDefined();
  try {rethrowHqMediaStorageError(failure);}catch(error){
    expect(error).toBeInstanceOf(HqMediaStorageError);
    expect(error).toMatchObject({code:'HQ_MEDIA_RESERVATION_EXPIRED'});
  }
  expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_storage_reservations').get()).toEqual({n:0});
});
it('有効な予約のguardは予約の追加や消費をしない',async()=>{
  const id=await reserveHqMedia(t.db,DEFAULT_TENANT_ID,`private/hq-media/${DEFAULT_TENANT_ID}/pending-valid`,10);
  await t.db.batch([reservationFence(t.db,id)]);
  expect((await getHqMediaQuota(t.db,DEFAULT_TENANT_ID)).reservedBytes).toBe(10);
});
it('保存失敗でも実体なしを確認できた予約は消して容量を戻す',async()=>{
  const id=await reserveHqMedia(t.db,DEFAULT_TENANT_ID,`private/hq-media/${DEFAULT_TENANT_ID}/absent`,10);
  const head=vi.fn(async()=>null),remove=vi.fn();
  await abandonHqMedia(t.db,{head,delete:remove} as unknown as R2Bucket,id,`private/hq-media/${DEFAULT_TENANT_ID}/absent`);
  expect(head).toHaveBeenCalledWith(`private/hq-media/${DEFAULT_TENANT_ID}/absent`);
  expect((await getHqMediaQuota(t.db,DEFAULT_TENANT_ID)).reservedBytes).toBe(0);
  expect(remove).not.toHaveBeenCalled();
});
it.each(['present','unknown'])('保存実体が%sなら消さず保留する',async mode=>{
  const id=await reserveHqMedia(t.db,DEFAULT_TENANT_ID,`private/hq-media/${DEFAULT_TENANT_ID}/ambiguous`,10);
  const head=vi.fn(async()=>{if(mode==='unknown')throw new Error('synthetic-head-error');return {size:10};}),remove=vi.fn();
  await abandonHqMedia(t.db,{head,delete:remove} as unknown as R2Bucket,id,`private/hq-media/${DEFAULT_TENANT_ID}/ambiguous`);
  expect((await getHqMediaQuota(t.db,DEFAULT_TENANT_ID)).reservedBytes).toBe(10);
  expect(t.raw.prepare('SELECT last_error FROM hq_media_storage_reservations WHERE id=?').get(id)).toEqual({last_error:'PURGE_DEFERRED'});
  expect(remove).not.toHaveBeenCalled();
});

it('D1の実際のエラー形式でも予約コードとリースのJSONエラーを区別する',async()=>{
  const {Miniflare}=await import('miniflare');
  const mf=new Miniflare({modules:true,script:"export default {fetch(){return new Response('fixture')}}",compatibilityDate:'2026-09-01',d1Databases:['DB']});
  try {
    const db=await mf.getD1Database('DB') as unknown as D1Database;
    await db.exec("CREATE TABLE hq_media_storage_reservations(id TEXT PRIMARY KEY,tenant_id TEXT,r2_key TEXT,size_bytes INTEGER,expires_at TEXT,last_error TEXT)");
    await db.exec("CREATE TRIGGER reservation_check BEFORE INSERT ON hq_media_storage_reservations WHEN NEW.last_error='RESERVATION_CHECK' BEGIN SELECT RAISE(ABORT,'HQ_MEDIA_RESERVATION_EXPIRED'); END");
    const expired=await db.batch([reservationFence(db,'missing')]).catch(error=>error);
    try {rethrowHqMediaStorageError(expired);}catch(error){expect(error).toMatchObject({code:'HQ_MEDIA_RESERVATION_EXPIRED'});}
    const lease=await db.prepare("SELECT json('workflow_lease_lost')").all().catch(error=>error);
    expect(lease).toBeInstanceOf(Error);
    try {rethrowHqMediaStorageError(lease);}catch(error){expect(error).toBe(lease);}
  } finally {await mf.dispose();}
},15000);
it('予約コードを含むだけの別エラーは容量エラーにしない',()=>{
  const original=new Error('unexpected data: HQ_MEDIA_QUOTA_EXCEEDED');
  try {rethrowHqMediaStorageError(original);}catch(error){expect(error).toBe(original);}
});
it('期限切れ予約を取り直す容量がない場合は後片付け待ちではなく容量不足',async()=>{
  t.raw.prepare('INSERT INTO hq_media_storage_quotas(tenant_id,limit_bytes) VALUES(?,10)').run(DEFAULT_TENANT_ID);
  const key=`private/hq-media/${DEFAULT_TENANT_ID}/expired.png`;
  await reserveHqMedia(t.db,DEFAULT_TENANT_ID,key,10);
  t.raw.exec("UPDATE hq_media_storage_reservations SET expires_at='2000-01-01'");
  await reserveHqMedia(t.db,DEFAULT_TENANT_ID,`private/hq-media/${DEFAULT_TENANT_ID}/other.png`,10);
  await expect(reserveHqMedia(t.db,DEFAULT_TENANT_ID,key,10)).rejects.toMatchObject({code:'HQ_MEDIA_QUOTA_EXCEEDED'});
});
it('期限切れの同じ予約を同時に取り直しても同じ予約を返す',async()=>{
  const key=`private/hq-media/${DEFAULT_TENANT_ID}/retry.png`,id=await reserveHqMedia(t.db,DEFAULT_TENANT_ID,key,10);
  t.raw.exec("UPDATE hq_media_storage_reservations SET expires_at='2000-01-01'");
  expect(await Promise.all([reserveHqMedia(t.db,DEFAULT_TENANT_ID,key,10),reserveHqMedia(t.db,DEFAULT_TENANT_ID,key,10)])).toEqual([id,id]);
});
it('数えない保存先で通常予約を作ることは関数とDBの両方で拒否する',async()=>{
  await expect(reserveHqMedia(t.db,DEFAULT_TENANT_ID,'media/invalid-reservation.png',1)).rejects.toMatchObject({code:'HQ_MEDIA_RESERVATION_SCOPE_INVALID'});
  await expect(t.db.prepare("INSERT INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at) VALUES('invalid',?,'media/invalid-reservation.png',1,'2099-01-01')").bind(DEFAULT_TENANT_ID).run()).rejects.toThrow('HQ_MEDIA_RESERVATION_SCOPE_INVALID');
});
it('数えない店コピーの保留があっても期限切れ予約を余分に差し引かずに延長する',async()=>{
  t.raw.prepare('INSERT INTO hq_media_storage_quotas(tenant_id,limit_bytes) VALUES(?,10)').run(DEFAULT_TENANT_ID);
  await retainHqMediaObject(t.db,DEFAULT_TENANT_ID,'media/orphan.png',100);
  const key=`private/hq-media/${DEFAULT_TENANT_ID}/renew.png`,id=await reserveHqMedia(t.db,DEFAULT_TENANT_ID,key,10);
  t.raw.prepare("UPDATE hq_media_storage_reservations SET expires_at='2000-01-01',last_error='PURGE_DEFERRED' WHERE id=?").run(id);
  expect(await reserveHqMedia(t.db,DEFAULT_TENANT_ID,key,10)).toBe(id);
  expect((await getHqMediaQuota(t.db,DEFAULT_TENANT_ID)).reservedBytes).toBe(10);
});
it.each([
  [`private/hq-media/${DEFAULT_TENANT_ID}/original.png`,10],['hq-media-published/published.png',10],
  ['media/shop-copy.png',0],[`hq-templates/${DEFAULT_TENANT_ID}/uploads/video.mp4`,0],
  ['private/hq-media/other-tenant/original.png',0],['banner/legacy-source',0],['hq-media/legacy.png',0],
] as const)('予約の保存先%sを統括の容量へ%dだけ数える',async(key,expected)=>{
  await retainHqMediaObject(t.db,DEFAULT_TENANT_ID,key,10);
  expect((await getHqMediaQuota(t.db,DEFAULT_TENANT_ID)).reservedBytes).toBe(expected);
  expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_storage_reservations WHERE r2_key=?').get(key)).toEqual({n:1});
});
