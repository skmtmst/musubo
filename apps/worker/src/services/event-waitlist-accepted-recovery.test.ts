import type { EventWaitlistOfferSender } from './event-waitlist-sender.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acceptedFixture, audits, now, row, seedReservation, token } from './event-waitlist-test-utils/accepted-fixture.js';
import { sha256 } from './event-waitlist-owner.js';
import { recoverAcceptedEventWaitlist } from './event-waitlist-accepted-recovery.js';
import { acceptEventWaitlistOffer, getEventOccurrenceUsedSeats, getEventWaitlistOffer, processEventWaitlistPromotionJobs } from './event-waitlist.js';

let f: ReturnType<typeof acceptedFixture>;
beforeEach(() => {
  f = acceptedFixture();
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('外部送信は禁止'); }));
});
afterEach(() => { f.raw.close(); vi.unstubAllGlobals(); });
const recover = (at = now) => recoverAcceptedEventWaitlist(f.db, { now: at });

it('予約のないacceptedの保留を期限で回収し、席・監査・次jobを残す', async () => {
  expect(await getEventOccurrenceUsedSeats(f.db, 's')).toBe(2);
  expect(await recover()).toMatchObject({ expired: 1 });
  expect(row(f)).toEqual({ status: 'expired', version: 2 });
  expect(await getEventOccurrenceUsedSeats(f.db, 's')).toBe(0);
  expect(f.raw.prepare('SELECT version FROM event_slots').get()).toEqual({ version: 2 });
  expect(audits(f)).toHaveLength(1);
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM event_waitlist_promotion_jobs').get()).toEqual({ n: 1 });
  await recover(); await recover();
  expect(audits(f)).toHaveLength(1);
});

it.each([-1, 0, 1])('回答期限の境界を時刻で比較する：%sミリ秒', async delta => {
  await recover(new Date(now.getTime() + delta));
  expect(row(f)).toMatchObject({ status: delta < 0 ? 'accepted' : 'expired' });
});

it.each(['snapshot', 'current'])('回答期限より早い%sの開始時刻を越えて保持しない', async which => {
  f.raw.prepare("UPDATE event_waitlist SET offer_expires_at='2099-06-03T00:00:00Z',event_snapshot_json=?")
    .run(which === 'snapshot' ? JSON.stringify({ slotStartsAt: now.toISOString() }) : JSON.stringify({ slotStartsAt: '2099-06-04T00:00:00Z' }));
  if (which === 'current') f.raw.prepare('UPDATE event_slots SET starts_at=?').run(now.toISOString());
  await recover(new Date(now.getTime() - 1));
  expect(row(f)).toMatchObject({ status: 'accepted' });
  await recover(); await recover();
  expect(row(f)).toMatchObject({ status: 'expired' });
});

it.each([null, '{}', '{"slotStartsAt":null}'])('開始の欠損時だけ現在の開催日時へ補完する：%s', async snapshot => {
  f.raw.prepare('UPDATE event_waitlist SET event_snapshot_json=?,offer_expires_at=?').run(snapshot, '2099-06-03T00:00:00Z');
  f.raw.prepare('UPDATE event_slots SET starts_at=?').run(now.toISOString());
  await recover();
  expect(row(f)).toMatchObject({ status: 'expired' });
});

it.each(['deadline', 'snapshot', 'json', 'updated', 'scope'])('不明な%sを時刻や正常な所属として推測しない', async kind => {
  if (kind === 'deadline') f.raw.exec('UPDATE event_waitlist SET offer_expires_at=NULL');
  if (kind === 'snapshot') f.raw.exec(`UPDATE event_waitlist SET event_snapshot_json='{"slotStartsAt":"invalid"}'`);
  if (kind === 'json') f.raw.exec(`PRAGMA ignore_check_constraints=ON; UPDATE event_waitlist SET event_snapshot_json='broken'; PRAGMA ignore_check_constraints=OFF;`);
  if (kind === 'updated') f.raw.exec("UPDATE event_waitlist SET updated_at='invalid'");
  if (kind === 'scope') f.raw.exec("UPDATE friends SET line_account_id='other' WHERE id='f'");
  await recover(); await recover(); await recover();
  expect(row(f)).toMatchObject({ status: 'accepted' });
  expect(audits(f)).toHaveLength(1);
});

