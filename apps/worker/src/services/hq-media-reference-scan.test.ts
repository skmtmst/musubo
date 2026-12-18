import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {purgeInvocationBudget} from './hq-media-invocation.js';
import {createReferenceScan,referenceScanChunk,type ReferenceScan} from './hq-media-reference-scan.js';

let t:SqliteD1,bucket:R2Bucket;
const context={jobId:'scan-job',tenantId:'cursor-tenant',mediaId:'asset-unique-original',keys:['private/hq-media/cursor-tenant/original.png'],identity:true};
beforeEach(()=>{
  t=createTestD1({foreignKeys:true});
  t.raw.exec("INSERT INTO tenants(id,name) VALUES('cursor-tenant','fixture'),('other-cursor','other');INSERT INTO hq_media_cleanup_jobs(id,tenant_id,media_id,kind,subject_id,keys_json,state) VALUES('scan-job','cursor-tenant','asset-unique-original','media','subject','[]','scanning')");
  bucket={list:vi.fn(async()=>({objects:[],truncated:false})),get:vi.fn(async()=>null)} as unknown as R2Bucket;
});
afterEach(()=>t.raw.close());
async function invocation(scan:ReferenceScan){
  const budget=purgeInvocationBudget(t.db,'free');
  while(budget.remaining>6 && scan.stage!=='ready'){
    scan=await referenceScanChunk(budget.db,bucket,context,scan);
    await budget.db.prepare('UPDATE hq_media_cleanup_jobs SET scan_json=? WHERE id=?').bind(JSON.stringify(scan),context.jobId).run();
  }
  expect(budget.used).toBeLessThanOrEqual(20);
  return JSON.parse((t.raw.prepare('SELECT scan_json FROM hq_media_cleanup_jobs WHERE id=?').get(context.jobId) as {scan_json:string}).scan_json) as ReferenceScan;
}
it('上限内で止め、表の続きから別の起動で進める',async()=>{
  let scan=await createReferenceScan(t.db,context);
  scan=await invocation(scan);expect(scan.stage).not.toBe('ready');expect(scan.tableIndex).toBeGreaterThan(0);
  const first=scan.tableIndex;
  scan=await invocation(scan);expect(scan.tableIndex).toBeGreaterThan(first);
  for(let i=0;i<300 && scan.stage!=='ready';i++)scan=await invocation(scan);
  expect(scan.stage).toBe('ready');
});
it('走査した後の表へ新しい参照が追加されたらdirty行を再確認する',async()=>{
  let scan=await createReferenceScan(t.db,context);
  while(scan.stage==='tables')scan=await invocation(scan);
  t.raw.prepare("INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json) VALUES('late-reference','cursor-tenant','late-request','actor',?)").run(JSON.stringify({image:context.keys[0]}));
  expect(t.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_reference_dirty WHERE job_id=?').get(context.jobId)).not.toEqual({n:0});
  scan.stage='dirty';
  await expect(invocation(scan)).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
it('他統括の送信履歴を除き、同じ表を25行ずつ再開して末尾の参照を見つける',async()=>{
  t.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('scan-shop','scan-channel','fixture','','','cursor-tenant'),('other-shop','other-channel','other','','','other-cursor');INSERT INTO friends(id,line_user_id,line_account_id) VALUES('scan-friend','scan-user','scan-shop'),('other-friend','other-user','other-shop')");
  const insert=t.raw.prepare("INSERT INTO messages_log(id,friend_id,line_account_id,direction,message_type,content) VALUES(?,?,?,'outgoing','text',?)");
  t.raw.transaction(()=>{for(let i=0;i<1000;i++){
    insert.run(`synthetic-target-${i}`,'scan-friend','scan-shop','synthetic nonpersonal text');
    insert.run(`synthetic-other-${i}`,'other-friend','other-shop',context.keys[0]);
  }})();
  let scan=await createReferenceScan(t.db,context),ticks=0,calls=0,statements=0,maximum=0;const started=performance.now();
  while(scan.stage!=='ready' && ticks<400){
    const budget=purgeInvocationBudget(t.db,'free');
    while(budget.remaining>6 && scan.stage!=='ready'){
      scan=await referenceScanChunk(budget.db,bucket,context,scan);
      await budget.db.prepare('UPDATE hq_media_cleanup_jobs SET scan_json=? WHERE id=?').bind(JSON.stringify(scan),context.jobId).run();
    }
    ticks++;calls+=budget.used;statements+=budget.statements;maximum=Math.max(maximum,budget.used);
  }
  expect(scan.stage).toBe('ready');expect(scan.rows).toBeLessThan(1500);expect(maximum).toBeLessThanOrEqual(20);
  console.info('HQ_MEDIA_SYNTHETIC_SCAN',{messages:2000,ticks,calls,statements,maximum,rows:scan.rows,elapsedMs:Math.round(performance.now()-started)});
  // 前に読み終えた表の末尾に追加した参照もdirty cursorで見つける。
  insert.run('synthetic-target-last','scan-friend','scan-shop',context.keys[0]);
  scan.stage='dirty';await expect(referenceScanChunk(t.db,bucket,context,scan)).rejects.toMatchObject({code:'MEDIA_IN_USE'});
});
