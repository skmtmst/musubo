import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';
let db: Database.Database;
const credit=`INSERT INTO booking_makeup_credits(id,line_account_id,friend_id,source_event_booking_id,source_event_id,expires_at,granted_by,created_at,rule_snapshot_json)
 VALUES('credit','a','f','booking','class','2030-02-10','system','2029-12-01','{}')`;
beforeEach(()=>{
 db=new Database(':memory:');db.exec(readFileSync(new URL('../bootstrap.sql',import.meta.url),'utf8'));db.pragma('foreign_keys = ON');
 db.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','A','synthetic','synthetic');
 INSERT INTO friends(id,line_user_id,line_account_id) VALUES('f','Uf','a');
 INSERT INTO events(id,line_account_id,name,is_published) VALUES('class','a','教室',1);
 INSERT INTO event_slots(id,event_id,starts_at,ends_at) VALUES('slot','class','2030-01-10','2030-01-11');
 INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json)
 VALUES('plan','a','ticket','券',0,1,365,'[]','on_sale','staff','2029-01-01','key','{}');
 INSERT INTO booking_entitlements(id,line_account_id,friend_id,kind,name,remaining,valid_from,expires_at,created_at,updated_at,plan_id)
 VALUES('pass','a','f','ticket','券',1,'2029-01-01','2031-01-01','2029-01-01','2029-01-01','plan');
 INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at) VALUES('booking','a','class','slot','f','requested','2029-01-01');
 INSERT INTO event_booking_entitlement_uses(event_booking_id,event_booking_id_history,line_account_id,event_id,slot_id,starts_at,entitlement_id,period_start,period_end,operation_key,created_at,updated_at)
 VALUES('booking','booking','a','class','slot','2030-01-10','pass','2030-01-01','2030-02-01','use','2029-01-01','2029-01-01');`);
});
afterEach(()=>db.close());
function confirm(){db.exec("UPDATE event_bookings SET status='confirmed' WHERE id='booking'");}
function remaining(){return db.prepare('SELECT remaining FROM booking_entitlements').get();}
test('unconsumed selections cannot create or link makeup credits',()=>{
 expect(()=>db.exec(credit)).toThrow('makeup_entitlement_conflict');
 expect(remaining()).toEqual({remaining:1});
});
test('a makeup credit prevents a return even before the use is linked',()=>{
 confirm();db.exec(credit);
 expect(()=>db.exec("UPDATE event_booking_entitlement_uses SET returned_at='2030-01-01'")).toThrow('makeup_entitlement_conflict');
 db.exec("UPDATE event_booking_entitlement_uses SET makeup_credit_id='credit'");
 expect(()=>db.exec("UPDATE event_booking_entitlement_uses SET returned_at='2030-01-01'")).toThrow('makeup_entitlement_conflict');
 expect(remaining()).toEqual({remaining:0});
});
test('a return prevents both credit insertion and linking an existing credit',()=>{
 confirm();db.exec("UPDATE event_booking_entitlement_uses SET returned_at='2030-01-01'");
 expect(()=>db.exec(credit)).toThrow('makeup_entitlement_conflict');
 db.exec(credit.replace("'booking','class'","NULL,'class'"));
 expect(()=>db.exec("UPDATE event_booking_entitlement_uses SET makeup_credit_id='credit'")).toThrow('makeup_entitlement_conflict');
 expect(()=>db.exec("UPDATE booking_makeup_credits SET source_event_booking_id='booking' WHERE id='credit'")).toThrow('makeup_entitlement_conflict');
 expect(remaining()).toEqual({remaining:1});
});
test('a single update cannot set both return and makeup; failed batches roll back',()=>{
 confirm();
 expect(()=>db.transaction(()=>{db.exec(credit);db.exec("UPDATE event_booking_entitlement_uses SET returned_at='2030-01-01',makeup_credit_id='credit'");})()).toThrow('makeup_entitlement_conflict');
 expect(db.prepare('SELECT COUNT(*) n FROM booking_makeup_credits').get()).toEqual({n:0});
 expect(remaining()).toEqual({remaining:0});
});
test('ordinary consumption and a return without makeup still work exactly once',()=>{
 confirm();expect(remaining()).toEqual({remaining:0});
 db.exec("UPDATE event_booking_entitlement_uses SET returned_at='2030-01-01';UPDATE event_booking_entitlement_uses SET returned_at='2030-01-01'");
 expect(remaining()).toEqual({remaining:1});
});
test('an unconsumed use cannot link a sourceless credit or insert both return and makeup',()=>{
 db.exec(credit.replace("'booking','class'","NULL,'class'"));
 expect(()=>db.exec("UPDATE event_booking_entitlement_uses SET makeup_credit_id='credit'")).toThrow('makeup_entitlement_conflict');
 db.exec('DELETE FROM event_booking_entitlement_uses');
 expect(()=>db.exec(`INSERT INTO event_booking_entitlement_uses(event_booking_id,event_booking_id_history,line_account_id,event_id,slot_id,starts_at,entitlement_id,period_start,period_end,operation_key,created_at,updated_at,returned_at,makeup_credit_id)
 VALUES('booking','booking','a','class','slot','2030-01-10','pass','2030-01-01','2030-02-01','use','2029-01-01','2029-01-01','2030-01-01','credit')`)).toThrow('makeup_entitlement_conflict');
 expect(remaining()).toEqual({remaining:1});
});
test('guard lookups use booking keys instead of scanning all uses or credits',()=>{
 for(const query of [
  "SELECT 1 FROM booking_makeup_credits WHERE used_event_booking_id='booking'",
  "SELECT 1 FROM booking_makeup_credits WHERE source_event_booking_id IN('booking','history')",
  "SELECT 1 FROM event_booking_entitlement_uses WHERE (event_booking_id='booking' OR event_booking_id_history='booking') AND (consumed_at IS NULL OR returned_at IS NOT NULL)",
 ]){
  const plan=db.prepare(`EXPLAIN QUERY PLAN ${query}`).all() as {detail:string}[];
  expect(plan.some(row=>row.detail.includes('SEARCH'))).toBe(true);
  expect(plan.some(row=>row.detail.includes('SCAN '))).toBe(false);
 }
});

test.each(['insert','update'])('a use already linked to a different credit rejects another source credit (%s)',mode=>{
 confirm();db.exec(credit.replace("'booking','class'","NULL,'class'"));
 db.exec("UPDATE event_booking_entitlement_uses SET makeup_credit_id='credit'");
 const second=credit.replace("'credit'","'second'");
 if(mode==='insert')expect(()=>db.exec(second)).toThrow('makeup_entitlement_conflict');
 else{
  db.exec(second.replace("'booking','class'","NULL,'class'"));
  expect(()=>db.exec("UPDATE booking_makeup_credits SET source_event_booking_id='booking' WHERE id='second'")).toThrow('makeup_entitlement_conflict');
 }
 // Linking the original manual grant back to its source is a legitimate repair.
 db.exec("UPDATE booking_makeup_credits SET source_event_booking_id='booking' WHERE id='credit'");
});

test.each(['insert','update'])('replacement bookings cannot create another credit, before or after restoration (%s)',mode=>{
 confirm();db.exec(credit.replace("'booking','class'","NULL,'class'"));
 db.exec("UPDATE booking_makeup_credits SET status='used',used_event_booking_id='booking' WHERE id='credit'");
 const second=credit.replace("'credit'","'second'");
 if(mode==='update')db.exec(second.replace("'booking','class'","NULL,'class'"));
 const write=()=>db.exec(mode==='insert'?second:"UPDATE booking_makeup_credits SET source_event_booking_id='booking' WHERE id='second'");
 expect(write).toThrow('makeup_entitlement_conflict');
 db.exec(`UPDATE booking_makeup_credits SET status='open',used_event_booking_id=NULL WHERE id='credit';
  UPDATE event_bookings SET event_snapshot_json='{"makeupCreditId":"credit"}' WHERE id='booking'`);
 expect(write).toThrow('makeup_entitlement_conflict');
 expect(db.prepare("SELECT status,expires_at FROM booking_makeup_credits WHERE id='credit'").get()).toEqual({status:'open',expires_at:'2030-02-10'});
});
