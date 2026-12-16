import { createHash } from 'node:crypto';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
export const now = new Date('2099-06-01T00:00:00.000Z');
export const token = 'synthetic-accepted-token-12345678901234567890';
export function acceptedFixture() {
  const f = createTestD1({ foreignKeys: true });
  f.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret)
    VALUES('a','a','人工の店','fake','fake'),('other','other','別の人工の店','fake','fake');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('f','Uf','人工の友だち','a'),('next','Un','次の人工の友だち','a');
    INSERT INTO events(id,line_account_id,name,target_type,waitlist_enabled) VALUES('e','a','人工の催し','single',1);
    INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity) VALUES('s','e','2099-06-02T01:00:00.000Z','2099-06-02T03:00:00.000Z',4);
    INSERT INTO event_waitlist(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,party_size,answer_snapshot_json,
      offer_expires_at,offer_token_hash,created_at,updated_at)
      VALUES('w','a','e','s','f','f','accepted',2,'{}','2099-06-01T00:00:00.000Z',
      '${createHash('sha256').update(token).digest('hex')}','2099-05-31T00:00:00.000Z','2099-05-31T00:00:00.000Z');`);
  return f;
}
export function seedReservation(f: ReturnType<typeof acceptedFixture>, status = 'confirmed', id = 'event-waitlist:w') {
  f.raw.prepare(`INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,party_size,answer_snapshot_json,requested_at)
    VALUES(?,'a','e','s','f','f',?,2,'{}','2099-05-31T00:00:00.000Z')`).run(id, status);
}
export function row(f: ReturnType<typeof acceptedFixture>) {
  return f.raw.prepare('SELECT status,version FROM event_waitlist WHERE id=?').get('w');
}
export function audits(f: ReturnType<typeof acceptedFixture>) {
  return f.raw.prepare("SELECT * FROM audit_events WHERE source_kind='event_waitlist_accepted_recovery'").all();
}
