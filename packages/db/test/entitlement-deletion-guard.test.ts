import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';

let db: Database.Database;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8'));
  db.pragma('foreign_keys = ON');
  db.exec(`
    INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token) VALUES('a','店','a','test','test');
    INSERT INTO friends(id,line_user_id,line_account_id) VALUES('f','Uf','a'),('other','Uother','a');
    INSERT INTO staff(id,line_account_id,name,display_name) VALUES('s','a','担当','担当');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price,concurrent_capacity) VALUES('m','a','授業',30,0,100);
    INSERT INTO booking_pass_plans(id,line_account_id,kind,name,price,count,valid_days,event_target_scope_json,status,created_by,created_at,idempotency_key,request_json)
      VALUES('p','a','ticket','券',0,1,3650,'[]','on_sale','staff','2026','p','{}');
    INSERT INTO booking_entitlements(id,line_account_id,friend_id,plan_id,kind,name,remaining,valid_from,expires_at,created_at,updated_at)
      VALUES('e','a','f','p','ticket','券',1,'2026-01-01T00:00:00Z','2031-01-01T00:00:00Z','2026','2026');
    INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
      VALUES('b','a','f','s','m','2030-01-10T01:00:00Z','2030-01-10T01:30:00Z','2030-01-10T01:30:00Z','requested',0,'2026');
    INSERT INTO booking_entitlement_uses(booking_id,booking_id_history,entitlement_id,period_start,period_end)
      VALUES('b','b','e','2030-01-01T00:00:00Z','2030-02-01T00:00:00Z');
    INSERT INTO events(id,line_account_id,name,is_published,lifecycle_status) VALUES('event','a','クラス',1,'published');
    INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity,is_active)
      VALUES('slot','event','2030-01-11T01:00:00Z','2030-01-11T02:00:00Z',100,1);
    INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key)
      VALUES('eb','a','event','slot','f','requested','2026','eb');
    INSERT INTO event_booking_entitlement_uses(event_booking_id,event_booking_id_history,line_account_id,event_id,slot_id,starts_at,entitlement_id,period_start,period_end,operation_key,created_at,updated_at)
      VALUES('eb','eb','a','event','slot','2030-01-11T01:00:00Z','e','2030-01-01T00:00:00Z','2030-02-01T00:00:00Z','use:eb','2026','2026');
  `);
});
afterEach(() => db.close());
function deletion(action = 'deleting', friend = 'f', kind = 'friend_data') {
  db.prepare(`INSERT INTO operation_audit(id,target_kind,target_id,action,friend_id,detail_json)
    VALUES(?,'customer_deletion',?,?,?,'{"accountId":"a","leaseUntil":0}')`)
    .run(`customer-delete:${kind}:${friend}`, friend, action, friend);
}
function balance() { return db.prepare('SELECT remaining FROM booking_entitlements WHERE id=?').pluck().get('e'); }
const paths = ['regular approval', 'event approval', 'regular immediate', 'event immediate', 'regular direct consume'] as const;
function consume(path: typeof paths[number]) {
  if (path === 'regular approval') db.exec("UPDATE bookings SET status='confirmed' WHERE id='b'");
  if (path === 'event approval') db.exec("UPDATE event_bookings SET status='confirmed' WHERE id='eb'");
  if (path === 'regular immediate') {
    db.exec("DELETE FROM booking_entitlement_uses; UPDATE bookings SET status='confirmed' WHERE id='b'");
    db.exec("INSERT INTO booking_entitlement_uses(booking_id,booking_id_history,entitlement_id,period_start,period_end) VALUES('b','b','e','2030-01-01T00:00:00Z','2030-02-01T00:00:00Z')");
  }
  if (path === 'event immediate') {
    db.exec("DELETE FROM event_booking_entitlement_uses; UPDATE event_bookings SET status='confirmed' WHERE id='eb'");
    db.exec(`INSERT INTO event_booking_entitlement_uses(event_booking_id,event_booking_id_history,line_account_id,event_id,slot_id,starts_at,entitlement_id,period_start,period_end,operation_key,created_at,updated_at)
      VALUES('eb','eb','a','event','slot','2030-01-11T01:00:00Z','e','2030-01-01T00:00:00Z','2030-02-01T00:00:00Z','use:eb','2026','2026')`);
  }
  if (path === 'regular direct consume') db.exec("UPDATE booking_entitlement_uses SET consumed_at='2026-12-21' WHERE booking_id='b'");
}
test.each(paths)('%s: deletion blocks consumption and the enclosing transaction rolls back', path => {
  deletion();
  expect(() => db.transaction(() => consume(path))()).toThrow('entitlement_unavailable');
  expect(balance()).toBe(1);
  expect(db.prepare("SELECT count(*) FROM booking_entitlement_events WHERE action='consume'").pluck().get()).toBe(0);
  expect(db.prepare("SELECT status FROM bookings WHERE id='b'").pluck().get()).toBe('requested');
  expect(db.prepare("SELECT status FROM event_bookings WHERE id='eb'").pluck().get()).toBe('requested');
});
test.each(['deleting', 'retryable'])('%s: a stale lease or retry never reopens consumption', action => {
  deletion(action);
  expect(() => consume('regular approval')).toThrow('entitlement_unavailable');
  expect(() => consume('event approval')).toThrow('entitlement_unavailable');
  expect(balance()).toBe(1);
});
test.each(['unrelated friend', 'form deletion', 'completed deletion', 'no deletion'])('%s does not stop the owner using a ticket', state => {
  if (state === 'unrelated friend') deletion('deleting','other');
  if (state === 'form deletion') deletion('deleting','f','form_response');
  if (state === 'completed deletion') deletion('deleted');
  consume('regular approval');
  expect(balance()).toBe(0);
});
test('monthly manual grants are guarded too, and unrelated entitlement updates remain possible', () => {
  db.exec("UPDATE booking_entitlements SET kind='monthly',remaining=NULL,monthly_limit=1 WHERE id='e'");
  deletion();
  db.exec("UPDATE booking_entitlements SET name='変更できる' WHERE id='e'");
  expect(() => consume('regular approval')).toThrow('entitlement_unavailable');
  expect(() => consume('event approval')).toThrow('entitlement_unavailable');
});
test('a batch that records deletion before confirmation cannot commit either change', () => {
  expect(() => db.transaction(() => { deletion(); consume('regular approval'); })()).toThrow('entitlement_unavailable');
  expect(db.prepare('SELECT count(*) FROM operation_audit').pluck().get()).toBe(0);
  expect(balance()).toBe(1);
});
test('idle lookup uses only the partial active-deletion index, even with a large audit history', () => {
  const insert = db.prepare("INSERT INTO operation_audit(id,target_kind,action,friend_id) VALUES(?,'customer_deletion','deleted','f')");
  db.transaction(() => { for (let i=0;i<10000;i++) insert.run(`history:${i}`); })();
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM operation_audit INDEXED BY booking_entitlement_deletions
    WHERE target_kind='customer_deletion' AND action IN ('deleting','retryable') AND id='customer-delete:friend_data:'||friend_id`).all();
  expect(JSON.stringify(plan)).toContain('booking_entitlement_deletions');
  expect(db.prepare(`SELECT count(*) FROM operation_audit INDEXED BY booking_entitlement_deletions
    WHERE target_kind='customer_deletion' AND action IN ('deleting','retryable') AND id='customer-delete:friend_data:'||friend_id`).pluck().get()).toBe(0);
  consume('regular approval');
  expect(balance()).toBe(0);
});
