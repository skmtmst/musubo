import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

// migration 834：キャンセル待ちの仮押さえ中でも、卓未定（table_id NULL）の予約は空き卓があれば通し、
// 本当に卓が足りないときだけ DB の重なり検査で断る（2026-12-22 オーナー決定）。
// 試験の DB は bootstrap.sql（migration を全部当てた形）で作る。
let t: SqliteD1;
const START = (() => { const d = new Date(Date.now() + 3 * 86_400_000); d.setUTCHours(10, 0, 0, 0); return d.toISOString(); })();
const END = new Date(Date.parse(START) + 120 * 60_000).toISOString();
beforeEach(() => {
  t = createTestD1();
  t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','店舗','t','s');
  INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','組織');
  INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('s','org','食堂','S','a','Asia/Tokyo');`);
});
afterEach(() => t.raw.close());

function table(id: string, min = 1, max = 4) {
  t.raw.prepare("INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active) VALUES(?,'s',?,?,'table',?,?,1)").run(id, id, id, min, max);
}
function autoAssignment(enabled: boolean) {
  t.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('auto','a','restaurant.table_auto_assignment:s',?)").run(JSON.stringify({ version: 1, data: { enabled } }));
}
function reserve(id: string, tableId: string | null, guests = 2, status = 'confirmed') {
  t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES(?,'s','manual','客',?,?,?,?,?)").run(id, guests, START, END, tableId, status);
}
/** 仮押さえ中の待ち（卓 tableId を押さえている）。 */
function hold(id: string, tableId: string, guests = 2) {
  t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES(?,'s',?,?,?,'待つ客',?,?,'waiting')").run(id, START, END, guests, `U-${id}`, `line:U-${id}`);
  t.raw.prepare("UPDATE rt_seat_waitlist SET status='invited',table_id=?,invited_at=?,hold_expires_at=?,notification_retry_key=? WHERE id=?").run(tableId, new Date().toISOString(), new Date(Date.now() + 1800_000).toISOString(), `retry-${id}`, id);
  expect(t.raw.prepare('SELECT status,table_id FROM rt_seat_waitlist WHERE id=?').get(id)).toEqual({ status: 'invited', table_id: tableId });
}
const accept = (id: string, guests = 2) => () => t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,waitlist_entry_id) SELECT 'from-'||id,store_id,'line',customer_name,line_uid,?,starts_at,ends_at,table_id,'confirmed',id FROM rt_seat_waitlist WHERE id=?").run(guests, id);

describe.each([['自動配席オフの店', false], ['自動配席オンの店', true]] as const)('%s', (_label, enabled) => {
  beforeEach(() => autoAssignment(enabled));

  it('仮押さえ中の待ちがいても、人数が入る空き卓があれば卓未定の予約を通す', () => {
    table('t1'); table('t2');hold('w', 't1');
    expect(() => reserve('new', null)).not.toThrow();
  });

  it('空き卓が仮押さえ中の卓しかなければ、卓未定の予約を断る', () => {
    table('t1'); table('t2');reserve('busy', 't2');hold('w', 't1');
    expect(() => reserve('new', null)).toThrow('restaurant_table_conflict');
  });

  it('同じ時間のほかの卓未定の予約が空き卓を使い切っていれば断り、まだ残っていれば通す', () => {
    table('t1'); table('t2'); table('t3');hold('w', 't1');
    reserve('u1', null);
    expect(() => reserve('u2', null)).not.toThrow();
    expect(() => reserve('u3', null)).toThrow('restaurant_table_conflict');
  });

  it('人数が入る卓が無い（小さい卓しか空いていない）なら断る', () => {
    table('t1'); table('small', 1, 2);hold('w', 't1');
    expect(() => reserve('big', null, 4)).toThrow('restaurant_table_conflict');
    expect(() => reserve('pair', null, 2)).not.toThrow();
  });

  it('臨時休業で閉じた卓は空き卓に数えない', () => {
    table('t1'); table('t2');hold('w', 't1');
    const day = START.slice(0, 10);
    t.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json) VALUES('c','s',?,?,1,'private_event','[\"t2\"]',?)").run(day, day, JSON.stringify([{ startsAt: START, endsAt: END }]));
    expect(() => reserve('new', null)).toThrow('restaurant_table_conflict');
  });

  it('卓を決めた予約は今までどおり、仮押さえ中の卓なら断り、ほかの空き卓なら通す', () => {
    table('t1'); table('t2');hold('w', 't1');
    expect(() => reserve('on-held', 't1')).toThrow('restaurant_table_conflict');
    expect(() => reserve('on-free', 't2')).not.toThrow();
  });

  it('卓の付いた予約を卓未定へ戻すのも、空き卓があれば通し、無ければ断る', () => {
    table('t1'); table('t2');reserve('r2', 't2');reserve('u', null);hold('w', 't1');
    // 空き卓は r2 が空ける t2 の1つだけで、卓未定の u が先に使う → 足りない。
    expect(() => t.raw.exec("UPDATE rt_reservations SET table_id=NULL WHERE id='r2'")).toThrow('restaurant_table_conflict');
    table('t3');
    expect(() => t.raw.exec("UPDATE rt_reservations SET table_id=NULL WHERE id='r2'")).not.toThrow();
  });

  it('仮押さえと確定が同時：卓未定の予約が最後の空き卓を使っても、仮押さえの組は押さえた卓で確定できる', () => {
    table('t1'); table('t2');hold('w', 't1');
    expect(() => reserve('last', null)).not.toThrow();
    expect(accept('w')).not.toThrow();
    expect(t.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='w'").get()).toEqual({ status: 'converted' });
    // 確定した後は、空き卓がもう無いので次の卓未定の予約は通らない（仮押さえが消えて重なり検査の対象外になる点も含め、席は二重にならない）。
    expect(t.raw.prepare("SELECT table_id FROM rt_reservations WHERE id='from-w'").get()).toEqual({ table_id: 't1' });
  });
});

it('仮押さえ中の待ちがいなければ、卓未定の予約はこの検査で断らない（今までどおり）', () => {
  table('t1');reserve('busy', 't1');
  expect(() => reserve('new', null)).not.toThrow();
});

it('仮押さえの期限が切れた待ちは数えない', () => {
  table('t1');hold('w', 't1');
  t.raw.exec("UPDATE rt_seat_waitlist SET hold_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minutes') WHERE id='w'");
  expect(() => reserve('new', null)).not.toThrow();
});
