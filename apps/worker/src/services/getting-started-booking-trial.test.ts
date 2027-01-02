import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { completeBookingTrial, hasCompletedBookingTrial, readBookingTrial } from './getting-started-booking-trial.js';

const scope = { accountId: 'account-a', staffId: 'staff-a' };
const START = Date.parse('2026-12-10T03:00:00.000Z');

describe('はじめにやること：予約の流れを試す', () => {
  let sqlite: SqliteD1;
  let db: D1Database;

  function reserve(id: string, patch: { uid?: string; source?: string; status?: string; createdAt?: string; store?: string } = {}) {
    sqlite.raw.prepare(`INSERT INTO rt_reservations (id, store_id, source, external_id, customer_name, line_uid, guest_count, starts_at, ends_at, status, created_at)
      VALUES (?, ?, ?, ?, '試験 花子', ?, 2, '2026-12-10T08:00:00.000Z', '2026-12-10T10:00:00.000Z', ?, ?)`)
      .run(id, patch.store ?? 'store-a', patch.source ?? 'line', `customer:${id}`, patch.uid ?? 'U-owner', patch.status ?? 'confirmed', patch.createdAt ?? '2026-12-10 03:05:00');
  }
  function notice(reservationId: string, sent: boolean) {
    sqlite.raw.prepare(`INSERT INTO rt_customer_notice_outbox (id, store_id, reservation_id, customer_version, line_uid, message, retry_key, sent_at)
      VALUES (?, 'store-a', ?, 1, 'U-owner', '予約を確定しました。', ?, ?)`)
      .run(`notice:${reservationId}`, reservationId, `retry:${reservationId}`, sent ? '2026-12-10 03:05:10' : null);
  }

  beforeEach(() => {
    sqlite = createTestD1({ foreignKeys: true });
    db = sqlite.db;
    sqlite.raw.exec(`
      INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,line_basic_id)
        VALUES('account-a','channel-a','試験店 A','test-token-a','test-secret-a','@shop-a'),
              ('account-b','channel-b','試験店 B','test-token-b','test-secret-b','@shop-b');
      INSERT INTO staff_members(id,name,role,api_key,line_user_id) VALUES ('staff-a','担当 A','owner','test-api-a','U-owner');
      INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES ('org-a', 'account-a', '00000000-0000-4000-8000-000000000001', '試験');
      INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, line_account_id) VALUES
        ('store-a', 'org-a', '試験店 A', 'A', '東京', 10, 'account-a'), ('store-b', 'org-a', '試験店 B', 'B', '東京', 10, 'account-b');
    `);
  });
  afterEach(() => { sqlite?.raw.close(); });

  const follow = () => sqlite.raw.prepare(`INSERT INTO friends(id,line_user_id,line_account_id,is_following) VALUES('friend-a','U-owner','account-a',1)`).run();

  it.each(['pending','unknown','succeeded'] as const)('標準の確定カードは送達成功だけを完了と数える: %s',async status=>{
    follow();await readBookingTrial(db,scope,START);reserve('mine');
    sqlite.raw.prepare(`INSERT INTO workflow_steps(scope_id,process_kind,subject_id,step_key,retry_key,input_json,max_attempts,status,created_at,updated_at)
      VALUES('line:account-a','booking_line_delivery','restaurant-confirmation:mine:1','send','retry',?,4,?,0,0)`)
      .run(JSON.stringify({snapshot:{kind:'restaurant_confirmation',route:'standard',reservationId:'mine'}}),status);
    expect((await readBookingTrial(db,scope,START+400_000)).steps.notice).toBe(status==='succeeded');
  });

  it('友だちになっていないときは何も済みにせず、友だち追加の行き先を返す', async () => {
    const state = await readBookingTrial(db, scope, START);
    expect(state.steps).toEqual({ friend: false, booking: false, notice: false, ledger: false });
    expect(state).toMatchObject({ accountName: '試験店 A', friendUrl: 'https://line.me/R/ti/p/%40shop-a', reservation: null, completed: false });
  });

  it('自分のLINEから手順を始めた後に入った確定済みの予約だけを数える', async () => {
    follow();
    await readBookingTrial(db, scope, START);
    reserve('before', { createdAt: '2026-12-10 02:59:00' });
    reserve('other-person', { uid: 'U-guest' });
    reserve('by-phone', { source: 'phone' });
    reserve('held', { status: 'pending' });
    reserve('other-store', { store: 'store-b' });
    expect((await readBookingTrial(db, scope, START + 400_000)).steps).toEqual({ friend: true, booking: false, notice: false, ledger: false });
    reserve('mine');
    const state = await readBookingTrial(db, scope, START + 310_000);
    expect(state.steps).toEqual({ friend: true, booking: true, notice: false, ledger: true });
    expect(state.reservation).toEqual({ id: 'mine', startsAt: '2026-12-10T08:00:00.000Z', guestCount: 2 });
    expect(state.noticeStalled).toBe(false);
  });

  it('完了メッセージは送れた記録があるときだけ済み。1分たっても送れていなければ知らせる', async () => {
    follow();
    await readBookingTrial(db, scope, START);
    reserve('mine');
    notice('mine', false);
    expect(await readBookingTrial(db, scope, START + 400_000)).toMatchObject({ steps: { notice: false }, noticeStalled: true });
    sqlite.raw.prepare(`UPDATE rt_customer_notice_outbox SET sent_at = '2026-12-10 03:05:10'`).run();
    expect(await readBookingTrial(db, scope, START + 400_000)).toMatchObject({ steps: { friend: true, booking: true, notice: true, ledger: true }, noticeStalled: false });
  });

  it('LINE来店フォローの「予約したとき」（オートメーション）で送れたときも済み。ほかのオートメーションやテスト送信は数えない', async () => {
    follow();
    await readBookingTrial(db, scope, START);
    reserve('mine');
    const event = (sqlite.raw.prepare(`SELECT id FROM rt_reservation_events WHERE reservation_id = 'mine' AND event_type = 'restaurant.reservation.created'`).get() as { id: string }).id;
    sqlite.raw.exec(`
      INSERT INTO automation_definitions(id,line_account_id,name) VALUES('auto-created','account-a','予約したとき'),('auto-other','account-a','ほか');
      INSERT INTO automation_versions(id,automation_id,version_number,trigger_type) VALUES('ver-created','auto-created',1,'restaurant.reservation.created'),('ver-other','auto-other',1,'restaurant.reservation.created');
      INSERT INTO rt_store_followup_targets(store_id,trigger,engine,automation_id,enabled) VALUES('store-a','reservation_created','automation','auto-created',1);`);
    const run = sqlite.raw.prepare(`INSERT INTO automation_runs(id,line_account_id,automation_id,automation_version_id,source_event_id,idempotency_key,status,is_test) VALUES(?, 'account-a', ?, ?, ?, ?, 'success', ?)`);
    run.run('run-other', 'auto-other', 'ver-other', event, 'k-other', 0);
    run.run('run-test', 'auto-created', 'ver-created', event, 'k-test', 1);
    expect(await readBookingTrial(db, scope, START + 400_000)).toMatchObject({ steps: { notice: false }, noticeStalled: true });
    run.run('run-real', 'auto-created', 'ver-created', event, 'k-real', 0);
    expect(await readBookingTrial(db, scope, START + 400_000)).toMatchObject({ steps: { friend: true, booking: true, notice: true, ledger: true }, noticeStalled: false });
  });

  it('4つそろっていなければ完了にしない。そろうと完了になり、予約を取り消しても済みのまま', async () => {
    follow();
    await readBookingTrial(db, scope, START);
    reserve('mine');
    expect(await completeBookingTrial(db, scope, 'cancel', START + 310_000)).toBeNull();
    expect(await hasCompletedBookingTrial(db, scope)).toBe(false);
    notice('mine', true);
    const done = await completeBookingTrial(db, scope, 'cancel', START + 320_000);
    expect(done).toMatchObject({ completed: true, reservation: { id: 'mine' } });
    expect(await hasCompletedBookingTrial(db, scope)).toBe(true);
    sqlite.raw.prepare(`UPDATE rt_reservations SET status = 'cancelled' WHERE id = 'mine'`).run();
    expect(await readBookingTrial(db, scope, START + 400_000)).toMatchObject({ completed: true, steps: { friend: true, booking: true, notice: true, ledger: true } });
    expect(await hasCompletedBookingTrial(db, { ...scope, staffId: 'staff-b' })).toBe(false);
  });
});
