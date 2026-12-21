import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createBookingAvailabilityException,
  getBookingAdminSettings,
  listBookingAvailabilityExceptions,
  saveBookingAdminSettings,
  updateBookingAvailabilityException,
  updateBookingMenuSettings,
} from '../src/booking/settings.js';
import { asD1 } from './d1-test-helper.js';

const migration = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '323_booking_store_settings.sql'),
  'utf8',
);
const capacityMigration = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '326_booking_capacity_and_menu_resources.sql'),
  'utf8',
);
const businessHoursConfiguredMigration = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '391_booking_business_hours_configured.sql'),
  'utf8',
);
// 430 で booking_settings にリマインダ時刻の列が足された。
// saveBookingAdminSettings がその列を書くので、fixture も現行スキーマへ追従させる。
const auditAndReminderMigration = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '430_booking_audit_and_reminder_settings.sql'),
  'utf8',
);
// 502 で booking_settings に LIFF 日時表示の列が足された。書き側が参照するので同じく追従させる。
const liffDateViewMigration = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '502_booking_liff_date_view.sql'),
  'utf8',
);
// 559 で booking_settings にキャンセル待ち仮押さえ分数の列が足された。同じく追従させる。
const waitlistHoldMigration = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '559_booking_plus_repeat_waitlist_visit.sql'),
  'utf8',
);
// 490 で menu_versions 表ができ、updateBookingMenuSettings が保存のたび版を残す。
// 版に写す側が menus の列を読むので、表と一緒に追従させる。
const menuVersionsMigration = readFileSync(
  join(import.meta.dirname, '..', 'migrations', '490_menu_versions.sql'),
  'utf8',
);

