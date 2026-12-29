import {expect,it} from 'vitest';
import {createSwitchFixture,slotSettings} from '../test-utils/visit-stamp-switch-fixture.js';
import {processRestaurantEvents} from './restaurant-events.js';
import {reconcileStampVisit} from './visit-stamps.js';
import type {Env} from '../worker-env.js';
it.each(['completed','pending','missing','queued','other-store','other-friend','scoped-friend','later-version'] as const)('失敗上限の印は台帳の完了だけで回復する: %s',async state=>{
 const fx=await createSwitchFixture();
 try {
 fx.f.raw.exec(`INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','見本');
 INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','見本店','STORE','shop');`);
 const card=await fx.legacyCard('見本カード',slotSettings(20,{completion:'repeat'}));fx.friend('friend');await fx.upgrade();
 fx.f.raw.exec(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid)
 VALUES('visit','store','walk_in','見本',1,datetime('now','-1 hour'),datetime('now'),'visited','U-friend');`);
 await reconcileStampVisit(fx.f.db,'restaurant','visit');
 fx.f.raw.exec(`INSERT INTO rt_reservation_events(id,store_id,reservation_id,event_type,reservation_version,occurred_at,request_id,payload_json,line_account_id,friend_id) SELECT 'event','store','visit','restaurant.arrived',customer_version,datetime('now'),'request','{}','shop','friend' FROM rt_reservations WHERE id='visit';
 INSERT OR IGNORE INTO rt_reservation_event_receipts(event_id,consumer_key) VALUES('event','visit_stamp_queue');
 DELETE FROM visit_stamp_visit_queue;UPDATE rt_reservation_event_receipts SET status='succeeded';
 UPDATE rt_reservation_event_receipts SET status='failed',attempt_count=50 WHERE consumer_key='visit_stamp_queue';`);
 const before=fx.f.raw.prepare('SELECT SUM(delta) n FROM visit_stamp_entries').get();
 if(state==='pending')fx.f.raw.exec("UPDATE visit_stamp_award_operations SET status='pending' WHERE source_entry_id IN(SELECT id FROM visit_stamp_entries WHERE kind='visit')");
 if(state==='missing')fx.f.raw.exec("UPDATE visit_stamp_entries SET visit_key='unknown'");
 if(state==='queued')fx.f.raw.exec("INSERT INTO visit_stamp_visit_queue(kind,visit_id) VALUES('restaurant','visit')");
 if(state==='other-store')fx.f.raw.exec("UPDATE rt_reservation_events SET line_account_id=NULL");
 if(state==='other-friend')fx.f.raw.exec("UPDATE rt_reservation_events SET friend_id=NULL");
 if(state==='scoped-friend')fx.f.raw.exec("UPDATE friends SET line_user_id='musubo-scope:friend:U-friend' WHERE id='friend'");
 if(state==='later-version')fx.f.raw.exec("UPDATE rt_reservations SET guest_count=2,customer_version=customer_version+1 WHERE id='visit'");
 await processRestaurantEvents({DB:fx.f.db,DEPLOY_ENV:'test',RESTAURANT_TEST_ENABLED:'true'} as Env['Bindings']);
 expect(fx.f.raw.prepare("SELECT DISTINCT status FROM rt_reservation_event_receipts WHERE consumer_key='visit_stamp_queue'").all()).toEqual([{status:['completed','scoped-friend'].includes(state)?'succeeded':'failed'}]);
 expect(fx.f.raw.prepare('SELECT SUM(delta) n FROM visit_stamp_entries').get()).toEqual(before);
 }finally{fx.f.raw.close();}
});
