import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSqliteClock } from '../test-utils/sqlite-clock.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantSeatCapacity } from './restaurant-seat-capacity.js';
import { promoteSeatWaitlist } from './restaurant-seat-waitlist.js';

// REVIEW-MIGRATION-834 再確認。空きの判定（planRestaurantSeats・受付配分・営業時間の窓）が読む元は全部、
// 書く直前の写し照合（restaurantSeatCapacity の commit）に入れる。読んだ後に変わったら書かない。
// 写し照合を使う経路：お客さま（LINE）の新規・取り直し・確定・変更、管理画面の手入力・編集（卓未定へ戻す）、
// 店頭、電話の仮押さえ、キャンセル待ちの確定、繰り上げ。どれも同じ commit を通る。
let t: SqliteD1;
const START = (() => { const d = new Date(Date.now() + 3 * 86_400_000); d.setUTCHours(10, 0, 0, 0); return d.toISOString(); })();
const END = new Date(Date.parse(START) + 120 * 60_000).toISOString();
const allDay = JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '00:00', closesAt: '24:00' }] })));
const closedWeek = JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [] })));
const days = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
/** 接続した Google の営業時間の写し（全日 0〜24 時）。openStatus を変えると臨時休業になる。 */
const googleProfile = (openStatus = 'OPEN', extra: { description?: string; specialHours?: unknown[]; name?: string } = {}) => JSON.stringify({ profile: { name: extra.name ?? 'locations/1', openStatus, regularHoursKnown: true,
  regularHours: Object.fromEntries(days.map(day => [day, [{ open: '10:00', close: '23:00' }]])), specialHours: extra.specialHours ?? [], description: extra.description ?? '紹介文' }, extras: {} });
const allocation = (line: number) => JSON.stringify({ version: 1, standard: { otaCapacity: 0, lineCapacity: line, walkInCapacity: 0 }, days: {}, slots: {} });
beforeEach(() => {
  t = createTestD1();
  t.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','店舗','t','s');
  INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','組織');
  INSERT INTO rt_stores(id,organization_id,name,code,line_account_id,timezone) VALUES('s','org','食堂','S','a','Asia/Tokyo');
  INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active) VALUES('t1','s','t1','t1','table',1,4,1),('t2','s','t2','t2','table',1,4,1);
  INSERT INTO rt_google_connections(id,store_id,line_account_id,location_name,status,connected_at) VALUES('gc','s','a','accounts/1/locations/1','connected','2026-12-01T00:00:00Z');
  INSERT INTO rt_google_profiles(store_id,connection_id,location_name,profile_json,fingerprint,fetched_at) VALUES('s','gc','accounts/1/locations/1','{}','f1','2026-12-01T00:00:00Z');
  INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json,notify_media,archived_at) VALUES('old-closure','s','2026-12-01','2026-12-01',1,'other','[]','[{"startsAt":"2026-12-01T00:00:00Z","endsAt":"2026-12-02T00:00:00Z"}]',0,NULL);`);
  t.raw.prepare('UPDATE rt_google_profiles SET profile_json=?').run(googleProfile());
  // 予約と同じ日の別の時間の貸切（営業時間の窓は日ごとに読むので、同じ日の休業は比べる）
  t.raw.prepare(`INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json,notify_media) VALUES('near-closure','s',?,?,1,'private_event','["t2"]',?,0)`).run(START.slice(0, 10), START.slice(0, 10), JSON.stringify([{ startsAt: new Date(Date.parse(END) + 60 * 60_000).toISOString(), endsAt: new Date(Date.parse(END) + 120 * 60_000).toISOString() }]));
  t.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('s',?,'staff')").run(allDay);
  t.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('alloc','a','restaurant.inventory_allocation:s',?)").run(allocation(8));
  t.raw.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('old','s','manual','客',2,?,?,NULL,'confirmed')").run(START, END);
});
afterEach(() => t.raw.close());
const insertNew = () => t.db.prepare("INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('new','s','manual','客',2,?,?,NULL,'confirmed')").bind(START, END);
const holdSql = (id: string, table: string) => `INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES('${id}','s','${START}','${END}',2,'待つ客','U-${id}','line:U-${id}','waiting');
  UPDATE rt_seat_waitlist SET status='invited',table_id='${table}',invited_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),hold_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 minutes'),notification_retry_key='r-${id}' WHERE id='${id}';`;

