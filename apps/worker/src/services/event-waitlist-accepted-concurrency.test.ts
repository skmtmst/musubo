import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acceptedFixture, audits, now, row, seedReservation, token } from './event-waitlist-test-utils/accepted-fixture.js';
import { recoverAcceptedEventWaitlist } from './event-waitlist-accepted-recovery.js';
import { acceptEventWaitlistOffer } from './event-waitlist.js';

let f: ReturnType<typeof acceptedFixture>;
beforeEach(() => { f = acceptedFixture(); vi.stubGlobal('fetch', vi.fn(() => { throw Error('外部送信は禁止'); })); });
afterEach(() => { f.raw.close(); vi.unstubAllGlobals(); });
const recover = () => recoverAcceptedEventWaitlist(f.db, { now });
function pauseNextBatch() {
  const original = f.db.batch.bind(f.db);
  let start!: () => void, release!: () => void;
  const started = new Promise<void>(r => { start = r; });
  const released = new Promise<void>(r => { release = r; });
  f.db.batch = (async (statements: D1PreparedStatement[]) => {
    f.db.batch = original;
    start(); await released;
    return original(statements);
  }) as D1Database['batch'];
  return { started, release };
}

it('2回収が読取後に競合しても、状態・版・監査・次jobは一度だけ', async () => {
  const gate = pauseNextBatch();
  const first = recover(); await gate.started;
  await recover(); gate.release(); await first;
  expect(row(f)).toEqual({ status: 'expired', version: 2 });
  expect(audits(f)).toHaveLength(1);
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM event_waitlist_promotion_jobs').get()).toEqual({ n: 1 });
  expect(f.raw.prepare('SELECT version FROM event_slots').get()).toEqual({ version: 2 });
});

it('本人の承諾が先に成立したら、回収がその予約を消さない', async () => {
  const gate = pauseNextBatch(); const recovery = recover(); await gate.started;
  expect(await acceptEventWaitlistOffer(f.db, { token, callerLineUserId: 'Uf', now: new Date(now.getTime() - 1) }))
    .toMatchObject({ kind: 'accepted', newlyConverted: true });
  gate.release(); await recovery;
  expect(row(f)).toMatchObject({ status: 'converted' });
  expect(f.raw.prepare('SELECT status FROM event_bookings').get()).toEqual({ status: 'confirmed' });
  expect(audits(f)).toHaveLength(0);
});

it('期限前のnowを持つ遅い本人の承諾も、回収が先なら予約を新設しない', async () => {
  const gate = pauseNextBatch();
  const acceptance = acceptEventWaitlistOffer(f.db, { token, callerLineUserId: 'Uf', now: new Date(now.getTime() - 1) });
  await gate.started; await recover(); gate.release();
  expect(await acceptance).toEqual({ kind: 'unavailable' });
  expect(row(f)).toMatchObject({ status: 'expired' });
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM event_bookings').get()).toEqual({ n: 0 });
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM workflow_steps').get()).toEqual({ n: 0 });
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM event_booking_reminders').get()).toEqual({ n: 0 });
});

it.each(['version', 'booking', 'cancel', 'move', 'feature', 'emergency', 'tenant', 'friend', 'emergency_null'])('読取後の%s変更を取引内で照合し、古い判断で更新しない', async kind => {
  if (kind === 'cancel' || kind === 'move') seedReservation(f);
  const gate = pauseNextBatch(); const pending = recover(); await gate.started;
  if (kind === 'version') f.raw.exec("UPDATE event_waitlist SET version=version+1 WHERE id='w'");
  if (kind === 'booking') seedReservation(f, 'requested');
  if (kind === 'cancel') f.raw.exec("UPDATE event_bookings SET status='cancelled'");
  if (kind === 'move') f.raw.exec("INSERT INTO event_slots(id,event_id,starts_at,ends_at) VALUES('m','e','2099-07-01','2099-07-02'); UPDATE event_bookings SET slot_id='m'");
  if (kind === 'feature') f.raw.exec("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('off','a','feature.events','false')");
  if (kind === 'emergency') f.raw.exec(`INSERT INTO operation_control_sets(scope_key,line_account_id,states_json,updated_at) VALUES('a','a','{"reminder_dispatch":"stopped"}','2099-01-01')`);
  if (kind === 'friend') f.raw.exec("UPDATE friends SET line_account_id='other' WHERE id='f'");
  if (kind === 'emergency_null') f.raw.exec("INSERT INTO operation_control_sets(scope_key,line_account_id,states_json,active_incident_id,updated_at) VALUES('a','a','null','incident','2099-01-01')");
  if (kind === 'tenant') f.raw.exec("INSERT INTO tenants(id,name,status) VALUES('t','人工の統括','suspended'); UPDATE line_accounts SET tenant_id='t' WHERE id='a'");
  gate.release(); await pending;
  expect(row(f)).toMatchObject({ status: 'accepted', version: kind === 'version' ? 2 : 1 });
  expect(audits(f)).toHaveLength(0);
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM event_waitlist_promotion_jobs').get()).toEqual({ n: 0 });
});

it.each(['state', 'slot', 'audit', 'job'])('%sのSQL例外は回収全体を戻し、再開で一度だけ完了する', async kind => {
  const target = { state: 'UPDATE ON event_waitlist', slot: 'UPDATE ON event_slots', audit: 'INSERT ON audit_events', job: 'INSERT ON event_waitlist_promotion_jobs' }[kind];
  f.raw.exec(`CREATE TRIGGER injected_failure BEFORE ${target} BEGIN SELECT RAISE(ABORT,'injected recovery failure'); END`);
  await expect(recover()).resolves.toMatchObject({ expired: 0 });
  expect(row(f)).toEqual({ status: 'accepted', version: 1 });
  expect(audits(f)).toHaveLength(0);
  expect(f.raw.prepare('SELECT version FROM event_slots').get()).toEqual({ version: 1 });
  f.raw.exec('DROP TRIGGER injected_failure'); await recover(); await recover();
  expect(row(f)).toEqual({ status: 'expired', version: 2 });
  expect(audits(f)).toHaveLength(1);
});

it.each(['state', 'slot', 'job'])('%sのIGNOREによる0件も取引を戻す', async kind => {
  const target = { state: 'UPDATE ON event_waitlist', slot: 'UPDATE ON event_slots', job: 'INSERT ON event_waitlist_promotion_jobs' }[kind];
  f.raw.exec(`CREATE TRIGGER ignored_write BEFORE ${target} BEGIN SELECT RAISE(IGNORE); END`);
  await expect(recover()).resolves.toMatchObject({ expired: 0 });
  expect(row(f)).toEqual({ status: 'accepted', version: 1 });
  expect(audits(f)).toHaveLength(0);
  expect(f.raw.prepare('SELECT version FROM event_slots').get()).toEqual({ version: 1 });
});

it('応答が切れて成否不明でも、再照合で成功済みの回収を重ねない', async () => {
  const batch = f.db.batch.bind(f.db);
  f.db.batch = (async statements => { await batch(statements); f.db.batch = batch; throw Error('lost response'); }) as D1Database['batch'];
  await expect(recover()).resolves.toMatchObject({ expired: 0 });
  await recover();
  expect(row(f)).toEqual({ status: 'expired', version: 2 });
  expect(audits(f)).toHaveLength(1);
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM event_waitlist_promotion_jobs').get()).toEqual({ n: 1 });
});
