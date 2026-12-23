import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantSeatCapacity } from './restaurant-seat-capacity.js';

// migration 834（REVIEW-WAITLIST 要修正3・REVIEW-MIGRATION-834）。
// DB の重なり検査は卓が決まっている物（卓を決めた予約と仮押さえ中の卓）だけを守る。
// 卓未定の予約を受け付けてよいかは、空き計算 planRestaurantSeats と同じ取引の写し照合（restaurantSeatCapacity の commit）で決める。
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

function table(id: string, min = 1, max = 4, joinGroup: string | null = null) {
  t.raw.prepare("INSERT INTO rt_tables(id,store_id,code,label,seat_type,min_capacity,max_capacity,is_active,join_group) VALUES(?,'s',?,?,'table',?,?,1,?)").run(id, id, id, min, max, joinGroup);
}
function autoAssignment(enabled: boolean) {
  t.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('auto','a','restaurant.table_auto_assignment:s',?)").run(JSON.stringify({ version: 1, data: { enabled } }));
}
const insertSql = "INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,table_id,status) VALUES(?,'s','manual','客',?,?,?,?,'confirmed')";
function reserve(id: string, tableId: string | null, guests = 2) { t.raw.prepare(insertSql).run(id, guests, START, END, tableId); }
/** 仮押さえ中の待ち（卓 tableId を押さえている）。 */
function hold(id: string, tableId: string, guests = 2) {
  t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES(?,'s',?,?,?,'待つ客',?,?,'waiting')").run(id, START, END, guests, `U-${id}`, `line:U-${id}`);
  t.raw.prepare("UPDATE rt_seat_waitlist SET status='invited',table_id=?,invited_at=?,hold_expires_at=?,notification_retry_key=? WHERE id=?").run(tableId, new Date().toISOString(), new Date(Date.now() + 1800_000).toISOString(), `retry-${id}`, id);
  expect(t.raw.prepare('SELECT status,table_id FROM rt_seat_waitlist WHERE id=?').get(id)).toEqual({ status: 'invited', table_id: tableId });
}
/** 管理画面・お客さまの受付と同じ手順：空きを計算し、卓未定（オフ）か選んだ卓（オン）で、写し照合と同じ取引に書く。 */
async function book(id: string, guests: number, read?: Awaited<ReturnType<typeof restaurantSeatCapacity>>) {
  const capacity = read ?? await restaurantSeatCapacity(t.db, 's', START, END);
  const selected = capacity.select({ startsAt: START, endsAt: END, guestCount: guests });
  if (!selected) return 'no_seat' as const;
  await capacity.commit([t.db.prepare(insertSql).bind(id, guests, START, END, capacity.settings.enabled ? selected.id : null)]);
  return selected.tableIds ?? [selected.id];
}

