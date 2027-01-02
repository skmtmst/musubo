import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware } from '../middleware/auth.js';
import { isAllowedForStoreDevice } from '../middleware/store-device-guard.js';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';
import { UPCOMING_RESERVATION_CAP } from '../services/restaurant-upcoming-customers.js';
import { restaurantTest } from './restaurant-test.js';

type Item = {
  key: string; visitCount: number | null; friend: { id: string; pictureUrl: string | null } | null;
  reservations: Array<Record<string, unknown>>;
};
type Body = { data: { items: Item[]; total: number; reservationTotal: number; truncated: boolean } };

let fixture: ReturnType<typeof createStyleScheduleFixture>;
let app: Hono<Env>;
let statements = 0;

const book = (id: string, name: string, startsAt: string, more: Record<string, unknown> = {}) => {
  const row = { id, store_id: 'store', source: 'phone', customer_name: name, customer_phone: null, line_uid: null, guest_count: 2, starts_at: startsAt, ends_at: new Date(Date.parse(startsAt) + 7_200_000).toISOString(), status: 'confirmed', ...more };
  const columns = Object.keys(row);
  fixture.raw.prepare(`INSERT INTO rt_reservations(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`).run(...Object.values(row));
};
const grant = (edit: string[], view: string[] = []) => fixture.raw.prepare("UPDATE staff_members SET permission_keys=?,view_permission_keys=? WHERE id='staff'").run(JSON.stringify(edit), JSON.stringify(view));
const call = (query = '', storeId = 'store') => app.request(`/api/restaurant-test/customers/upcoming?account_id=a&storeId=${storeId}${query}`, { headers: { Authorization: 'Bearer staff-key' } }, {
  DB: new Proxy(fixture.db, { get(target, key) { if (key === 'prepare') return (sql: string) => { statements += 1; return target.prepare(sql); }; const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value; } }),
  DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true',
} as unknown as Env['Bindings']);
const read = async (query = '') => { const response = await call(query); expect(response.status).toBe(200); return (await response.json() as Body).data; };
const names = (data: Body['data']) => data.items.map(item => item.reservations.map(row => row.id));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-01T03:00:00Z') });
  fixture = createStyleScheduleFixture();
  fixture.raw.prepare('UPDATE tenants SET feature_packs=? WHERE id=?').run('["restaurant"]', DEFAULT_TENANT_ID);
  fixture.raw.prepare('UPDATE rt_organizations SET tenant_id=?').run(DEFAULT_TENANT_ID);
  fixture.raw.exec("DELETE FROM rt_reservations; UPDATE friends SET picture_url='https://example.test/f.png' WHERE id='f'");
  fixture.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,permission_keys,view_permission_keys) VALUES('staff','担当','staff','staff-key',?,'all','[]','[]')").run(DEFAULT_TENANT_ID);
  grant(['/restaurant-test/reservations', '/friends']);
  app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.route('/', restaurantTest);
});
afterEach(() => { fixture.raw.close(); vi.useRealTimers(); });

