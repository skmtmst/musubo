import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {enqueueHqMediaCleanup,runHqMediaCleanupJob} from './hq-media-cleanup.js';
import {runHqMediaMaintenance} from './hq-media-maintenance.js';
import {getHqMediaQuota,reservationFence,reserveHqMedia,retainHqMediaObject} from './hq-media-storage.js';
let t:SqliteD1,bucket:R2Bucket,objects:Set<string>;
const now=new Date();
beforeEach(()=>{
 t=createTestD1({foreignKeys:true});t.raw.exec("INSERT INTO tenants(id,name) VALUES('reservation-a','A'),('reservation-b','B')");
 objects=new Set();bucket={delete:vi.fn(async(key:string)=>{objects.delete(key);})} as unknown as R2Bucket;
});
afterEach(()=>t.raw.close());
function seed(id='orphan',tenant='reservation-a',key=`private/hq-media/${tenant}/${id}.png`,expires='2000-01-01'){
 t.raw.prepare("INSERT INTO hq_media_storage_reservations(id,tenant_id,r2_key,size_bytes,expires_at,last_error) VALUES(?,?,?,10,?,'PURGE_DEFERRED')").run(id,tenant,key,expires);objects.add(key);return key;
}
async function job(id='orphan',tenant='reservation-a',key=`private/hq-media/${tenant}/${id}.png`){
 const j=await enqueueHqMediaCleanup(t.db,{tenantId:tenant,mediaId:`reservation:${id}`,kind:'reservation',subjectId:id,keys:[key]});
 t.raw.prepare("UPDATE hq_media_cleanup_jobs SET created_at='2000-01-01',next_attempt_at='2000-01-01' WHERE id=?").run(j);return j;
}
async function run(j:string,date=now){for(let i=0;i<100;i++){const r=await runHqMediaCleanupJob(t.db,bucket,j,date);if(r!=='continued')return r;}throw Error('no progress');}
it('古い未確定実体と予約を回収し容量を戻す。他組織は保つ',async()=>{
 const key=seed(),other=seed('other','reservation-b');
 expect((await getHqMediaQuota(t.db,'reservation-a')).reservedBytes).toBe(10);
 expect(await run(await job())).toBe('done');expect(objects.has(key)).toBe(false);expect(objects.has(other)).toBe(true);
 expect((await getHqMediaQuota(t.db,'reservation-a')).reservedBytes).toBe(0);
 expect((await getHqMediaQuota(t.db,'reservation-b')).reservedBytes).toBe(10);
 expect(t.raw.prepare("SELECT id FROM hq_media_storage_reservations WHERE id='orphan'").get()).toBeUndefined();
});
it('専用maintenanceで発見し、発見から24時間は待つ',async()=>{
 seed();await runHqMediaMaintenance({DB:t.db,IMAGES:bucket},{now});
 const j=t.raw.prepare("SELECT id FROM hq_media_cleanup_jobs WHERE kind='reservation'").get() as {id:string};
 expect(j).toBeDefined();expect(bucket.delete).not.toHaveBeenCalled();
 t.raw.prepare("UPDATE hq_media_cleanup_jobs SET created_at='2000-01-01',next_attempt_at='2000-01-01' WHERE id=?").run(j.id);
 expect(await run(j.id)).toBe('done');
});
it.each(['future','recent','invalid'])('有効・期限直後・不明の予約%sは消さない',async mode=>{
 const expiry=mode==='invalid'?'invalid':new Date(Date.now()+(mode==='future'?86400000:-3600000)).toISOString();
 const key=seed('orphan','reservation-a',undefined,expiry);
 expect(await run(await job())).toBe('held');expect(objects.has(key)).toBe(true);expect(bucket.delete).not.toHaveBeenCalled();
});
it('確定済み原本があれば消さない',async()=>{
 const key=seed();t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('saved','image','a','image/png',10,?)").run(key);
 expect(await run(await job())).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('別組織のキー・公開キーは消さない',async()=>{
 for(const key of ['private/hq-media/reservation-b/foreign.png','hq-media-published/public.png']){
  const id=crypto.randomUUID();seed(id,'reservation-a',key);expect(await run(await job(id,'reservation-a',key))).toBe('held');
 }expect(bucket.delete).not.toHaveBeenCalled();
});
it('R2失敗では容量を保ち、再開位置からやり直せる',async()=>{
 const key=seed(),j=await job();vi.mocked(bucket.delete).mockRejectedValueOnce(Error('synthetic'));
 expect(await run(j)).toBe('failed');expect((await getHqMediaQuota(t.db,'reservation-a')).reservedBytes).toBe(10);
 expect(await run(j,new Date(Date.now()+7200000))).toBe('done');expect(objects.has(key)).toBe(false);
 expect(await run(j,new Date(Date.now()+7200000))).toBe('held');
});
it('走査中に予約を延長した側が勝てば実体を消さない',async()=>{
 const key=seed(),j=await job();await reserveHqMedia(t.db,'reservation-a',key,10);
 expect(await run(j)).toBe('held');expect(objects.has(key)).toBe(true);expect(bucket.delete).not.toHaveBeenCalled();
});
it('削除着手が勝てば再予約と確定を拒否する',async()=>{
 const key=seed(),j=await job();
 vi.mocked(bucket.delete).mockImplementationOnce(async()=>{
  await expect(reserveHqMedia(t.db,'reservation-a',key,10)).rejects.toMatchObject({code:'HQ_MEDIA_CLEANUP_PENDING'});
  await expect(t.db.batch([reservationFence(t.db,'orphan')])).rejects.toThrow('HQ_MEDIA_RESERVATION_EXPIRED');
  await expect(t.db.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('late','image','a','image/png',10,?)").bind(key).run()).rejects.toThrow('HQ_MEDIA_DELETING');
  objects.delete(key);
 });expect(await run(j)).toBe('done');
});
it('新しい保留実体には作成時点からの猶予を与える',async()=>{
 await retainHqMediaObject(t.db,'reservation-a','private/hq-media/reservation-a/new.png',10);
 const r=t.raw.prepare('SELECT expires_at FROM hq_media_storage_reservations').get() as {expires_at:string};
 expect(new Date(r.expires_at).getTime()).toBeGreaterThan(Date.now());
});

it.each(['renew','commit'])('走査の途中で%sが先に確定すれば削除を止める',async action=>{
 const key=seed(),j=await job();let fired=false;
 const sqls=new WeakMap<object,string>();
 const db=new Proxy(t.db,{get(target,prop){
  if(prop==='prepare')return (sql:string)=>{
   const wrap=(statement:D1PreparedStatement):D1PreparedStatement=>new Proxy(statement,{get(stmt,p){
    if(p==='bind')return (...args:unknown[])=>{const bound=wrap(stmt.bind(...args));sqls.set(bound,sql);return bound;};
    const value=Reflect.get(stmt,p);return typeof value==='function'?value.bind(stmt):value;
   }});
   const statement=wrap(target.prepare(sql));sqls.set(statement,sql);return statement;
  };
  if(prop==='batch')return async(statements:D1PreparedStatement[])=>{
   if(!fired && statements.some(s=>sqls.get(s)?.startsWith('WITH tokens'))){
    fired=true;
    if(action==='renew')await reserveHqMedia(t.db,'reservation-a',key,10);
    else t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('winner','image','a','image/png',10,?)").run(key);
   }
   return target.batch(statements);
  };
  const value=Reflect.get(target,prop);return typeof value==='function'?value.bind(target):value;
 }});
 for(let i=0;i<100;i++){const result=await runHqMediaCleanupJob(db,bucket,j,now);if(result!=='continued')break;}
 expect(fired).toBe(true);expect(bucket.delete).not.toHaveBeenCalled();expect(objects.has(key)).toBe(true);
});
it('Freeの起動上限で途中の表を保存し次の起動から再開する',async()=>{
 const {purgeInvocationBudget}=await import('./hq-media-invocation.js');
 const key=seed(),j=await job(),budget=purgeInvocationBudget(t.db,'free');
 expect(await runHqMediaCleanupJob(budget.db,budget.bucket(bucket),j,now,budget)).toBe('continued');
 expect(budget.used).toBeLessThanOrEqual(20);
 const saved=t.raw.prepare('SELECT scan_json FROM hq_media_cleanup_jobs WHERE id=?').get(j) as {scan_json:string};
 expect(JSON.parse(saved.scan_json).tableIndex).toBeGreaterThan(0);
 expect(objects.has(key)).toBe(true);expect(await run(j)).toBe('done');expect(objects.has(key)).toBe(false);
});
it('起動時刻だけが過去でも発見から24時間未満なら予約と実体を保つ',async()=>{
 const key=seed(),j=await job();
 t.raw.prepare("UPDATE hq_media_cleanup_jobs SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(j);
 expect(await run(j)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();expect(objects.has(key)).toBe(true);
 expect(t.raw.prepare("SELECT id FROM hq_media_storage_reservations WHERE id='orphan'").get()).toBeDefined();
});
it('発見時に次回実行を24時間後へ設定し、待機中は試行数も保留数も増やさない',async()=>{
 seed();const before=Date.now();await runHqMediaMaintenance({DB:t.db,IMAGES:bucket},{now});
 const j=t.raw.prepare("SELECT id,next_attempt_at FROM hq_media_cleanup_jobs WHERE kind='reservation'").get() as {id:string;next_attempt_at:string};
 expect(new Date(j.next_attempt_at).getTime()).toBeGreaterThanOrEqual(before+86400000);
 expect(await run(j.id,new Date(before+3600000))).toBe('held');
 expect(t.raw.prepare('SELECT attempts,hold_count FROM hq_media_cleanup_jobs WHERE id=?').get(j.id)).toEqual({attempts:0,hold_count:0});
 expect(bucket.delete).not.toHaveBeenCalled();
});
it('発見優先の回に新しい待機予約があっても既存の期限済みジョブを進める',async()=>{
 const key=seed('ready'),j=await job('ready');seed('new');
 const discoverFirst=new Date(Math.ceil(Date.now()/600000)*600000);
 const result=await runHqMediaMaintenance({DB:t.db,IMAGES:bucket},{now:discoverFirst});
 expect(result.held).toBe(0);
 expect(t.raw.prepare('SELECT attempts FROM hq_media_cleanup_jobs WHERE id=?').get(j)).toEqual({attempts:1});
 expect(t.raw.prepare("SELECT id FROM hq_media_cleanup_jobs WHERE subject_id='new'").get()).toBeDefined();
 expect(result.done+result.continued).toBe(1);
 if(result.continued)expect(await run(j,discoverFirst)).toBe('done');
 expect(objects.has(key)).toBe(false);
});