describe.each([['自動配席オフの店', false], ['自動配席オンの店', true]] as const)('%s', (_label, enabled) => {
  beforeEach(() => autoAssignment(enabled));

  it('仮押さえ中の待ちがいても、人数が入る空き卓があれば受け付ける', async () => {
    table('t1'); table('t2');hold('w', 't1');
    expect(await book('new', 2)).toEqual(['t2']);
  });

  it('【反例1】結合卓でなら入る組は、仮押さえ中でも受け付ける', async () => {
    table('held'); table('j1', 1, 4, 'g'); table('j2', 1, 4, 'g');hold('w', 'held');
    expect(await book('six', 6)).toEqual(['j1', 'j2']);
  });

  it('【反例2】最小人数の違う卓でも、ほかの卓未定の組と並べて置けるなら受け付ける', async () => {
    table('held'); table('big', 4, 6); table('small', 1, 2);hold('w', 'held');
    expect(await book('four', 4)).toEqual(['big']);
    expect(await book('pair', 2)).toEqual(['small']);
  });

  it('【反例3】結合卓を使う卓未定の組がいれば、その2卓は空きに数えず、次の組は断る', async () => {
    table('held'); table('j1', 1, 4, 'g'); table('j2', 1, 4, 'g');
    expect(await book('six', 6)).toEqual(['j1', 'j2']);
    hold('w', 'held');
    expect(await book('pair', 2)).toBe('no_seat');
  });

  it('空き卓が仮押さえ中の卓しかなければ断る（仮押さえの席は後から来た組に取られない）', async () => {
    table('t1'); table('t2');reserve('busy', 't2');hold('w', 't1');
    expect(await book('new', 2)).toBe('no_seat');
  });

  it('最後の1卓へ同時に2件：先に書いた1件だけ入り、あとの件は読んだ後に状態が変わったので書き込まない', async () => {
    table('t1');
    const first = await restaurantSeatCapacity(t.db, 's', START, END), second = await restaurantSeatCapacity(t.db, 's', START, END);
    expect(await book('a', 2, first)).toEqual(['t1']);
    await expect(book('b', 2, second)).rejects.toThrow('RESTAURANT_CAPACITY_CHANGED');
    expect(t.raw.prepare('SELECT id FROM rt_reservations').all()).toEqual([{ id: 'a' }]);
  });

  it('仮押さえと確定が同時：空きを読んだ後に最後の卓が仮押さえされたら、卓未定の予約は書き込まない', async () => {
    table('t1');
    const read = await restaurantSeatCapacity(t.db, 's', START, END);
    hold('w', 't1');
    await expect(book('late', 2, read)).rejects.toThrow('RESTAURANT_CAPACITY_CHANGED');
    expect(t.raw.prepare('SELECT count(*) n FROM rt_reservations').get()).toEqual({ n: 0 });
  });

  it('仮押さえと確定が同時：繰り上げが空きを読んだ後に卓未定の予約が入ったら、仮押さえは書き込まない', async () => {
    table('t1');
    t.raw.prepare("INSERT INTO rt_seat_waitlist(id,store_id,starts_at,ends_at,guest_count,customer_name,line_uid,identity_key,status) VALUES('w','s',?,?,2,'待つ客','U-w','line:U-w','waiting')").run(START, END);
    const read = await restaurantSeatCapacity(t.db, 's', START, END);
    expect(read.select({ startsAt: START, endsAt: END, guestCount: 2 })).not.toBeNull();
    expect(await book('first', 2)).toEqual(['t1']);
    await expect(read.commit([t.db.prepare("UPDATE rt_seat_waitlist SET status='invited',table_id='t1',invited_at=?,hold_expires_at=?,notification_retry_key='r' WHERE id='w' AND status='waiting'").bind(new Date().toISOString(), new Date(Date.now() + 1800_000).toISOString())])).rejects.toThrow('RESTAURANT_CAPACITY_CHANGED');
    expect(t.raw.prepare("SELECT status FROM rt_seat_waitlist WHERE id='w'").get()).toEqual({ status: 'waiting' });
  });

  it('DB の重なり検査：卓を決めた予約は、仮押さえ中の卓なら断り、ほかの空き卓なら通す', () => {
    table('t1'); table('t2');hold('w', 't1');
    expect(() => reserve('on-held', 't1')).toThrow('restaurant_table_conflict');
    expect(() => reserve('on-free', 't2')).not.toThrow();
  });

  it('DB の重なり検査：仮押さえ中でも、卓未定の予約の新規・卓未定へ戻す・来店などの状態の変更を一律には断らない', () => {
    table('t1'); table('j1', 1, 4, 'g'); table('j2', 1, 4, 'g');reserve('r2', 'j1');hold('w', 't1');
    expect(() => reserve('six', null, 6)).not.toThrow();
    expect(() => t.raw.exec("UPDATE rt_reservations SET table_id=NULL WHERE id='r2'")).not.toThrow();
    expect(() => t.raw.exec("UPDATE rt_reservations SET status='seated' WHERE id='six'")).not.toThrow();
  });
});

it('仮押さえの期限が切れた待ちの卓は空きに戻る', async () => {
  autoAssignment(false);table('t1');hold('w', 't1');
  t.raw.exec("UPDATE rt_seat_waitlist SET hold_expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minutes') WHERE id='w'");
  expect(await book('new', 2)).toEqual(['t1']);
});