// [読み元, 読んだ後の変更]
const sources: Array<[string, () => string]> = [
  ['営業時間（店で閉じる）', () => `UPDATE rt_opening_hours_settings SET hours_json='${closedWeek}',version=version+1`],
  ['Google の営業時間の写し', () => `UPDATE rt_google_profiles SET profile_json='${googleProfile('CLOSED_TEMPORARILY')}',fingerprint='f2'`],
  ['Google の接続', () => "UPDATE rt_google_connections SET status='expired'"],
  ['Google の主連携を別の接続へ', () => `INSERT INTO rt_google_connections(id,store_id,line_account_id,location_name,status,connected_at,sort_order) VALUES('gc2','s','a','accounts/1/locations/2','connected','2026-12-02T00:00:00Z',1);
    INSERT INTO rt_google_profiles(store_id,connection_id,location_name,profile_json,fingerprint,fetched_at) VALUES('s','gc2','accounts/1/locations/2','${googleProfile('CLOSED_TEMPORARILY', { name: 'locations/2' })}','g2','2026-12-02T00:00:00Z');
    INSERT INTO account_settings(id,line_account_id,key,value) VALUES('gp','a','sns.google.primary_connection','{"version":1,"data":{"connectionId":"gc2"}}')`],
  ['Google の予約の日の特別営業時間', () => `UPDATE rt_google_profiles SET profile_json='${googleProfile('OPEN', { specialHours: [{ date: START.slice(0, 10), closed: true, periods: [] }] })}'`],
  ['臨時休業（店全体）', () => `INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json,notify_media) VALUES('c','s','${START.slice(0, 10)}','${START.slice(0, 10)}',1,'temporary_closed','[]','[{"startsAt":"${START}","endsAt":"${END}"}]',0)`],
  ['貸切（卓）', () => `INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,kind,table_ids_json,periods_json,notify_media) VALUES('c','s','${START.slice(0, 10)}','${START.slice(0, 10)}',1,'private_event','["t1"]','[{"startsAt":"${START}","endsAt":"${END}"}]',0)`],
  ['同じ日の貸切の取り消し', () => "UPDATE rt_closures SET archived_at=datetime('now') WHERE id='near-closure'"],
  ['卓の停止', () => "UPDATE rt_tables SET is_active=0 WHERE id='t1'"],
  ['卓の追加', () => "INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active) VALUES('t3','s','t3','t3','table',1,4,1)"],
  ['結合の設定', () => "UPDATE rt_tables SET join_group='g' WHERE id IN('t1','t2')"],
  ['人数の上限', () => "UPDATE rt_tables SET max_capacity=1 WHERE id='t1'"],
  ['人数の下限', () => "UPDATE rt_tables SET min_capacity=3 WHERE id='t1'"],
  ['予約の追加（卓あり）', () => `INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('x','s','manual','客',2,'${START}','${END}','t1','confirmed')`],
  ['予約の追加（卓未定）', () => `INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('x','s','line','客',2,'${START}','${END}',NULL,'confirmed')`],
  ['予約の人数', () => "UPDATE rt_reservations SET guest_count=4 WHERE id='old'"],
  ['予約の時間', () => `UPDATE rt_reservations SET ends_at='${new Date(Date.parse(END) + 30 * 60_000).toISOString()}' WHERE id='old'`],
  ['予約の取り消し', () => "UPDATE rt_reservations SET status='cancelled' WHERE id='old'"],
  ['予約の卓の付け替え', () => "UPDATE rt_reservations SET table_id='t2' WHERE id='old'"],
  ['仮押さえ', () => holdSql('w', 't1')],
  ['受付配分（在庫の配分）', () => `UPDATE account_settings SET value='${allocation(2)}' WHERE id='alloc'`],
  ['在庫の止める線', () => "INSERT INTO rt_inventory_rules(store_id,threshold,stop_line,stop_same_day,notify) VALUES('s',4,1,0,0)"],
  ['在庫の枠', () => `INSERT INTO rt_inventory_slots(id,store_id,starts_at,slot_minutes,total_capacity,line_capacity) VALUES('slot','s','${START}',30,8,2)`],
  ['自動配席の設定', () => `INSERT INTO account_settings(id,line_account_id,key,value) VALUES('auto','a','restaurant.table_auto_assignment:s','{"version":1,"data":{"enabled":false}}')`],
  ['店の停止', () => "UPDATE rt_stores SET status='paused'"],
  ['店のタイムゾーン', () => "UPDATE rt_stores SET timezone='Asia/Seoul'"],
];

