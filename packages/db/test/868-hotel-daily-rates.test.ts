import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  isActiveHotelAccount, resolveHotelBookingPriceQuote, purgeTablesChildFirst, tenantScopeCondition,
} from '../src/index.js';
import { asD1 } from './d1-test-helper.js';

describe('ホテルの日別料金と見積', () => {
  let sqlite: Database.Database;
  let db: D1Database;
  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    sqlite.exec(readFileSync(new URL('../bootstrap.sql', import.meta.url), 'utf8'));
    sqlite.exec(`
      INSERT INTO tenants(id,name) VALUES ('tenant-a','A'),('tenant-b','B');
      INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
      VALUES ('a','tenant-a','ca','A','token','secret'),('b','tenant-b','cb','B','token','secret');
      INSERT INTO account_styles(line_account_id,style,selected_at,updated_at) VALUES ('a','hotel','2027-01-01','2027-01-01');
      INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price)
      VALUES ('m','a','宿泊',1440,10000),('mb','b','宿泊',60,20000);
      INSERT INTO staff(id,line_account_id,name,display_name,is_designation_optional,nomination_fee)
      VALUES ('s','a','指定なし','指定なし',1,1000),('sb','b','B室','B室',0,0);
      INSERT INTO staff_menus(staff_id,menu_id) VALUES ('s','m'),('sb','mb'),('s','mb'),('sb','m');
      INSERT INTO booking_settings(id,line_account_id,timezone,version) VALUES ('settings','a','Asia/Tokyo',7);
    `);
    db = asD1(sqlite);
  });
  afterEach(() => sqlite.close());
  const insert = (id = 'rate', account = 'a', menu = 'm', staff = 's', date = '2027-01-02', price: unknown = 15000) => {
    sqlite.prepare(`INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price)
      VALUES (?,?,?,?,?,?)`).run(id, account, menu, staff, date, price);
  };
  const revision = (account = 'a', menu = 'm', value: unknown = 1) =>
    sqlite.prepare('INSERT INTO booking_rate_revisions(line_account_id,menu_id,revision) VALUES (?,?,?)').run(account, menu, value);
  const quote = (extra = {}) => resolveHotelBookingPriceQuote(db, {
    lineAccountId: 'a', menuId: 'm', staffId: 's', startsAtIso: '2027-01-01T16:00:00Z',
    nominated: true, addons: [], omakaseStaffId: '__none__', ...extra,
  });

  test.each([undefined, null, '', '   '])('仮枠の識別が未指定なら見積を計算しない: %s', async (omakaseStaffId) => {
    insert();
    await expect(quote({ omakaseStaffId, allowVirtualSlot: true })).rejects.toThrow(TypeError);
  });

  test('日付・金額・リビジョン・一意制約と0円を守る', () => {
    for (const date of ['2027-02-29','2027-13-01','2027-1-01','invalid']) {
      expect(() => insert('invalid', 'a', 'm', 's', date)).toThrow();
    }
    for (const price of [-1, 100000001, 0.5, 'invalid']) {
      expect(() => insert('invalid', 'a', 'm', 's', '2027-01-02', price)).toThrow();
    }
    for (const value of [0, -1, 1.5, 'invalid']) expect(() => revision('a', 'm', value)).toThrow();
    insert('rate', 'a', 'm', 's', '2027-01-02', 0);
    expect(() => insert('duplicate')).toThrow(/UNIQUE/);
    revision();
    expect(() => revision()).toThrow(/UNIQUE/);
  });

  test.each([
    ["UPDATE menus SET deleted_at='2027-01-01' WHERE id='m'"],
    ["UPDATE staff SET deleted_at='2027-01-01' WHERE id='s'"],
    ["UPDATE menus SET price_mode='free', base_price=0 WHERE id='m'"],
    ["UPDATE menus SET price_mode='inquiry', base_price=0 WHERE id='m'"],
    ["UPDATE staff_menus SET is_offered=0 WHERE staff_id='s'"],
  ])('提供不可のINSERTと所属UPDATEを拒む: %s', (change) => {
    insert();
    sqlite.exec(change);
    expect(() => insert('second', 'a', 'm', 's', '2027-01-03')).toThrow('daily_rate_scope_invalid');
    expect(() => sqlite.exec("UPDATE booking_daily_rates SET staff_id=staff_id")).toThrow('daily_rate_scope_invalid');
    // 金額だけの更新と監査担当者の消去は所属検査を再実行しない。
    sqlite.exec('UPDATE booking_daily_rates SET price=16000');
  });

  test('別店舗を4本の所属トリガーが拒み、実部屋の名前・指名なし表示は拒まない', () => {
    insert();
    revision();
    for (const [account, menu, staff] of [['a','mb','s'],['a','m','sb'],['b','m','sb']]) {
      expect(() => insert('bad', account, menu, staff)).toThrow('daily_rate_scope_invalid');
    }
    for (const assignment of ["menu_id='mb'","staff_id='sb'","line_account_id='b'"]) {
      expect(() => sqlite.exec('UPDATE booking_daily_rates SET '+assignment)).toThrow('daily_rate_scope_invalid');
    }
    expect(() => revision('a','mb')).toThrow('daily_rate_revision_scope_invalid');
    expect(() => revision('b','m')).toThrow('daily_rate_revision_scope_invalid');
    for (const assignment of ["menu_id='mb'","line_account_id='b'"]) {
      expect(() => sqlite.exec('UPDATE booking_rate_revisions SET '+assignment)).toThrow('daily_rate_revision_scope_invalid');
    }
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM booking_daily_rates').get()).toEqual({ n: 1 });
  });

  test('見積はプランと部屋の店舗、料金の日付と部屋をそれぞれ限定する', async () => {
    sqlite.exec(`INSERT INTO account_styles(line_account_id,style,selected_at,updated_at)
      VALUES ('b','hotel','2027-01-01','2027-01-01');
      INSERT INTO staff(id,line_account_id,name,display_name) VALUES ('s2','a','室2','室2');
      INSERT INTO staff_menus(staff_id,menu_id) VALUES ('s2','m');`);
    insert('room2','a','m','s2','2027-01-02',22222);
    insert('tomorrow','a','m','s','2027-01-03',33333);
    expect(await quote({ menuId: 'mb', staffId: 'sb' })).toBeNull();
    expect(await quote({ staffId: 'sb' })).toBeNull();
    expect(await quote({ menuId: 'mb' })).toBeNull();
    expect(await quote()).toMatchObject({ unitPrice: 10000 });
    expect(await quote({ staffId: 's2' })).toMatchObject({ unitPrice: 22222 });
  });

  test('時差設定の前後の空白を除いて開始日の料金を選ぶ', async () => {
    sqlite.exec("UPDATE booking_settings SET timezone=' America/New_York '");
    insert('ny','a','m','s','2027-01-01',12345);
    expect(await quote()).toMatchObject({ targetDate: '2027-01-01', unitPrice: 12345 });
  });

  test('監査担当者の削除はSET NULLになり、削除済みプランでも衝突しない', () => {
    sqlite.exec("INSERT INTO staff_members(id,name,email,role,api_key) VALUES ('editor','担当','editor@example.test','admin','test-editor-key')");
    insert(); revision();
    sqlite.exec(`UPDATE booking_daily_rates SET updated_by_staff_id='editor';
      UPDATE booking_rate_revisions SET updated_by_staff_id='editor';
      UPDATE menus SET deleted_at='2027-01-01' WHERE id='m';
      DELETE FROM staff_members WHERE id='editor';`);
    for (const table of ['booking_daily_rates','booking_rate_revisions']) {
      expect(sqlite.prepare('SELECT updated_by_staff_id FROM '+table).get()).toEqual({ updated_by_staff_id: null });
    }
  });

  test.each(['menus','staff','line_accounts'])('%sの削除で連鎖削除する', (parent) => {
    insert(); revision();
    // 既存の非CASCADEな関連を先に解く。
    sqlite.exec("DELETE FROM staff_menus; DELETE FROM booking_settings; DELETE FROM account_styles;");
    if (parent === 'line_accounts') sqlite.exec('BEGIN; PRAGMA defer_foreign_keys=ON;');
    sqlite.prepare('DELETE FROM '+parent+' WHERE id=?').run(parent === 'menus' ? 'm' : parent === 'staff' ? 's' : 'a');
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM booking_daily_rates').get()).toEqual({ n: 0 });
    if (parent !== 'staff') expect(sqlite.prepare('SELECT COUNT(*) AS n FROM booking_rate_revisions').get()).toEqual({ n: 0 });
    if (parent === 'line_accounts') sqlite.exec("DELETE FROM menus WHERE line_account_id='a'; DELETE FROM staff WHERE line_account_id='a'; COMMIT;");
  });

  test('6本の明示索引をSEARCHで使用しSCANしない', () => {
    for (const [table, condition, index] of [
      ['booking_daily_rates', "line_account_id='a' AND menu_id='m' AND target_date='2027-01-02'", 'idx_booking_daily_rates_account_menu_date'],
      ['booking_daily_rates', "menu_id='m'", 'idx_booking_daily_rates_menu_id'],
      ['booking_daily_rates', "staff_id='s' AND target_date='2027-01-02'", 'idx_booking_daily_rates_staff_date'],
      ['booking_daily_rates', "updated_by_staff_id='editor'", 'idx_booking_daily_rates_updated_by_staff_id'],
      ['booking_rate_revisions', "menu_id='m'", 'idx_booking_rate_revisions_menu_id'],
      ['booking_rate_revisions', "updated_by_staff_id='editor'", 'idx_booking_rate_revisions_updated_by_staff_id'],
    ]) {
      const plan = sqlite.prepare('EXPLAIN QUERY PLAN SELECT * FROM '+table+' INDEXED BY '+index+' WHERE '+condition).all() as { detail: string }[];
      expect(plan.every((row) => row.detail.includes('SEARCH') && !row.detail.includes('SCAN'))).toBe(true);
    }
  });

  test('退会削除順と他社の行の維持', () => {
    insert(); revision();
    insert('other','b','mb','sb'); revision('b','mb');
    const otherRows = new Map(['booking_daily_rates','booking_rate_revisions'].map((table) =>
      [table, sqlite.prepare("SELECT * FROM "+table+" WHERE line_account_id='b'").all()]));
    const order = purgeTablesChildFirst();
    for (const table of ['booking_daily_rates','booking_rate_revisions']) {
      for (const parent of ['menus','staff','line_accounts']) {
        expect(order.indexOf(table)).toBeLessThan(order.indexOf(parent));
      }
      sqlite.prepare('DELETE FROM '+table+' WHERE '+tenantScopeCondition(table)).run('tenant-a');
      expect(sqlite.prepare('SELECT * FROM '+table).all()).toEqual(otherRows.get(table));
      expect(sqlite.prepare('SELECT line_account_id FROM '+table).all()).toEqual([{ line_account_id: 'b' }]);
    }
  });

  test('有効ホテルだけを認める', async () => {
    expect(await isActiveHotelAccount(db,'a')).toBe(true);
    expect(await isActiveHotelAccount(db,'b')).toBe(false);
    for (const change of ["style='standard'","selection_mode='later'","selection_mode='manual'","selected_at=NULL"]) {
      sqlite.exec("UPDATE account_styles SET style='hotel', selection_mode='configured', selected_at='2027-01-01'");
      sqlite.exec('UPDATE account_styles SET '+change);
      expect(await isActiveHotelAccount(db,'a')).toBe(false);
      expect(await quote()).toBeNull();
    }
  });

  test('ホテル判定は主キー索引1読取、見積は設定版を含む2読取に収める', async () => {
    const plan = sqlite.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM account_styles WHERE line_account_id='a' AND style='hotel' AND selection_mode='configured' AND selected_at IS NOT NULL").all() as { detail: string }[];
    expect(plan.every((row) => row.detail.includes('SEARCH') && !row.detail.includes('SCAN'))).toBe(true);
    let reads = 0;
    const counted = { prepare(sql: string) { reads++; return db.prepare(sql); } } as D1Database;
    expect(await isActiveHotelAccount(counted, 'a')).toBe(true);
    expect(reads).toBe(1);
    reads = 0;
    const result = await resolveHotelBookingPriceQuote(counted, {
      lineAccountId: 'a', menuId: 'm', staffId: 's', startsAtIso: '2027-01-01T16:00:00Z',
      nominated: false, addons: [], omakaseStaffId: '__none__',
    });
    expect(result?.settingsVersion).toBe(7);
    expect(reads).toBe(2);
  });

  test('日別優先・開始日1回分・時差・版・部屋時間上書き・個人情報なしの内訳', async () => {
    insert();
    insert('tomorrow','a','m','s','2027-01-03',99000);
    const daily = await quote();
    expect(daily).toMatchObject({ targetDate: '2027-01-02', unitPrice: 15000,
      totalPrice: 16000, durationMinutes: 1440, endsAt: '2027-01-02T16:00:00.000Z', settingsVersion: 7 });
    expect(daily?.expectedQuotePayload).toEqual({ staff_id: 's', price_mode: 'fixed',
      unit_price: 15000, total_price: 16000, target_date: '2027-01-02', ends_at: '2027-01-02T16:00:00.000Z' });
    expect(JSON.parse(daily!.menuSnapshotJson)).toEqual({ pricing_breakdown: {
      unit_price: 15000, nomination_fee: 1000, addon_price: 0, total_price: 16000, target_date: '2027-01-02',
    } });
    sqlite.exec("DELETE FROM booking_daily_rates; UPDATE staff_menus SET override_price=12000, override_duration_minutes=60;");
    expect(await quote({ addons: [{ price: 2200, duration_minutes: 30 }] })).toMatchObject({
      unitPrice: 12000, totalPrice: 15200, durationMinutes: 90, endsAt: '2027-01-01T17:30:00.000Z',
    });
    sqlite.exec("UPDATE staff_menus SET override_price=NULL; UPDATE booking_settings SET timezone='America/Los_Angeles', version=8;");
    expect(await quote()).toMatchObject({ unitPrice: 10000, targetDate: '2027-01-01', settingsVersion: 8 });
    sqlite.exec("UPDATE booking_settings SET timezone='broken'");
    expect(await quote()).toMatchObject({ targetDate: '2027-01-02' });
    sqlite.exec('DELETE FROM booking_settings');
    expect(await quote()).toMatchObject({ targetDate: '2027-01-02', settingsVersion: 0 });
  });

  test.each(['free','inquiry'])('%s＋朝食と部屋別額・指名料を維持する', async (mode) => {
    sqlite.prepare('UPDATE menus SET price_mode=?, base_price=0 WHERE id=?').run(mode,'m');
    expect(await quote({ nominated: false, addons: [{ price: 2200, duration_minutes: 0 }] })).toMatchObject({ totalPrice: 2200 });
    sqlite.exec('UPDATE staff_menus SET override_price=5000');
    expect(await quote({ addons: [{ price: 2200, duration_minutes: 0 }] })).toMatchObject({ totalPrice: 8200 });
  });

  test('仮枠は明示許可時だけ日別と指名料を無効にし、ホテル切替・提供停止で見積を止める', async () => {
    insert();
    expect(await quote({ omakaseStaffId: 's' })).toBeNull();
    expect(await quote({ omakaseStaffId: 's', allowVirtualSlot: false })).toBeNull();
    expect(await quote({ omakaseStaffId: 's', allowVirtualSlot: true })).toMatchObject({ unitPrice: 10000, totalPrice: 10000 });
    expect(await quote({ omakaseStaffId: '__none__' })).toMatchObject({ totalPrice: 16000 });
    expect(await quote({ staffId: 'sb' })).toBeNull();
    for (const change of [
      "UPDATE account_styles SET style='standard'",
      "UPDATE staff_menus SET is_offered=0",
      "UPDATE staff SET is_active=0 WHERE id='s'",
      "UPDATE menus SET is_active=0 WHERE id='m'",
      "UPDATE staff SET deleted_at='2027-01-01' WHERE id='s'",
      "UPDATE menus SET deleted_at='2027-01-01' WHERE id='m'",
    ]) {
      sqlite.exec(change);
      expect(await quote()).toBeNull();
      sqlite.exec("UPDATE account_styles SET style='hotel'; UPDATE staff_menus SET is_offered=1; UPDATE staff SET deleted_at=NULL, is_active=1; UPDATE menus SET deleted_at=NULL, is_active=1;");
    }
  });
});

