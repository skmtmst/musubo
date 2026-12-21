import {expect,it} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
const cases=[
 ['automation_runs','input_event_json',"INSERT INTO automation_runs(id,line_account_id,automation_id,automation_version_id,source_event_id,idempotency_key) VALUES('bench','a','auto','v','e','i')","id='bench'"],
 ['notifications','metadata',"INSERT INTO notifications(id,event_type,title,body,channel) VALUES('bench','e','t','body','in_app')","id='bench'"],
 ['friend_field_values','value_json',"INSERT INTO friend_field_values(friend_id,field_id) VALUES('bench','field')","friend_id='bench'"],
 ['bookings','menu_snapshot_json',"INSERT INTO bookings(id,friend_id,line_account_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES('bench','friend','a','staff','menu','2030-01-01','2030-01-02','2030-01-02','confirmed',0,'2030-01-01')","id='bench'"],
] as const;
it('本物の高頻度表で長文・percent・UUIDの書込予算を守る',()=>{
 const t=createTestD1();try{
  for(const [,,seed] of cases)t.raw.exec(seed);
  const job=t.raw.prepare("INSERT INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,state,tokens_json,keys_json,next_attempt_at) VALUES(?,'a','t',?,'version',?,'g','manual','[]','[]','2030-01-01')");
  const history=t.raw.prepare("INSERT INTO shop_media_publication_history VALUES(?,?,?,'unpublished','2030-01-01')");
  t.raw.transaction(()=>{for(let i=0;i<10000;i++){job.run(`job-${i}`,`media-${i}`,`v-${i}`);history.run(`v-${i}`,`media-${i}`,`media/a/final/unused-${i}.png`);}})();
  const plan=t.raw.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM shop_media_cleanup_jobs WHERE CASE WHEN state IN('scanning','deleting') THEN 1 WHEN state='manual' AND destructive_started=1 THEN 1 ELSE 0 END=1").all() as {detail:string}[];
  expect(plan.map(r=>r.detail).join(' ')).toContain('idx_shop_cleanup_active');
  const metrics=[];
  for(const state of ['idle','scanning','deleting','manual']){
   t.raw.prepare("UPDATE shop_media_cleanup_jobs SET state=?,destructive_started=?,tokens_json='[\"media/a/final/candidate.png\",\"candidate-version\"]' WHERE id='job-0'").run(state==='idle'?'manual':state,state==='manual'?1:0);
   for(const [table,column,,where] of cases){
    const write=t.raw.prepare(`UPDATE ${table} SET ${column}=? WHERE ${where}`);
    for(const size of [2000,20000,100000]){
     const text=JSON.stringify({message:'日本語20%OFF %2e%2f%4D '+'x'.repeat(size-100)+' 12345678-1234-1234-1234-123456789012'});
     const start=performance.now();for(let i=0;i<3;i++)write.run(text+' '.repeat(i));const perWrite=(performance.now()-start)/3;
     metrics.push({state,table,bytes:text.length,ms:Number(perWrite.toFixed(3))});
     // 既定OFF/idleは1回10ms、activeは100KBで100msをローカル回帰の上限とする。
     expect(perWrite,`${state} ${table} ${size}`).toBeLessThan(state==='idle'?10:100);
    }
   }
  }
  console.info('shop real-table load',JSON.stringify(metrics));
 }finally{t.raw.close();}
},60000);