describe('空きを読んだ後に読み元が変わったら、書き込まない', () => {
  it('変わっていなければ書き込む（対照）', async () => {
    const capacity = await restaurantSeatCapacity(t.db, 's', START, END);
    await capacity.commit([insertNew()]);
    expect(t.raw.prepare("SELECT count(*) n FROM rt_reservations WHERE id='new'").get()).toEqual({ n: 1 });
  });
  it.each(sources)('%s', async (_label, change) => {
    const capacity = await restaurantSeatCapacity(t.db, 's', START, END);
    t.raw.exec(change());
    await expect(capacity.commit([insertNew()])).rejects.toThrow('RESTAURANT_CAPACITY_CHANGED');
    expect(t.raw.prepare("SELECT count(*) n FROM rt_reservations WHERE id='new'").get()).toEqual({ n: 0 });
  });
});

// REVIEW-MIGRATION-834 3回目：関係の無い変更で、空いている予約を断らない。
const unrelated: Array<[string, () => string]> = [
  ['【反例】過去の別日の休業を取り消す', () => "UPDATE rt_closures SET archived_at=datetime('now') WHERE id='old-closure'"],
  ['【反例】卓の表示名だけ変える', () => "UPDATE rt_tables SET label='窓ぎわ' WHERE id='t1'"],
  ['【反例】Google の紹介文だけ更新する', () => `UPDATE rt_google_profiles SET profile_json='${googleProfile('OPEN', { description: '新しい紹介文' })}'`],
  ['【反例】遠い日（2099-01-01）の特別営業時間だけ変える', () => `UPDATE rt_google_profiles SET profile_json='${googleProfile('OPEN', { specialHours: [{ date: '2099-01-01', closed: true, periods: [] }] })}'`],
  ['【反例】主連携でない Google 接続の写しだけ更新する', () => `INSERT INTO rt_google_connections(id,store_id,line_account_id,location_name,status,connected_at,sort_order) VALUES('gc2','s','a','accounts/1/locations/2','connected','2026-12-02T00:00:00Z',1);
    INSERT INTO rt_google_profiles(store_id,connection_id,location_name,profile_json,fingerprint,fetched_at) VALUES('s','gc2','accounts/1/locations/2','${googleProfile('CLOSED_TEMPORARILY', { name: 'locations/2' })}','g2','2026-12-02T00:00:00Z')`],
  ['営業時間の版だけ上がる（内容は同じ）', () => 'UPDATE rt_opening_hours_settings SET version=version+1'],
  ['Google の写しの取得時刻・指紋だけ変わる', () => "UPDATE rt_google_profiles SET fetched_at='2026-12-21T00:00:00Z',updated_at='2026-12-21T00:00:00Z',fingerprint='f9'"],
  ['別の日の予約が入る', () => `INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES('far','s','manual','客',2,'${new Date(Date.parse(START) + 7 * 86_400_000).toISOString()}','${new Date(Date.parse(END) + 7 * 86_400_000).toISOString()}','t1','confirmed')`],
];
describe('空きを読んだ後に関係の無い値が変わっても、書き込む', () => {
  it.each(unrelated)('%s', async (_label, change) => {
    const capacity = await restaurantSeatCapacity(t.db, 's', START, END);
    t.raw.exec(change());
    await capacity.commit([insertNew()]);
    expect(t.raw.prepare("SELECT count(*) n FROM rt_reservations WHERE id='new'").get()).toEqual({ n: 1 });
  });
});

