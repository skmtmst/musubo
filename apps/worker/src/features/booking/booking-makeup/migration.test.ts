import Database from 'better-sqlite3';
import {readFileSync} from 'node:fs';
import {afterEach,expect,it} from 'vitest';
const raw=new Database(':memory:');afterEach(()=>raw.close());
const migration=(name:string)=>readFileSync(new URL('../../../../../../packages/db/migrations/'+name,import.meta.url),'utf8');
it('828を既存の振替へ適用しても権利と821の返却防止を保ち、削除中は復元しない',()=>{
 raw.exec(`CREATE TABLE line_accounts(id TEXT PRIMARY KEY);CREATE TABLE friends(id TEXT PRIMARY KEY,line_account_id TEXT);
 CREATE TABLE events(id TEXT PRIMARY KEY,line_account_id TEXT);CREATE TABLE event_slots(id TEXT PRIMARY KEY,starts_at TEXT);
 CREATE TABLE event_bookings(id TEXT PRIMARY KEY,line_account_id TEXT,status TEXT,slot_id TEXT,cancelled_by TEXT,event_snapshot_json TEXT);
 CREATE TABLE booking_entitlements(id TEXT PRIMARY KEY);
 CREATE TABLE event_booking_entitlement_uses(event_booking_id TEXT,event_booking_id_history TEXT,entitlement_id TEXT,consumed_at TEXT,returned_at TEXT,makeup_credit_id TEXT);
 CREATE TABLE operation_audit(id TEXT PRIMARY KEY,friend_id TEXT,target_kind TEXT,action TEXT);`);
 raw.exec(migration('709_booking_makeup_credits.sql'));
 raw.exec(migration('821_booking_makeup_entitlement_guard.sql'));
 raw.exec(`INSERT INTO line_accounts VALUES('a');INSERT INTO friends VALUES('f','a');INSERT INTO events(id,line_account_id) VALUES('e','a');
 INSERT INTO event_slots VALUES('s','2099-01-01T00:00:00Z');
 INSERT INTO event_bookings(id,line_account_id,status,slot_id,cancelled_by) VALUES('b','a','confirmed','s','admin');
 INSERT INTO booking_makeup_credits(id,line_account_id,friend_id,source_event_id,expires_at,status,used_event_booking_id,granted_by,created_at,rule_snapshot_json)
 VALUES('c','a','f','e','2099-02-01T00:00:00Z','used','b','system','2030-01-01','{}');`);
 const before=raw.prepare('SELECT * FROM booking_makeup_credits').get();
 raw.exec(migration('828_booking_makeup_manual_operations.sql'));
 expect(raw.prepare('SELECT * FROM booking_makeup_credits').get()).toEqual({...before as object,manual_test_mode:null});
 expect(raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='booking_makeup_entitlement_insert_guard'").get()).toBeTruthy();
 raw.exec("INSERT INTO operation_audit VALUES('customer-delete:friend_data:f','f','customer_deletion','retryable')");
 raw.exec("UPDATE event_bookings SET status='cancelled' WHERE id='b'");
 expect(raw.prepare('SELECT status,version FROM booking_makeup_credits').get()).toEqual({status:'used',version:1});
 raw.exec("DELETE FROM operation_audit;UPDATE event_bookings SET status='confirmed' WHERE id='b';UPDATE event_bookings SET status='cancelled' WHERE id='b'");
 expect(raw.prepare('SELECT status,version FROM booking_makeup_credits').get()).toEqual({status:'open',version:2});
});