test('Workerの退会処理でも退会会社の日別料金だけ消す', async () => {
  const { createTestD1 } = await import('../../../apps/worker/src/test-utils/d1-sqlite.js');
  const { processTenantDataPurge } = await import('../../../apps/worker/src/services/tenant-data-purge.js');
  const s = createTestD1({ foreignKeys: true, now: () => new Date('2027-01-10T00:00:00Z') });
  try {
    for (const id of ['ended', 'live']) {
      s.raw.prepare('INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES (?,?,?,?)')
        .run(id, id, id === 'ended' ? 'canceled' : 'active', id === 'ended' ? '2026-01-01' : null);
      s.raw.prepare(`INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret)
        VALUES (?,?,?,?,?,?)`).run(id,id,id,id,'token','secret');
      s.raw.prepare('INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES (?,?,?,60,10000)')
        .run(id,id,id);
      s.raw.prepare('INSERT INTO staff(id,line_account_id,name,display_name) VALUES (?,?,?,?)').run(id,id,id,id);
      s.raw.prepare('INSERT INTO staff_menus(staff_id,menu_id) VALUES (?,?)').run(id,id);
      s.raw.prepare(`INSERT INTO booking_daily_rates(id,line_account_id,menu_id,staff_id,target_date,price)
        VALUES (?,?,?,?,'2027-01-02',15000)`).run(id,id,id,id);
      s.raw.prepare('INSERT INTO booking_rate_revisions(line_account_id,menu_id) VALUES (?,?)').run(id,id);
    }
    const result = await processTenantDataPurge({ DB: s.db, TENANT_PERSONAL_DATA_PURGE_ENABLED: 'true' },
      { now: '2027-01-10T00:00:00.000Z' });
    expect(result.failedTenants).toBe(0);
    expect(result.completed).toBe(1);
    for (const table of ['booking_daily_rates', 'booking_rate_revisions']) {
      expect(s.raw.prepare('SELECT line_account_id FROM '+table).all()).toEqual([{ line_account_id: 'live' }]);
    }
    expect(s.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { s.raw.close(); }
});
