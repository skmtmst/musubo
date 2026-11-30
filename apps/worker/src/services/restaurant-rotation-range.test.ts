import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withDisplayReadCache } from '@line-crm/db/src/display-read-cache.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { restaurantRotation, restaurantRotationRange } from './restaurant-rotation.js';
import { styleSnapshot } from './style-analytics.js';

let fixture: SqliteD1;
beforeEach(() => {
  fixture = createTestD1();
  fixture.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('a','a','店','','');
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','a','組織');
    INSERT INTO rt_stores(id,organization_id,line_account_id,name,code) VALUES('store','org','a','店','S');
    INSERT INTO rt_tables(id,store_id,code,label,min_capacity,max_capacity,seat_type) VALUES('table','store','1','1',1,4,'table');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status) VALUES
      ('r1','store','phone','客',2,'2026-10-09T13:00:00Z','2026-10-09T16:00:00Z','no_show'),
      ('r2','store','phone','客',1,'2026-10-10T13:00:00Z','2026-10-10T14:00:00Z','confirmed'),
      ('r3','store','phone','客',1,'2026-10-08T14:00:00Z','2026-10-08T16:00:00Z','visited');
    INSERT INTO rt_reservation_table_links(reservation_id,table_id) VALUES('r3','table');
    INSERT INTO rt_seat_visit_marks(id,reservation_id,store_id,kind,marked_at) VALUES('v3','r3','store','visited','2026-10-08T14:00:00Z');
    UPDATE rt_reservations SET departed_at='2026-10-08T16:00:00Z' WHERE id='r3';`);
  fixture.raw.prepare("INSERT INTO rt_opening_hours_settings(store_id,hours_json,updated_by) VALUES('store',?,'staff')")
    .run(JSON.stringify(Array.from({length: 7}, (_, weekday) => ({ weekday, periods: [{ opensAt: '09:00', closesAt: '22:00' }] }))));
  fixture.raw.prepare("INSERT INTO rt_closures(id,store_id,start_date,end_date,all_day,start_time,end_time,kind,table_ids_json,periods_json,created_by) VALUES('closed','store','2026-10-09','2026-10-09',0,'13:00','14:00','temporary_closed','[]',?,'staff')")
    .run(JSON.stringify([{ startsAt: '2026-10-09T04:00:00Z', endsAt: '2026-10-09T05:00:00Z' }]));
});

it('飲食店の分析結果も日別の集計と一致する', async () => {
  const now = Date.parse('2026-11-15T00:00:00Z');
  const dates = Array.from({length: 30}, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  const expected = [];
  for (const date of dates) expected.push({ storeId: 'store', ...await restaurantRotation(fixture.db, 'store', date, now) });
  let requests = 0;
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, key) {
        if (key === 'bind') return (...args: unknown[]) => wrap(target.bind(...args));
        if (key === 'first' || key === 'all' || key === 'run') return (...args: unknown[]) => {
          requests++;
          return Reflect.apply(target[key], target, args);
        };
        return Reflect.get(target, key, target);
      },
    });
    originals.set(proxy, statement);
    return proxy;
  };
  const measuredDb = new Proxy(fixture.db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (key === 'batch') return (statements: D1PreparedStatement[]) => {
        requests++;
        return target.batch(statements.map(statement => originals.get(statement) ?? statement));
      };
      return Reflect.get(target, key, target);
    },
  });
  const snapshot = await styleSnapshot(measuredDb, 'a', 'restaurant', { from: '2026-10-01', to: '2026-10-31' }, undefined, now, { kinds: ['restaurant'] });
  expect(snapshot.analytics.rotation).toEqual(expected);
  expect(requests).toBeLessThanOrEqual(14);
});

it('31日分でも日ごとの順番と数値を保つ', async () => {
  const now = Date.parse('2026-11-15T00:00:00Z');
  const dates = Array.from({length: 31}, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  const expected = [];
  for (const date of dates) {
    expected.push({ storeId: 'store', ...await restaurantRotation(fixture.db, 'store', date, now) });
  }
  const snapshot = await styleSnapshot(fixture.db, 'a', 'restaurant', { from: '2026-10-01', to: '2026-11-01' }, undefined, now, { kinds: ['restaurant'] });
  expect(snapshot.analytics.rotation).toEqual(expected);
});
afterEach(() => fixture.raw.close());

it('30日分の回転率は日別計算と同じ結果を返し、問い合わせをまとめる', async () => {
  const now = Date.parse('2026-11-15T00:00:00Z');
  const dates = Array.from({length: 30}, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  const expected = [];
  for (const date of dates) expected.push(await restaurantRotation(fixture.db, 'store', date, now));
  const batch = vi.spyOn(fixture.db, 'batch');
  const actual = await withDisplayReadCache(fixture.db, db => restaurantRotationRange(db, 'store', dates, now));
  expect(actual).toEqual(expected);
  expect(batch).toHaveBeenCalledTimes(1);
});

it('30日分を日別に順番に読む場合より D1 の通信回数が減る', async () => {
  const dates = Array.from({length: 30}, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  let requests = 0;
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(statement, {
      get(target, key) {
        if (key === 'bind') return (...args: unknown[]) => wrap(target.bind(...args));
        if (key === 'first' || key === 'all') return (...args: unknown[]) => {
          requests++;
          return Reflect.apply(target[key], target, args);
        };
        return Reflect.get(target, key, target);
      },
    });
    originals.set(proxy, statement);
    return proxy;
  };
  const db = new Proxy(fixture.db, {
    get(target, key) {
      if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql));
      if (key === 'batch') return (statements: D1PreparedStatement[]) => {
        requests++;
        return target.batch(statements.map(s => originals.get(s) ?? s));
      };
      return Reflect.get(target, key, target);
    },
  });
  for (const date of dates) await restaurantRotation(db, 'store', date);
  const previousRequests = requests;
  requests = 0;
  await withDisplayReadCache(db, cached => restaurantRotationRange(cached, 'store', dates));
  expect(previousRequests).toBeGreaterThan(100);
  expect(requests).toBeLessThan(15);
});