describe('繰り上げ：空きを読んだ後・仮押さえを書く前に変わったら、繰り上げない', () => {
  beforeEach(() => {
    t.raw.exec("DELETE FROM rt_reservations WHERE id='old'");
    t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES('w','s',?,?,2,'客','Uw','line:Uw','waiting')").run(START, END);
  });
  /** 仮押さえの UPDATE を組み立てる直前（空きの判定はすべて済んだ後）に change を流す。 */
  async function promoteWith(change: string | null) {
    const prepare = t.db.prepare.bind(t.db);
    let changed = false;
    t.db.prepare = (sql: string) => {
      if (change && !changed && sql.includes("status='invited',hold_minutes")) { changed = true; t.raw.exec(change); }
      return prepare(sql);
    };
    const result = await promoteSeatWaitlist(t.db, { storeId: 's', startsAt: START, tableId: 't1' });
    t.db.prepare = prepare;
    expect(changed).toBe(Boolean(change));
    return { result, row: t.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='w'").get() };
  }
  it('変わっていなければ繰り上げる（対照）', async () => {
    expect(await promoteWith(null)).toMatchObject({ result: { promoted: true }, row: { status: 'invited' } });
  });
  it.each([
    ['店が営業時間を閉じた', `UPDATE rt_opening_hours_settings SET hours_json='${closedWeek}',version=version+1`],
    ['Google の営業時間が臨時休業になった', `UPDATE rt_google_profiles SET profile_json='${googleProfile('CLOSED_TEMPORARILY')}',fingerprint='f2'`],
    ['受付配分が減った', `UPDATE account_settings SET value='${allocation(1)}' WHERE id='alloc'`],
    ['卓が止まった', "UPDATE rt_tables SET is_active=0"],
    ['待っている組の人数が変わった', "UPDATE rt_seat_waitlist SET guest_count=8 WHERE id='w'"],
    ['待っている組の日時が変わった', `UPDATE rt_seat_waitlist SET ends_at='${new Date(Date.parse(END) + 30 * 60_000).toISOString()}' WHERE id='w'`],
  ])('%s', async (_label, change) => {
    expect(await promoteWith(change)).toMatchObject({ result: { promoted: false }, row: { status: 'waiting' } });
  });
});

// 締め切り（開始1時間前）は書く時の時計で確かめる。JS の時計と SQL の now を同じ時刻にそろえ、空きを読んだ後に進める。
describe('繰り上げ：空きを読んだ後に開始1時間前を過ぎたら、仮押さえを書かない', () => {
  afterEach(() => vi.useRealTimers());
  it.each([[-1, true], [0, false], [1, false]] as const)('開始1時間前から %i ms', async (offset, promoted) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(Date.parse(START) - 3_600_001));
    useSqliteClock(t.raw, () => new Date());
    t.raw.exec("DELETE FROM rt_reservations");
    t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES('clock','s',?,?,2,'客','Uclock','line:Uclock','waiting')").run(START, END);
    const prepare = t.db.prepare.bind(t.db);
    let changed = false;
    t.db.prepare = (sql: string) => {
      if (!changed && sql.includes("status='invited',hold_minutes")) { changed = true; vi.setSystemTime(new Date(Date.parse(START) - 3_600_000 + offset)); }
      return prepare(sql);
    };
    const result = await promoteSeatWaitlist(t.db, { storeId: 's', startsAt: START, tableId: 't1' });
    t.db.prepare = prepare;
    expect(changed).toBe(true);
    expect(result.promoted).toBe(promoted);
    expect(t.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='clock'").get()).toEqual({ status: promoted ? 'invited' : 'waiting' });
  });
});
