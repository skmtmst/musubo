import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {enqueueHqMediaCleanup,runHqMediaCleanupJob as runCleanupStep} from './hq-media-cleanup.js';
import {reserveHqMedia} from './hq-media-storage.js';
import {runHqMediaMaintenance} from './hq-media-maintenance.js';

let t:SqliteD1,objects:Map<string,string>,bucket:R2Bucket;
const now=new Date('2030-03-01T00:00:00Z');
beforeEach(()=>{
  t=createTestD1({foreignKeys:true});
  t.raw.exec("INSERT INTO tenants(id,name) VALUES('purge-a','A'),('purge-b','B');INSERT INTO banner_projects(id,tenant_id,name) VALUES('project','purge-a','P')");
  objects=new Map();
  bucket={delete:vi.fn(async(key:string)=>{objects.delete(key);}),head:vi.fn(async(key:string)=>objects.has(key)?{key,size:1}:null),
    list:vi.fn(async()=>({objects:[],truncated:false})),get:vi.fn(async(key:string)=>objects.has(key)?{text:async()=>objects.get(key)!}:null)} as unknown as R2Bucket;
});
afterEach(()=>{vi.useRealTimers();t.raw.close();});
async function runHqMediaCleanupJob(db:D1Database,images:R2Bucket,id:string,date:Date){
  for(let i=0;i<100;i++){
    const result=await runCleanupStep(db,images,id,date);
    if(result!=='continued')return result;
  }
  throw new Error('cleanup progress did not finish');
}
function seed(id='original',key=`private/hq-media/purge-a/${id}.png`,tenantId='purge-a'){
  t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES(?,'image','fixture.png','image/png',1,?)").run(id,key);
  t.raw.prepare("INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES(?,?,?,'upload')").run(`hqm-${id}`,tenantId,id);
  t.raw.prepare("INSERT INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES(?,?,'2030-01-01','manual')").run(`hqm-${id}`,tenantId);
  objects.set(key,'fixture');return key;
}
async function enqueue(id='original',kind:'media'|'publication'|'version'='media',keys?:string[]){
  return enqueueHqMediaCleanup(t.db,{tenantId:'purge-a',mediaId:id,kind,subjectId:kind==='media'?`hqm-${id}`:'publication',keys:keys??[`private/hq-media/purge-a/${id}.png`]});
}
function generation(status='done'){
  t.raw.exec("INSERT INTO banner_images(id,tenant_id,project_id,media_id,source,deleted_at) VALUES('fixture-banner-unique-id','purge-a','project','original','generated','2030-01-01')");
  t.raw.prepare(`INSERT INTO banner_generations(id,tenant_id,project_id,mode,preset_key,aspect_ratio,api_size,quality,final_prompt,requested_count,status,reference_image_id)
    VALUES('generation','purge-a','project','free','fixture','1:1','1024x1024','low','fixture',1,?,'fixture-banner-unique-id')`).run(status);
}
it('外部キーONで完了済み生成の参照を同じ一括処理で外してから消す',async()=>{
  const key=seed();generation();
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('done');
  expect(t.raw.prepare("SELECT reference_image_id FROM banner_generations WHERE id='generation'").get()).toEqual({reference_image_id:null});
  expect(objects.has(key)).toBe(false);expect(t.raw.pragma('foreign_key_check')).toEqual([]);
});
it.each(['queued','running'])('生成が%sで参照していればR2に触らない',async status=>{
  seed();generation(status);
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('複数参照のJSONだけで待機中の生成が参照していても保留する',async()=>{
  seed();generation('queued');
  t.raw.exec("UPDATE banner_generations SET reference_image_id=NULL,reference_images='[{\"imageId\":\"fixture-banner-unique-id\",\"mode\":\"reference\"}]' WHERE id='generation'");
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('参照画像JSONが壊れている生成が同じ統括にあれば未使用にしない',async()=>{
  seed();generation('queued');t.raw.exec("UPDATE banner_generations SET reference_image_id=NULL,reference_images='broken' WHERE id='generation'");
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('90日未満の旧版は保ち、90日後も新しい非公開キーだけを消す',async()=>{
  seed();const key='private/hq-media/purge-a/old-version.png';objects.set(key,'old');
  t.raw.prepare("INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,created_at) VALUES('old','original',2,?,'image/png',1,'2030-01-01')").run(key);
  const job=await enqueueHqMediaCleanup(t.db,{tenantId:'purge-a',mediaId:'original',kind:'version',subjectId:'old',keys:[key]});
  expect(await runHqMediaCleanupJob(t.db,bucket,job,new Date('2030-03-31'))).toBe('held');expect(objects.has(key)).toBe(true);
  expect(await runHqMediaCleanupJob(t.db,bucket,job,new Date('2030-04-01'))).toBe('done');expect(objects.has(key)).toBe(false);
  expect(t.raw.prepare("SELECT id FROM media WHERE id='original'").get()).toBeDefined();
});
it('新しい未知の外部キーがDB確定を妨げるならR2削除前に保留する',async()=>{
  seed();t.raw.exec("CREATE TABLE additional_usage(id TEXT PRIMARY KEY,media_id TEXT REFERENCES media(id));INSERT INTO additional_usage VALUES('other','original')");
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it.each(['banner/legacy.png','hq-media/legacy.png'])('既存の公開キー%sは期限が来ても消さない',async key=>{
  seed('original',key);expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue('original','media',[key]),now)).toBe('held');
  expect(bucket.delete).not.toHaveBeenCalled();
});
it('公開コピーは洗い出し完了の承認前には使用記録がなくても保留する',async()=>{
  seed();const key='hq-media-published/published';objects.set(key,'published');
  t.raw.prepare("INSERT INTO hq_media_publications(id,tenant_id,media_id,r2_key,source_key,size_bytes,state) VALUES('publication','purge-a','original',?,'private/hq-media/purge-a/original.png',1,'withdrawn')").run(key);
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue('original','publication',[key]),now)).toBe('held');
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('予定のkeys_jsonを信用せず、実行時の原本・版から鍵を取り直す',async()=>{
  const old=seed(),job=await enqueue();const current='private/hq-media/purge-a/current.png';objects.set(current,'current');
  t.raw.prepare('UPDATE media SET r2_key=? WHERE id=?').run(current,'original');
  expect(await runHqMediaCleanupJob(t.db,bucket,job,now)).toBe('done');expect(objects.has(current)).toBe(false);expect(objects.has(old)).toBe(true);
});
it('実際のDB削除がトリガーで失敗する場合もR2削除を先行しない',async()=>{
  seed();t.raw.exec("CREATE TRIGGER block_fixture_delete BEFORE DELETE ON media BEGIN SELECT RAISE(ABORT,'fixture-protection'); END");
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('R2削除失敗は容量を戻さず、同じジョブの再試行で完了する',async()=>{
  const key=seed(),job=await enqueue();vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('fixture'));
  expect(await runHqMediaCleanupJob(t.db,bucket,job,now)).toBe('failed');
  expect(t.raw.prepare("SELECT id FROM media WHERE id='original'").get()).toBeDefined();expect(objects.has(key)).toBe(true);
  expect(await runHqMediaCleanupJob(t.db,bucket,job,new Date('2030-03-02'))).toBe('done');expect(objects.has(key)).toBe(false);
});
it('期限切れ予約は同じ実体キーで新しい有効期限を取り、CLEANUP_PENDINGにしない',async()=>{
  const key='private/hq-media/purge-a/retry.png';const id=await reserveHqMedia(t.db,'purge-a',key,10);
  t.raw.prepare("UPDATE hq_media_storage_reservations SET expires_at='2000-01-01',last_error='PURGE_DEFERRED' WHERE id=?").run(id);
  expect(await reserveHqMedia(t.db,'purge-a',key,10)).toBe(id);
});
it('手動で付けたゴミ箱の印は同じ原本の新しいバナーでも外れない',()=>{
  seed();t.raw.exec("INSERT INTO banner_images(id,tenant_id,project_id,media_id,source) VALUES('reuse','purge-a','project','original','generated')");
  expect(t.raw.prepare("SELECT reason FROM hq_media_trash WHERE hq_media_id='hqm-original'").get()).toEqual({reason:'manual'});
});
it('手動ゴミ箱の共有原本も全参照元の削除から30日を数える',async()=>{
  seed();t.raw.exec("INSERT INTO banner_images(id,tenant_id,project_id,media_id,source) VALUES('reuse','purge-a','project','original','generated');UPDATE banner_images SET deleted_at='2030-02-25' WHERE id='reuse'");
  expect(t.raw.prepare("SELECT reason,deleted_at FROM hq_media_trash WHERE hq_media_id='hqm-original'").get()).toEqual({reason:'manual',deleted_at:'2030-02-25'});
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('共有バナーを復元して再削除したら、以前の削除予定を取り消して30日を数え直す',async()=>{
  const key=seed();t.raw.exec("DELETE FROM hq_media_trash;INSERT INTO banner_images(id,tenant_id,project_id,media_id,source) VALUES('one','purge-a','project','original','generated'),('two','purge-a','project','original','generated');UPDATE banner_images SET deleted_at='2029-12-01' WHERE id='one';UPDATE banner_images SET deleted_at='2030-01-01' WHERE id='two'");
  const id=await enqueue();
  t.raw.exec("UPDATE banner_images SET deleted_at=NULL WHERE id='one'");
  expect(t.raw.prepare('SELECT state FROM hq_media_cleanup_jobs WHERE id=?').get(id)).toEqual({state:'canceled'});
  expect(t.raw.prepare('SELECT * FROM hq_media_trash').all()).toHaveLength(0);
  t.raw.exec("UPDATE banner_images SET deleted_at='2030-02-01' WHERE id='one'");
  expect(t.raw.prepare('SELECT deleted_at FROM hq_media_trash').get()).toEqual({deleted_at:'2030-02-01'});
  await enqueue();
  expect(await runHqMediaCleanupJob(t.db,bucket,id,new Date('2030-03-02'))).toBe('held');expect(objects.has(key)).toBe(true);
  expect(await runHqMediaCleanupJob(t.db,bucket,id,new Date('2030-03-03'))).toBe('done');expect(objects.has(key)).toBe(false);
});
it('すでに予定にある先頭の保留行を除き、その後の原本を拾う',async()=>{
  for(let i=0;i<10;i++){
    seed(`held-${i}`);const id=await enqueue(`held-${i}`);
    t.raw.prepare("UPDATE hq_media_cleanup_jobs SET next_attempt_at='2000-01-01',attempts=1 WHERE id=?").run(id);
    t.raw.prepare("INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json) VALUES(?,'purge-a',?,'actor',?)").run(`use-${i}`,`request-${i}`,JSON.stringify({media:`held-${i}`}));
  }
  const key=seed('last');
  let result=await runHqMediaMaintenance({DB:t.db,IMAGES:bucket},{now,limit:1});
  for(let i=0;i<100 && result.continued;i++)result=await runHqMediaMaintenance({DB:t.db,IMAGES:bucket},{now,limit:1});
  expect(result.done).toBe(1);expect(objects.has(key)).toBe(false);
});
it('R2応答を6分待つ間もリースを延長し、別の実行に渡さない',async()=>{
  vi.useFakeTimers();vi.setSystemTime(now);
  seed();const id=await enqueue();let entered!:()=>void,finish!:()=>void;
  const waiting=new Promise<void>(resolve=>{entered=resolve;});
  const release=new Promise<void>(resolve=>{finish=resolve;});
  vi.mocked(bucket.delete).mockImplementationOnce(async key=>{entered();await release;objects.delete(String(key));});
  const running=runHqMediaCleanupJob(t.db,bucket,id,now);
  try{
    await Promise.race([waiting,running.then(result=>{throw new Error('delete was not entered: '+result);})]);
    const before=t.raw.prepare('SELECT lease_token FROM hq_media_cleanup_jobs WHERE id=?').get(id);
    await vi.advanceTimersByTimeAsync(360_000);
    const after=t.raw.prepare('SELECT lease_token,lease_expires_at FROM hq_media_cleanup_jobs WHERE id=?').get(id) as {lease_token:string;lease_expires_at:string};
    expect({lease_token:after.lease_token}).toEqual(before);
    expect(new Date(after.lease_expires_at).getTime()).toBeGreaterThan(now.getTime()+360_000);
    expect(await runHqMediaCleanupJob(t.db,bucket,id,new Date(now.getTime()+360_000))).toBe('held');
  }finally{finish();await running;}
});
it('予定時刻より1時間遅れて実行してもリースは実際の開始時刻から取る',async()=>{
  const key=seed(),id=await enqueue();
  t.raw.exec("UPDATE hq_media_trash SET deleted_at='2000-01-01';UPDATE hq_media_cleanup_jobs SET next_attempt_at='2000-01-01'");
  expect(await runHqMediaCleanupJob(t.db,bucket,id,new Date(Date.now()-3_600_000))).toBe('done');expect(objects.has(key)).toBe(false);
});
it('R2着手後に使用先が追加されたら確定せず、通知を記録する',async()=>{
  const key=seed(),id=await enqueue();
  vi.mocked(bucket.delete).mockImplementationOnce(async()=>{
    objects.delete(key);t.raw.exec("INSERT INTO media_usages(media_id,ref_kind,ref_id) VALUES('original','manual','late-reference')");
  });
  expect(await runHqMediaCleanupJob(t.db,bucket,id,now)).not.toBe('done');
  expect(t.raw.prepare("SELECT id FROM media WHERE id='original'").get()).toBeDefined();
  expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_cleanup_alerts WHERE job_id=?').get(id)).toEqual({n:1});
});
it('R2着手後の失敗は3回で手動判断に止め、再試行を続けない',async()=>{
  seed();const id=await enqueue();vi.mocked(bucket.delete).mockRejectedValue(new Error('synthetic-delete-failed'));
  for(let i=0;i<3;i++)await runHqMediaCleanupJob(t.db,bucket,id,new Date(now.getTime()+i*86_400_000));
  expect(t.raw.prepare('SELECT state,failure_count FROM hq_media_cleanup_jobs WHERE id=?').get(id)).toEqual({state:'manual',failure_count:3});
  const attempts=vi.mocked(bucket.delete).mock.calls.length;
  await runHqMediaCleanupJob(t.db,bucket,id,new Date(now.getTime()+4*86_400_000));
  expect(bucket.delete).toHaveBeenCalledTimes(attempts);
});
it('同じ保留が10回続けば手動判断へ止め、1・3・10回目の理由を残す',async()=>{
  seed();generation('queued');const id=await enqueue();
  for(let i=0;i<10;i++)await runHqMediaCleanupJob(t.db,bucket,id,new Date(now.getTime()+i*86_400_000));
  expect(t.raw.prepare('SELECT state,hold_count FROM hq_media_cleanup_jobs WHERE id=?').get(id)).toEqual({state:'manual',hold_count:10});
  expect(t.raw.prepare('SELECT hold_count FROM hq_media_cleanup_alerts WHERE job_id=? ORDER BY hold_count').all(id)).toEqual([{hold_count:1},{hold_count:3},{hold_count:10}]);
  expect(bucket.delete).not.toHaveBeenCalled();
});

it.each([['job',0],['job',1],['discovery',0],['discovery',1]] as const)('終了組織の古い候補が他組織の掃除を止めない（%s・起動%s）',async(mode,offset)=>{
  seed();if(mode==='job')await enqueue();
  t.raw.exec("UPDATE tenants SET plan_status='canceled',purge_requested_at='2020' WHERE id='purge-a'; UPDATE hq_media_trash SET deleted_at='2000'; UPDATE hq_media_cleanup_jobs SET state='deleting',next_attempt_at='2000'");
  const key='private/hq-media/purge-b/active.png';
  t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('active','image','x','image/png',1,?)").run(key);
  t.raw.exec("INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('h-active','purge-b','active','upload'); INSERT INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES('h-active','purge-b','2001','manual')");
  objects.set(key,'x');
  await enqueueHqMediaCleanup(t.db,{tenantId:'purge-b',mediaId:'active',kind:'media',subjectId:'h-active',keys:[key]});
  await runHqMediaMaintenance({DB:t.db,IMAGES:bucket},{now:new Date(now.getTime()+offset*300_000)});
  expect(t.raw.prepare("SELECT attempts FROM hq_media_cleanup_jobs WHERE tenant_id='purge-b'").get()).toMatchObject({attempts:1});
  if(mode==='job') expect(t.raw.prepare("SELECT attempts FROM hq_media_cleanup_jobs WHERE tenant_id='purge-a'").get()).toMatchObject({attempts:0});
  else expect(t.raw.prepare("SELECT id FROM hq_media_cleanup_jobs WHERE tenant_id='purge-a'").get()).toBeUndefined();
});

it('消し終えた印が残ったまま契約に戻った統括では片付けを止めず、消し終えた統括では止める（全消去と同じ式）',async()=>{
  // 運営の免除に切り替えて印だけ残った統括。全消去はもう走らないので、本部のメディアの片付けを進める。
  t.raw.exec("UPDATE tenants SET plan_status='exempt',data_purged_at='2030-01-01T09:00:00.000+09:00' WHERE id='purge-a'");
  const key=seed();
  expect(await runHqMediaCleanupJob(t.db,bucket,await enqueue(),now)).toBe('done');
  expect(objects.has(key)).toBe(false);
  // 解約して消し終えた統括。残りは全消去の片付けに任せ、片付けの予定も作らない。
  t.raw.exec("UPDATE tenants SET plan_status='canceled' WHERE id='purge-a'");
  const kept=seed('second');
  const id=await enqueue('second');
  expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_cleanup_jobs WHERE id=?').get(id)).toEqual({n:0});
  expect(await runHqMediaCleanupJob(t.db,bucket,id,now)).toBe('held');
  expect(objects.has(kept)).toBe(true);
});

it.each(['exempt','canceled','trialing'])('musubo終了の素材は許可なしで独立清掃しない: %s',async status=>{
  const key=seed();const id=await enqueue();
  t.raw.prepare("UPDATE tenants SET plan_status=? WHERE id='purge-a'").run(status);
  t.raw.exec(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('purge-a','{}','month','ended','2029-01-01','2029-01-01');
    UPDATE tenants SET retention_anchor_at='2030-02-01',purge_requested_at=NULL WHERE id='purge-a'`);
  expect(await runHqMediaCleanupJob(t.db,bucket,id,now)).toBe('held');
  expect(objects.has(key)).toBe(true);expect(bucket.delete).not.toHaveBeenCalled();
  expect(t.raw.prepare("SELECT id FROM media WHERE id='original'").get()).toBeDefined();
});

it('明示許可があればmusubo終了後の素材も独立清掃できる',async()=>{
  const key=seed();const id=await enqueue();
  t.raw.exec(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('purge-a','{}','month','ended','2029-01-01','2029-01-01');
    UPDATE tenants SET retention_anchor_at='2030-02-01' WHERE id='purge-a'`);
  let result;
  for(let i=0;i<100;i++){
    result=await runCleanupStep(t.db,bucket,id,now,undefined,true);
    if(result!=='continued')break;
  }
  expect(result).toBe('done');expect(objects.has(key)).toBe(false);
});

it('再開手続き中の素材は許可ありでも独立清掃しない',async()=>{
  const key=seed();const id=await enqueue();
  t.raw.exec(`INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('pending-line','purge-a','pending','LINE','token','secret');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,resumption_requested_at,created_at,updated_at,resumption_consented_at,resumption_offer_json,resumption_line_account_id,resumption_friend_count,resumption_friend_measured_on)
    VALUES('purge-a','{}','month','ended','2029-02-01','2029-01-01','2029-01-01','2029-02-01','{}','pending-line',0,'2029-02-01');
    UPDATE tenants SET retention_anchor_at='2029-01-01',purge_requested_at='2029-01-01' WHERE id='purge-a'`);
  expect(await runCleanupStep(t.db,bucket,id,now,undefined,true)).toBe('held');
  expect(objects.has(key)).toBe(true);expect(bucket.delete).not.toHaveBeenCalled();
});

it.each(['active','past_due'])('旧プランが現役なら日常の素材清掃は続ける: %s',async status=>{
  const key=seed();const id=await enqueue();
  t.raw.prepare("UPDATE tenants SET plan_status=? WHERE id='purge-a'").run(status);
  t.raw.exec(`INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('purge-a','{}','month','ended','2029-01-01','2029-01-01')`);
  expect(await runHqMediaCleanupJob(t.db,bucket,id,now)).toBe('done');
  expect(objects.has(key)).toBe(false);
});
it.each(['due','discover'])('素材候補から再開手続き中の会社を除き次の会社を進める: %s',async path=>{
  const pendingKey=seed();
  if(path==='due')await enqueue();
  const readyKey=seed('next','private/hq-media/purge-b/next.png','purge-b');
  t.raw.exec(`INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('pending-line','purge-a','pending','LINE','token','secret');
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,resumption_requested_at,created_at,updated_at,resumption_consented_at,resumption_offer_json,resumption_line_account_id,resumption_friend_count,resumption_friend_measured_on)
    VALUES('purge-a','{}','month','ended','2029-02-01','2029-01-01','2029-01-01','2029-02-01','{}','pending-line',0,'2029-02-01')`);
  if(path==='due')await enqueueHqMediaCleanup(t.db,{tenantId:'purge-b',mediaId:'next',kind:'media',subjectId:'hqm-next',keys:[readyKey]});
  const date=path==='due'?new Date(now.getTime()+300_000):now;
  let finished=false;
  for(let step=0;step<100;step++){
    const result=await runHqMediaMaintenance({DB:t.db,IMAGES:bucket,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:date});
    if(result.done){finished=true;break;}
  }
  expect(finished).toBe(true);
  await runHqMediaMaintenance({DB:t.db,IMAGES:bucket,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:date});
  expect(objects.has(pendingKey)).toBe(true);expect(objects.has(readyKey)).toBe(false);
  expect(t.raw.prepare("SELECT attempts FROM hq_media_cleanup_jobs WHERE tenant_id='purge-a'").all())
    .toEqual(path==='due'?[{attempts:0}]:[]);
});