it('対応する確定予約は全列を保持し、二重の保留だけを解消する', async () => {
  seedReservation(f);
  const saved = f.raw.prepare('SELECT * FROM event_bookings').all();
  expect(await getEventOccurrenceUsedSeats(f.db, 's')).toBe(4);
  expect(await recover(new Date(now.getTime() - 1))).toMatchObject({ repaired: 1, expired: 0 });
  expect(row(f)).toEqual({ status: 'converted', version: 2 });
  expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toEqual(saved);
  expect(await getEventOccurrenceUsedSeats(f.db, 's')).toBe(2);
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM workflow_steps').get()).toEqual({ n: 0 });
});

it.each(['requested', 'cancelled', 'rejected', 'expired', 'attended', 'no_show'])('予約の%sを取消・復活・確定せず記録だけ残す', async status => {
  seedReservation(f, status);
  const saved = f.raw.prepare('SELECT * FROM event_bookings').all();
  await recover();
  expect(row(f)).toMatchObject({ status: 'accepted' });
  expect(f.raw.prepare('SELECT * FROM event_bookings').all()).toEqual(saved);
  expect(audits(f)).toMatchObject([{ reason: 'booking_conflict' }]);
});

it.each(['account', 'friend', 'slot', 'party', 'snapshot', 'mode', 'other_id'])('予約の%s不一致は自動回収しない', async kind => {
  seedReservation(f, 'confirmed', kind === 'other_id' ? 'other-booking' : 'event-waitlist:w');
  if (kind === 'account') f.raw.exec("UPDATE event_bookings SET line_account_id='other'");
  if (kind === 'friend') f.raw.exec("UPDATE event_bookings SET friend_id='next'");
  if (kind === 'slot') f.raw.exec("INSERT INTO event_slots(id,event_id,starts_at,ends_at) VALUES('moved','e','2099-07-01','2099-07-02'); UPDATE event_bookings SET slot_id='moved'");
  if (kind === 'party') f.raw.exec('UPDATE event_bookings SET party_size=1');
  if (kind === 'snapshot') f.raw.exec(`UPDATE event_bookings SET answer_snapshot_json='{"changed":true}'`);
  if (kind === 'mode') f.raw.exec("UPDATE event_bookings SET participation_mode='online'");
  await recover();
  expect(row(f)).toMatchObject({ status: 'accepted' });
  expect(audits(f)).toMatchObject([{ reason: 'booking_conflict' }]);
});