describe('migration 323 店舗共通の予約設定', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    sqlite.exec(`
      CREATE TABLE line_accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE staff (
        id TEXT PRIMARY KEY,
        line_account_id TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE folders (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL
      );
      CREATE TABLE menus (
        id TEXT PRIMARY KEY,
        line_account_id TEXT NOT NULL,
        name TEXT NOT NULL,
        -- 版の写しが読む列 (036・091 の本番定義に合わせる)。
        -- duration_minutes の既定 60 は fixture 専用（本番は 036 で必須・既定なし）。
        category_label TEXT,
        folder_id TEXT REFERENCES folders(id),
        description TEXT,
        duration_minutes INTEGER NOT NULL DEFAULT 60,
        buffer_after_minutes INTEGER NOT NULL DEFAULT 0,
        base_price INTEGER NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        booking_window_days INTEGER,
        cutoff_hours_before INTEGER,
        cancel_deadline_hours_before INTEGER,
        intake_question TEXT,
        concurrent_capacity INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1,
        deleted_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO line_accounts (id, name, created_at) VALUES
        ('account-a', '本店', '2026-09-01T00:00:00.000+09:00'),
        ('account-b', '支店', '2026-09-01T00:00:00.000+09:00');
      INSERT INTO staff (id, line_account_id) VALUES
        ('staff-a', 'account-a'), ('staff-b', 'account-b');
      INSERT INTO menus
        (id, line_account_id, name, base_price, booking_window_days,
         cutoff_hours_before, cancel_deadline_hours_before, is_active, created_at, updated_at)
      VALUES
        ('menu-a', 'account-a', '相談', 8000, NULL, 2, NULL, 1, '2026-09-01', '2026-09-01'),
        ('menu-a-stop', 'account-a', '停止中', 0, 30, NULL, NULL, 0, '2026-09-01', '2026-09-01'),
        ('menu-b', 'account-b', '別店舗', 5000, NULL, NULL, NULL, 1, '2026-09-01', '2026-09-01');
    `);
    sqlite.exec(migration);
    sqlite.exec(capacityMigration);
    sqlite.exec(businessHoursConfiguredMigration);
    sqlite.exec(auditAndReminderMigration);
    sqlite.exec(liffDateViewMigration);
    sqlite.exec(waitlistHoldMigration);
    sqlite.exec(menuVersionsMigration);
    // 保存時の版履歴は、現在の所属と名称も写す。
    sqlite.exec('ALTER TABLE menu_versions ADD COLUMN folder_id TEXT; ALTER TABLE menu_versions ADD COLUMN folder_name TEXT;');
    sqlite.exec(`
      INSERT INTO booking_business_hours
        (id, booking_settings_id, weekday, start_time, end_time)
      VALUES
        ('hours-a-1', 'booking-settings-account-a', 1, '09:00', '12:00'),
        ('hours-a-2', 'booking-settings-account-a', 1, '13:00', '19:00');
      INSERT INTO booking_resources
        (id, line_account_id, name, resource_type, capacity)
      VALUES ('room-a', 'account-a', '相談室', 'room', 2);
    `);
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it('既存店舗とメニューへ安全な既定値と版を補う', () => {
    expect(sqlite.prepare(`SELECT line_account_id, timezone, booking_window_days,
      cutoff_minutes_before, approval_mode, version FROM booking_settings
      WHERE line_account_id = 'account-a'`).get()).toEqual({
      line_account_id: 'account-a',
      timezone: 'Asia/Tokyo',
      booking_window_days: 60,
      cutoff_minutes_before: 1440,
      approval_mode: 'automatic',
      version: 1,
    });
    expect(sqlite.prepare(`SELECT business_hours_configured FROM booking_settings
      WHERE line_account_id = 'account-a'`).get()).toEqual({ business_hours_configured: 0 });
    expect(() => sqlite.prepare(`UPDATE booking_settings SET business_hours_configured = 2
      WHERE line_account_id = 'account-a'`).run()).toThrow(/CHECK/);
    expect(sqlite.prepare(`SELECT price_mode, version FROM menus WHERE id = 'menu-a'`).get())
      .toEqual({ price_mode: 'fixed', version: 1 });
    expect(() => sqlite.prepare(`UPDATE menus SET price_mode = 'inquiry' WHERE id = 'menu-a'`).run())
      .toThrow(/CHECK/);
    expect(() => sqlite.prepare(`INSERT INTO booking_business_hours
      (id, booking_settings_id, weekday, start_time, end_time)
      VALUES ('bad-hours', 'booking-settings-account-a', 2, '25:00', '26:00')`).run())
      .toThrow(/CHECK/);
  });

  it('店舗設定は複数営業時間・店舗例外・実メニュー件数を同じアカウントだけ返す', async () => {
    await createBookingAvailabilityException(db, {
      lineAccountId: 'account-a',
      scopeKind: 'store',
      scopeId: null,
      dateFrom: '2026-12-30',
      dateTo: '2026-12-30',
      kind: 'closed',
      intervals: [],
      reason: '年末休業',
    });
    const settings = await getBookingAdminSettings(db, 'account-a');
    expect(settings).toMatchObject({
      lineAccountId: 'account-a',
      organizationName: '本店',
      version: 1,
      menuCount: 2,
      activeMenuCount: 1,
      inactiveMenuCount: 1,
      businessHoursConfigured: false,
      businessHours: expect.arrayContaining([{
        weekday: 1,
        intervals: [
          { start: '09:00', end: '12:00', capacity: 1 },
          { start: '13:00', end: '19:00', capacity: 1 },
        ],
      }]),
      exceptions: [expect.objectContaining({
        date: '2026-12-30', kind: 'closed', intervals: [], reason: '年末休業',
      })],
    });
    await expect(getBookingAdminSettings(db, 'missing')).resolves.toBeNull();
  });

  it('行が無い実在店舗だけに既定行を作り、以後は版が一致した更新だけを通す', async () => {
    sqlite.prepare(`DELETE FROM booking_settings WHERE line_account_id = 'account-b'`).run();
    const initial = {
      lineAccountId: 'account-b',
      expectedVersion: 0,
      timeZone: 'Asia/Tokyo',
      bookingWindowDays: 60,
      cutoffMinutesBefore: 1440,
      cancelDeadlineMinutesBefore: 1440,
      maxActiveBookingsPerFriend: 1,
      approvalMode: 'automatic' as const,
      holdMinutes: 15,
      slotGranularityMinutes: 15 as const,
    };
    await expect(saveBookingAdminSettings(db, initial)).resolves.toMatchObject({
      status: 'created', item: { lineAccountId: 'account-b', version: 1 },
    });
    await expect(saveBookingAdminSettings(db, initial)).resolves.toEqual({
      status: 'conflict', currentVersion: 1,
    });
    await expect(saveBookingAdminSettings(db, {
      ...initial,
      expectedVersion: 1,
      bookingWindowDays: 90,
      approvalMode: 'manual',
    })).resolves.toMatchObject({
      status: 'updated',
      item: { version: 2, bookingWindowDays: 90, approvalMode: 'manual' },
    });
    await expect(saveBookingAdminSettings(db, {
      ...initial,
      lineAccountId: 'missing-account',
    })).resolves.toEqual({ status: 'not_found' });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM booking_settings`).get())
      .toEqual({ count: 2 });
  });

  it('キャンセル待ちの仮押さえ分数は既定30・保存できる・省いたら今の値を保つ', async () => {
    await expect(getBookingAdminSettings(db, 'account-a')).resolves.toMatchObject({
      waitlistHoldMinutes: 30,
    });
    sqlite.prepare(`DELETE FROM booking_settings WHERE line_account_id = 'account-b'`).run();
    const base = {
      lineAccountId: 'account-b',
      expectedVersion: 0,
      timeZone: 'Asia/Tokyo',
      bookingWindowDays: 60,
      cutoffMinutesBefore: 1440,
      cancelDeadlineMinutesBefore: 1440,
      maxActiveBookingsPerFriend: 1,
      approvalMode: 'automatic' as const,
      holdMinutes: 15,
      slotGranularityMinutes: 15 as const,
    };
    await expect(saveBookingAdminSettings(db, { ...base, waitlistHoldMinutes: 45 }))
      .resolves.toMatchObject({ status: 'created', item: { waitlistHoldMinutes: 45 } });
    await expect(saveBookingAdminSettings(db, { ...base, expectedVersion: 1 }))
      .resolves.toMatchObject({ status: 'updated', item: { waitlistHoldMinutes: 45 } });
  });

  it('行が無い実在店舗へ営業時間を初回作成し、明示設定済みにする', async () => {
    sqlite.prepare(`DELETE FROM booking_settings WHERE line_account_id = 'account-b'`).run();
    const result = await saveBookingAdminSettings(db, {
      lineAccountId: 'account-b',
      expectedVersion: 0,
      timeZone: 'Asia/Tokyo',
      bookingWindowDays: 60,
      cutoffMinutesBefore: 1440,
      cancelDeadlineMinutesBefore: 1440,
      maxActiveBookingsPerFriend: 1,
      approvalMode: 'automatic',
      holdMinutes: 15,
      slotGranularityMinutes: 15,
      businessHours: [
        { weekday: 0, intervals: [] },
        { weekday: 1, intervals: [{ start: '10:00', end: '18:00', capacity: 2 }] },
        { weekday: 2, intervals: [] },
        { weekday: 3, intervals: [] },
        { weekday: 4, intervals: [] },
        { weekday: 5, intervals: [] },
        { weekday: 6, intervals: [] },
      ],
    });
    expect(result).toMatchObject({
      status: 'created',
      item: {
        lineAccountId: 'account-b', version: 1, businessHoursConfigured: true,
        businessHours: expect.arrayContaining([{
          weekday: 1, intervals: [{ start: '10:00', end: '18:00', capacity: 2 }],
        }]),
      },
    });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM booking_business_hours bh
      JOIN booking_settings bs ON bs.id = bh.booking_settings_id
      WHERE bs.line_account_id = 'account-b'`).get()).toEqual({ count: 1 });
  });

  it('週全体を版付きで置換し、古い版では営業時間を一切変えない', async () => {
    sqlite.prepare(`INSERT INTO booking_business_hours
      (id, booking_settings_id, weekday, start_time, end_time, capacity)
      VALUES ('hours-b', 'booking-settings-account-b', 2, '11:00', '17:00', 4)`).run();
    const base = {
      lineAccountId: 'account-a',
      expectedVersion: 1,
      timeZone: 'Asia/Tokyo',
      bookingWindowDays: 60,
      cutoffMinutesBefore: 1440,
      cancelDeadlineMinutesBefore: 1440,
      maxActiveBookingsPerFriend: 1,
      approvalMode: 'automatic' as const,
      holdMinutes: 15,
      slotGranularityMinutes: 15 as const,
      businessHours: [
        { weekday: 0, intervals: [] },
        { weekday: 1, intervals: [{ start: '10:00', end: '18:00', capacity: 3 }] },
        { weekday: 2, intervals: [] },
        { weekday: 3, intervals: [] },
        { weekday: 4, intervals: [] },
        { weekday: 5, intervals: [] },
        { weekday: 6, intervals: [] },
      ],
    };
    await expect(saveBookingAdminSettings(db, base)).resolves.toMatchObject({
      status: 'updated',
      item: { version: 2, businessHoursConfigured: true },
    });
    expect(sqlite.prepare(`SELECT weekday, start_time, end_time, capacity
      FROM booking_business_hours WHERE booking_settings_id = 'booking-settings-account-a'`).all())
      .toEqual([{ weekday: 1, start_time: '10:00', end_time: '18:00', capacity: 3 }]);

    await expect(saveBookingAdminSettings(db, {
      ...base,
      businessHours: base.businessHours.map((day) => day.weekday === 1
        ? { weekday: 1, intervals: [{ start: '08:00', end: '20:00', capacity: 9 }] }
        : day),
    })).resolves.toEqual({ status: 'conflict', currentVersion: 2 });
    expect(sqlite.prepare(`SELECT start_time, end_time, capacity
      FROM booking_business_hours WHERE booking_settings_id = 'booking-settings-account-a'`).all())
      .toEqual([{ start_time: '10:00', end_time: '18:00', capacity: 3 }]);
    expect(sqlite.prepare(`SELECT weekday, start_time, end_time, capacity
      FROM booking_business_hours WHERE booking_settings_id = 'booking-settings-account-b'`).all())
      .toEqual([{ weekday: 2, start_time: '11:00', end_time: '17:00', capacity: 4 }]);
    expect(sqlite.prepare(`SELECT version FROM booking_settings
      WHERE line_account_id = 'account-b'`).get()).toEqual({ version: 1 });
  });

  it('営業時間batchの途中で制約違反なら削除とversion増加をrollbackする', async () => {
    await expect(saveBookingAdminSettings(db, {
      lineAccountId: 'account-a',
      expectedVersion: 1,
      timeZone: 'Asia/Tokyo',
      bookingWindowDays: 60,
      cutoffMinutesBefore: 1440,
      cancelDeadlineMinutesBefore: 1440,
      maxActiveBookingsPerFriend: 1,
      approvalMode: 'automatic',
      holdMinutes: 15,
      slotGranularityMinutes: 15,
      businessHours: [{
        weekday: 1,
        intervals: [{ start: '10:00', end: '18:00', capacity: 0 }],
      }],
    })).rejects.toThrow(/CHECK/);
    expect(sqlite.prepare(`SELECT start_time, end_time FROM booking_business_hours
      WHERE booking_settings_id = 'booking-settings-account-a' ORDER BY start_time`).all())
      .toEqual([
        { start_time: '09:00', end_time: '12:00' },
        { start_time: '13:00', end_time: '19:00' },
      ]);
    expect(sqlite.prepare(`SELECT version, business_hours_configured FROM booking_settings
      WHERE line_account_id = 'account-a'`).get())
      .toEqual({ version: 1, business_hours_configured: 0 });
  });

  it('休業・短縮・臨時営業を対象別に保存し、古い版と別店舗を拒否する', async () => {
    const created = await createBookingAvailabilityException(db, {
      lineAccountId: 'account-a',
      scopeKind: 'staff',
      scopeId: 'staff-a',
      dateFrom: '2026-09-20',
      dateTo: '2026-09-21',
      kind: 'custom_hours',
      intervals: [{ start: '10:00', end: '16:00' }],
      reason: '研修期間',
    });
    expect(created).toMatchObject({ version: 1, scopeKind: 'staff', date: null });
    await expect(createBookingAvailabilityException(db, {
      lineAccountId: 'account-a',
      scopeKind: 'staff',
      scopeId: 'staff-b',
      dateFrom: '2026-09-22',
      dateTo: '2026-09-22',
      kind: 'closed',
      intervals: [],
      reason: null,
    })).resolves.toBeNull();

    const updateInput = {
      id: created!.id,
      lineAccountId: 'account-a',
      expectedVersion: 1,
      scopeKind: 'resource' as const,
      scopeId: 'room-a',
      dateFrom: '2026-09-20',
      dateTo: '2026-09-20',
      kind: 'open' as const,
      intervals: [{ start: '09:00', end: '18:00' }],
      reason: '臨時営業',
    };
    await expect(updateBookingAvailabilityException(db, updateInput)).resolves.toMatchObject({
      status: 'updated', item: { version: 2, scopeKind: 'resource', kind: 'open' },
    });
    await expect(updateBookingAvailabilityException(db, updateInput)).resolves.toEqual({
      status: 'conflict', currentVersion: 2,
    });
    const items = await listBookingAvailabilityExceptions(db, 'account-a');
    expect(items).toHaveLength(1);
    await expect(listBookingAvailabilityExceptions(db, 'account-b')).resolves.toEqual([]);
  });

  it('価格種別と店舗既定の上書きを版付きで更新する', async () => {
    await expect(updateBookingMenuSettings(db, {
      id: 'menu-a',
      lineAccountId: 'account-a',
      expectedVersion: 1,
      priceMode: 'inquiry',
      bookingWindowDays: 45,
      cutoffHoursBefore: null,
      cancelDeadlineHoursBefore: 24,
    })).resolves.toEqual({ status: 'updated', version: 2 });
    expect(sqlite.prepare(`SELECT price_mode, base_price, booking_window_days,
      cutoff_hours_before, cancel_deadline_hours_before, version
      FROM menus WHERE id = 'menu-a'`).get()).toEqual({
      price_mode: 'inquiry',
      base_price: 0,
      booking_window_days: 45,
      cutoff_hours_before: null,
      cancel_deadline_hours_before: 24,
      version: 2,
    });
    await expect(updateBookingMenuSettings(db, {
      id: 'menu-a', lineAccountId: 'account-a', expectedVersion: 1, priceMode: 'free',
    })).resolves.toEqual({ status: 'conflict', currentVersion: 2 });
    await expect(updateBookingMenuSettings(db, {
      id: 'menu-b', lineAccountId: 'account-a', expectedVersion: 1, priceMode: 'free',
    })).resolves.toEqual({ status: 'not_found' });
  });
});