describe('これからの予約があるお客さま', () => {
  it('今日からの予約だけを、次の来店が近い順に1人1行で返す', async () => {
    book('later', '乙', '2026-11-05T09:00:00Z', { customer_phone: '090-1111-2222' });
    book('tonight', '甲', '2026-11-01T18:00:00+09:00');
    book('later-2', '乙', '2026-11-03T09:00:00Z', { customer_phone: '０９０１１１１２２２２' });
    book('this-morning', '丙', '2026-10-31T15:30:00Z', { status: 'visited' });
    book('yesterday', '昨日', '2026-10-31T14:30:00Z');
    book('cancelled', '取消', '2026-11-02T09:00:00Z', { status: 'cancelled' });
    book('no-show', '無断', '2026-11-02T09:00:00Z', { status: 'no_show' });
    book('hold', '押さえ', '2026-11-02T09:00:00Z', { status: 'pending', hold_expires_at: '2026-11-01T04:00:00Z' });
    book('left', '退店', '2026-11-01T01:00:00Z', { status: 'visited', departed_at: '2026-11-01T02:00:00Z' });
    const data = await read();
    expect(names(data)).toEqual([['this-morning'], ['tonight'], ['later-2', 'later']]);
    expect(data).toMatchObject({ total: 3, reservationTotal: 4, truncated: false });
  });

  it('同じ人は LINE か電話の一致だけでまとめ、確かめられない人は別の行に残す', async () => {
    book('line', '顧客 花子', '2026-11-02T01:00:00Z', { line_uid: 'Uf', customer_phone: '09033334444' });
    book('same-phone', '花子（電話）', '2026-11-02T02:00:00Z', { customer_phone: '090-3333-4444' });
    book('walk-1', '山田', '2026-11-02T03:00:00Z');
    book('walk-2', '山田', '2026-11-02T04:00:00Z');
    book('home-1', '父', '2026-11-02T05:00:00Z', { line_uid: 'U1', customer_phone: '0355556666' });
    book('home-2', '母', '2026-11-02T06:00:00Z', { line_uid: 'U2', customer_phone: '0355556666' });
    book('home-3', '家', '2026-11-02T07:00:00Z', { customer_phone: '0355556666' });
    book('short-1', '短い番号', '2026-11-02T08:00:00Z', { customer_phone: '1234' });
    book('short-2', '短い番号', '2026-11-02T09:00:00Z', { customer_phone: '1234' });
    expect(names(await read())).toEqual([['line', 'same-phone'], ['walk-1'], ['walk-2'], ['home-1'], ['home-2'], ['home-3'], ['short-1'], ['short-2']]);
  });

  it('来店の数は予約の詳細と同じ数え方で、連絡先のない人は null にする', async () => {
    for (const day of ['01', '02', '03']) book(`past-${day}`, '顧客 花子', `2026-09-${day}T09:00:00Z`, { line_uid: 'Uf', status: 'visited' });
    book('past-phone', '乙', '2026-09-04T09:00:00Z', { customer_phone: '090ー1111ー2222', status: 'seated' });
    book('past-phone-2', '乙', '2026-09-05T09:00:00Z', { customer_phone: '09011112222', status: 'visited' });
    book('past-cancelled', '乙', '2026-09-06T09:00:00Z', { customer_phone: '09011112222', status: 'cancelled' });
    book('other-store', '乙', '2026-09-07T09:00:00Z', { customer_phone: '09011112222', status: 'visited', store_id: 'other-store' });
    book('a', '顧客 花子', '2026-11-01T02:00:00Z', { line_uid: 'Uf', status: 'visited' });
    book('b', '乙', '2026-11-02T02:00:00Z', { customer_phone: '090-1111-2222' });
    book('c', '初めて', '2026-11-02T03:00:00Z', { customer_phone: '09099999999' });
    book('d', '連絡先なし', '2026-11-02T04:00:00Z');
    const data = await read();
    expect(data.items.map(item => [item.key, item.visitCount])).toEqual([['a', 3], ['b', 2], ['c', 0], ['d', null]]);
    const history = async (id: string) => ((await (await app.request(`/api/restaurant-test/customers/history?account_id=a&storeId=store&reservationId=${id}&excludeReservationId=${id}`, { headers: { Authorization: 'Bearer staff-key' } }, { DB: fixture.db, DEPLOY_ENV: 'test', RESTAURANT_TEST_ENABLED: 'true' } as unknown as Env['Bindings'])).json()) as { data: { visitCount: number | null } }).data.visitCount;
    expect(await Promise.all(['a', 'b', 'c', 'd'].map(history))).toEqual([3, 2, 0, null]);
  });

  it('ほかの店の予約・友だちを混ぜず、ほかの店は指定できない', async () => {
    fixture.raw.exec("INSERT INTO friends(id,line_user_id,line_account_id,display_name) VALUES('b-friend','Ub','b','別店の友だち')");
    book('mine', '顧客 花子', '2026-11-02T01:00:00Z', { line_uid: 'Uf' });
    book('stranger', '別店の友だち', '2026-11-02T02:00:00Z', { line_uid: 'Ub' });
    book('foreign', '別店', '2026-11-02T01:00:00Z', { store_id: 'foreign-store' });
    const data = await read();
    expect(data.items.map(item => [item.key, item.friend])).toEqual([['mine', { id: 'f', pictureUrl: 'https://example.test/f.png' }], ['stranger', null]]);
    fixture.raw.exec("UPDATE staff_members SET account_scope='accounts' WHERE id='staff'; INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('staff','a',datetime('now'))");
    expect(names(await read())).toEqual([['mine'], ['stranger']]);
    expect((await call('', 'foreign-store')).status).toBe(400);
  });

  it.each([['電話の予約が先', '02', '03'], ['LINEの予約が先', '03', '02']])('%sでも、同じ人の来店回数と友だちが出る', async (_label, phoneDay, lineDay) => {
    for (const day of ['01', '02', '03']) book(`old-${day}`, '花子', `2026-09-${day}T09:00:00Z`, { line_uid: 'Uf', status: 'visited' });
    book('by-phone', '花子', `2026-11-${phoneDay}T01:00:00Z`, { customer_phone: '09033334444' });
    book('by-line', '花子', `2026-11-${lineDay}T01:00:00Z`, { customer_phone: '09033334444', line_uid: 'Uf' });
    const { items } = await read();
    expect(items).toHaveLength(1); expect(items[0]).toMatchObject({ visitCount: 3, friend: { id: 'f' } }); expect(items[0]!.reservations).toHaveLength(2);
  });

  it('期間・名前・電話で絞り、続きを読める', async () => {
    book('d0', '山田 太郎', '2026-11-01T14:59:00Z', { customer_phone: '09011112222' });
    book('d6', '佐藤', '2026-11-07T14:59:00Z');
    book('d7', '鈴木', '2026-11-07T15:00:00Z');
    book('d30', '田中', '2026-12-01T14:59:00Z');
    book('d31', '高橋', '2026-12-01T15:00:00Z');
    book('d400', '来年', '2027-12-30T01:00:00Z');
    const keys = async (query: string) => (await read(query)).items.map(item => item.key);
    expect(await Promise.all(['&period=today', '&period=week', '&period=month', ''].map(keys))).toEqual([['d0'], ['d0', 'd6'], ['d0', 'd6', 'd7', 'd30'], ['d0', 'd6', 'd7', 'd30', 'd31']]);
    expect(await keys(`&q=${encodeURIComponent('山田太郎')}`)).toEqual(['d0']);
    expect(await keys(`&q=${encodeURIComponent('1111-22')}`)).toEqual(['d0']);
    expect(await keys('&limit=2&offset=2')).toEqual(['d7', 'd30']);
    expect(await read('&limit=2&offset=2')).toMatchObject({ total: 5 });
    expect(await Promise.all(['&period=year', '&limit=51', '&limit=0', '&offset=-1', `&q=${'x'.repeat(101)}`].map(async query => (await call(query)).status))).toEqual([400, 400, 400, 400, 400]);
  });

  it('人数が増えても問い合わせの回数は変わらず、予約は上限で区切る', async () => {
    book('one', '1人目', '2026-11-02T01:00:00Z', { customer_phone: '09000000000' });
    statements = 0; await read('&limit=50'); const single = statements;
    fixture.raw.transaction(() => { for (let i = 0; i < 49; i += 1) book(`n${i}`, `客${i}`, '2026-11-03T01:00:00Z', { customer_phone: `0901000${String(i).padStart(4, '0')}` }); })();
    statements = 0; expect((await read('&limit=50')).items).toHaveLength(50); expect(statements).toBe(single);
    fixture.raw.exec('DROP TRIGGER rt_inventory_reservation_insert');
    fixture.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
      SELECT 'm' || i,'store','phone','多' || i,2,'2026-11-04T01:00:00Z','2026-11-04T03:00:00Z','confirmed' FROM n`).run(UPCOMING_RESERVATION_CAP - 49);
    expect(await read('&limit=1')).toMatchObject({ total: UPCOMING_RESERVATION_CAP, truncated: true });
    // 並べる上限より先の予約も、名前と電話で見つかる。
    book('far', '探す 対象', '2026-11-05T01:00:00Z', { customer_phone: '08055556666' });
    for (const query of ['探す対象', '5555-66']) expect(await read(`&q=${encodeURIComponent(query)}`)).toMatchObject({ total: 1, truncated: false, items: [{ key: 'far' }] });
  });

  it('予約を見る権限がなければ断り、見るだけの人には電話とメモを伏せて番号から探させない', async () => {
    book('secret', '秘密 花子', '2026-11-02T01:00:00Z', { line_uid: 'Uf', customer_phone: '09012345678', note: '内部メモ', allergy_note: 'えび' });
    grant(['/friends']); expect((await call()).status).toBe(403);
    grant([], ['/restaurant-test/reservations']);
    const response = await call(); const text = await response.text();
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(text).not.toContain('09012345678'); expect(text).not.toContain('内部メモ');
    const [item] = (JSON.parse(text) as Body).data.items;
    expect(item).toMatchObject({ friend: null, reservations: [{ customer_phone: '090-****-5678', allergy_note: 'えび' }] });
    expect((await read('&q=12345678')).total).toBe(0);
    grant(['/restaurant-test/reservations']); expect((await read('&q=12345678')).total).toBe(1);
    expect(isAllowedForStoreDevice('GET', '/api/restaurant-test/customers/upcoming')).toBe(false);
  });
});