it.each(['pending', 'succeeded', 'unknown'])('予約なしの%s通知予定は矛盾として残し再送しない', async status => {
  f.raw.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,status,retry_key,created_at,updated_at)
    VALUES('line:a','booking_line_delivery','event-waitlist-accept:event-waitlist:w','send',?,'fake',0,0)`).run(status);
  const saved = f.raw.prepare('SELECT * FROM workflow_steps').all();
  await recover();
  expect(row(f)).toMatchObject({ status: 'accepted' });
  expect(audits(f)).toMatchObject([{ reason: 'related_records' }]);
  expect(f.raw.prepare('SELECT * FROM workflow_steps').all()).toEqual(saved);
  expect(fetch).not.toHaveBeenCalled();
});

it('通知台帳の成功/結果不明も予約なしのまま解放せず、案内通知とは区別する', async () => {
  f.raw.exec(`INSERT INTO notification_instances(id,line_account_id,audience_type,source_event_type,source_event_id,dedupe_key,created_at,updated_at)
    VALUES('notice','a','customer','received_confirmed','event-waitlist:w','notice','2099-01-01','2099-01-01');
    INSERT INTO notification_deliveries(id,line_account_id,instance_id,audience_type,recipient_type,recipient_id,channel,idempotency_key,status,error_code,queued_at,updated_at)
    VALUES('delivery','a','notice','customer','friend','f','line','notice','failed','delivery_unknown','2099-01-01','2099-01-01');`);
  await recover();
  expect(row(f)).toMatchObject({ status: 'accepted' });
  f.raw.exec("UPDATE notification_instances SET source_event_type='event_waitlist_offer'");
  await recover(); await recover();
  expect(row(f)).toMatchObject({ status: 'expired' });
  expect(f.raw.prepare('SELECT status,error_code FROM notification_deliveries').get()).toEqual({ status: 'failed', error_code: 'delivery_unknown' });
  expect(fetch).not.toHaveBeenCalled();
});

it('期限前の本人再試行は予約を一度だけ作り、期限後の回収済みURLは復活しない', async () => {
  const before = new Date(now.getTime() - 60_000);
  const saved = f.raw.prepare('SELECT * FROM event_waitlist').all();
  await getEventWaitlistOffer(f.db, { token, callerLineUserId: 'Uf', now: before });
  expect(f.raw.prepare('SELECT * FROM event_waitlist').all()).toEqual(saved);
  await recover(before);
  expect(await acceptEventWaitlistOffer(f.db, { token, callerLineUserId: 'Uf', now: before })).toMatchObject({ kind: 'accepted', newlyConverted: true });
  expect(await acceptEventWaitlistOffer(f.db, { token, callerLineUserId: 'Uf', now: new Date('2099-06-04T00:00:00Z') })).toMatchObject({ kind: 'accepted', newlyConverted: false });
  const laterToken = token + '-later';
  f.raw.prepare("INSERT INTO event_waitlist(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,offer_token_hash,offer_expires_at,created_at,updated_at) VALUES('z-later','a','e','s','next','next','accepted',?,'2099-01-01','2099-01-01','2099-01-01')").run(await sha256(laterToken));
  await recover();
  expect(f.raw.prepare("SELECT status FROM event_waitlist WHERE id='z-later'").get()).toEqual({ status: 'expired' });
  expect(await acceptEventWaitlistOffer(f.db, { token: laterToken, callerLineUserId: 'Un', now })).toEqual({ kind: 'unavailable' });
  expect(f.raw.prepare('SELECT COUNT(*) AS n FROM event_bookings').get()).toEqual({ n: 1 });
});

it.each(['feature', 'tenant', 'emergency', 'global', 'broken_control', 'inactive'])('停止%sでは対象行も監査も変えない', async kind => {
  if (kind === 'feature') f.raw.exec("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('off','a','feature.events','false')");
  if (kind === 'inactive') f.raw.exec("UPDATE line_accounts SET is_active=0 WHERE id='a'");
  if (kind === 'tenant') f.raw.exec("INSERT INTO tenants(id,name,status) VALUES('halted','人工の統括','suspended'); UPDATE line_accounts SET tenant_id='halted' WHERE id='a'");
  if (kind === 'broken_control') f.raw.exec('PRAGMA ignore_check_constraints=ON');
  if (['emergency', 'global', 'broken_control'].includes(kind)) f.raw.prepare(`INSERT INTO operation_control_sets(scope_key,line_account_id,states_json,active_incident_id,updated_at)
    VALUES(?,?,?,?,?)`).run(kind === 'global' ? '*' : 'a', kind === 'global' ? null : 'a', kind === 'broken_control' ? 'broken' : '{"reminder_dispatch":"stopped"}', 'incident', now.toISOString());
  f.raw.exec('PRAGMA ignore_check_constraints=OFF');
  await recover();
  expect(row(f)).toMatchObject({ status: 'accepted' });
  expect(audits(f)).toHaveLength(0);
});

it('保留された先頭の後ろも件数上限と永続カーソルで読み、取り残さない', async () => {
  f.raw.exec("UPDATE event_waitlist SET offer_expires_at='2099-07-01'; INSERT INTO event_waitlist SELECT 'z',line_account_id,event_id,slot_id,'next','next',status,party_size,answer_snapshot_json,first_participation,first_participation_attended_count,first_participation_checked_at,offered_at,'2099-01-01',NULL,notified_at,version,created_at,updated_at,event_version_id,event_snapshot_json,sort_order,participation_mode FROM event_waitlist WHERE id='w'");
  expect(await recoverAcceptedEventWaitlist(f.db, { now, limit: 1 })).toMatchObject({ scanned: 1, expired: 0 });
  expect(await recoverAcceptedEventWaitlist(f.db, { now, limit: 1 })).toMatchObject({ scanned: 1, expired: 0 });
  expect(f.raw.prepare("SELECT status FROM event_waitlist WHERE id='z'").get()).toEqual({ status: 'accepted' });
  f.raw.prepare("UPDATE event_waitlist SET offer_token_hash=? WHERE id='z'").run(await sha256(token + '-z'));
  await recover(); await recover();
  expect(f.raw.prepare("SELECT status FROM event_waitlist WHERE id='z'").get()).toEqual({ status: 'expired' });
  // 同じ版の壊れたtokenは、不整合として一度だけ記録する。
  expect(audits(f)).toHaveLength(2);
});

it('cronから回収し、開始後は次の案内を送らない', async () => {
  f.raw.prepare('UPDATE event_slots SET starts_at=?').run(now.toISOString());
  const sender = vi.fn<EventWaitlistOfferSender>(async () => {});
  await processEventWaitlistPromotionJobs(f.db, { now, sender });
  expect(row(f)).toMatchObject({ status: 'expired' });
  expect(sender).not.toHaveBeenCalled();
});

it.each(['unlimited', 'classroom', 'online'])('%sの席も人数を足し引きせず、予約の形式を保って二重保留だけを修復する', async mode => {
  f.raw.exec('UPDATE event_slots SET capacity=NULL');
  if (mode !== 'unlimited') {
    f.raw.exec('UPDATE event_slots SET classroom_capacity=2,online_capacity=2');
    f.raw.prepare('UPDATE event_waitlist SET participation_mode=?').run(mode);
  }
  // 同じ本人の保留を在庫triggerが二重に引かず、実予約を作れることも守る。
  seedReservation(f);
  if (mode === 'online') f.raw.exec("UPDATE event_bookings SET participation_mode='online'");
  await recover();
  expect(row(f)).toMatchObject({ status: 'converted' });
  expect(f.raw.prepare('SELECT party_size,participation_mode FROM event_bookings').get())
    .toEqual({ party_size: 2, participation_mode: mode === 'online' ? 'online' : 'classroom' });
  expect(await getEventOccurrenceUsedSeats(f.db, 's')).toBe(2);
});

it('回収した席へは変更後の待ち順の先頭だけを案内し、人数と申込上限を守る', async () => {
  f.raw.exec(`UPDATE event_slots SET capacity=2;
    UPDATE events SET max_bookings_per_friend=1;
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES('third','Ut','人工の次候補','a');
    INSERT INTO event_waitlist(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,party_size,sort_order,created_at,updated_at)
      VALUES('next-wait','a','e','s','next','next','waiting',2,20,'2099-01-01','2099-01-01'),
            ('third-wait','a','e','s','third','third','waiting',2,10,'2099-01-02','2099-01-02');`);
  const sender = vi.fn<EventWaitlistOfferSender>(async () => {});
  await processEventWaitlistPromotionJobs(f.db, { now, sender });
  expect(row(f)).toMatchObject({ status: 'expired' });
  expect(sender).toHaveBeenCalledTimes(1);
  expect(sender.mock.calls[0]?.[0]).toMatchObject({ waitlistId: 'third-wait', partySize: 2 });
  expect(f.raw.prepare("SELECT status FROM event_waitlist WHERE id='next-wait'").get()).toEqual({ status: 'waiting' });
  expect(await getEventOccurrenceUsedSeats(f.db, 's')).toBe(2);
  await processEventWaitlistPromotionJobs(f.db, { now, sender });
  expect(sender).toHaveBeenCalledTimes(1);
});

it('待ち状態以外を修復せず、監査にtokenや回答本文を出さない', async () => {
  f.raw.exec(`UPDATE event_waitlist SET answer_snapshot_json='{"private":"人工の非公開回答"}'`);
  await recover();
  const serialized = JSON.stringify(audits(f));
  expect(serialized).not.toContain(token);
  expect(serialized).not.toContain('offer_token_hash');
  expect(serialized).not.toContain('人工の非公開回答');
  expect(serialized).not.toContain('Uf');
  f.raw.exec(`UPDATE event_waitlist SET status='waiting',version=version+1`);
  const saved = f.raw.prepare('SELECT * FROM event_waitlist').all();
  await recover(); await recover();
  expect(f.raw.prepare('SELECT * FROM event_waitlist').all()).toEqual(saved);
});
