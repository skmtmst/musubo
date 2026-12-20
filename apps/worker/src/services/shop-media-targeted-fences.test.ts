import {expect,it} from 'vitest';
import {shopFenceReferences} from './shop-media-plan.js';
import {createTestD1} from '../test-utils/d1-sqlite.js';
it('参照triggerは明示した保存先だけに限定し、ログや監査へ付けない',()=>{
 const t=createTestD1();try{
  const refs=t.raw.prepare("SELECT name,tbl_name FROM sqlite_master WHERE type='trigger' AND name GLOB 'shop_media_ref_*'").all() as {name:string;tbl_name:string}[];
  expect(refs.map(r=>r.tbl_name).sort()).toEqual(shopFenceReferences.flatMap(r=>[r.table,r.table]).sort());
  for(const table of ['messages_log','incoming_webhook_queue','audit_events','operation_audit','webhook_interaction_logs','ec_events','friends'])expect(refs.some(r=>r.tbl_name===table)).toBe(false);
 }finally{t.raw.close();}
});

it.each([
 ['friend_bulk_runs','operation_json'],['friend_bulk_runs','execution_plan_json'],['rich_menu_areas','action_data'],
 ['platform_announcements','body'],['recipes','items_json'],['form_submissions','data'],
 ['outgoing_webhook_deliveries','body_json'],['operation_notification_outbox','payload_json'],['instagram_outbound_messages','content'],
 ['hq_support_messages','body'],['hq_support_requests','body'],['hq_support_reply_drafts','body'],
 ['broadcasts','message_options_json'],['workflow_steps','input_json'],['manual_links','url'],
])('再走査後の%s.%sの保存も削除中は拒否する',(table,column)=>{
 const t=createTestD1();try{
  t.raw.exec(`INSERT INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,state,tokens_json,keys_json,next_attempt_at) VALUES('j','a','t','m','version','v','g','deleting','["media/a/final/old.png"]','[]','2030-01-01')`);
  expect(()=>t.raw.prepare(`INSERT INTO "${table}"("${column}") VALUES(?)`).run(JSON.stringify({uri:'https://image.test/media/a/final/old%2epng'}))).toThrow('SHOP_MEDIA_DELETING');
 }finally{t.raw.close();}
});
