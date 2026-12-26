/*
 * マイルの山の書き込みを、本物の workerd の D1 で確かめる。
 *
 * 書けなかった理由は、書く batch の先頭で読んだ条件（guardProbe）で見分ける。batch の中の読み取りが結果を返し、
 * 後の書き込みと同じ状態を見ることは、本物の D1 で当てないと分からない。
 * 手の減算の json_each を使った山の書き換えと、期限が読めない山を画面の残高から引く式も、同じ D1 で通す。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Miniflare } from 'miniflare';
import {
  confirmPendingMileageEntry,
  getMileageSummaryForFriend,
  MileageAdjustmentError,
  postMileageAdjustment,
  postMileageEntry,
} from '@line-crm/db';
import { guardHeld, guardProbe } from '@line-crm/db/src/mileage/reversal-lots.js';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { localRestaurantD1 } from '../../test-utils/restaurant-speed-d1.js';

let runtime: Miniflare;
let db: D1Database;

beforeAll(async () => {
  const fixture = createTestD1();
  fixture.raw.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret) VALUES ('account-1', 'channel-1', '見本の店', 'token', 'secret');
    INSERT INTO users (id, display_name) VALUES ('user-1', '見本の本人');
    INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id) VALUES ('friend-1', 'U1', '見本の友だち', 'user-1', 'account-1');
    INSERT INTO mileage_programs (id, code, name, status, created_at, updated_at) VALUES ('default', 'default', 'マイル', 'active', '2026-01-01', '2026-01-01');
    CREATE TABLE probe_rows (id TEXT PRIMARY KEY);`);
  ({ runtime, db } = await localRestaurantD1(fixture));
}, 120_000);

afterAll(async () => { await runtime?.dispose(); });

const grant = (amount: number, key: string, expiresAt?: string) => postMileageEntry(db, {
  beneficiaryUserId: 'user-1', beneficiaryFriendId: 'friend-1', entryType: 'grant', status: 'available', amount,
  reason: '付与', source: 'test', sourceEventId: key, idempotencyKey: `test:${key}`,
  ...(expiresAt ? { metadata: { expiresAt } } : {}),
});
const adjust = (amount: number, key: string) => postMileageAdjustment(db, {
  friendId: 'friend-1', amount, reason: '手の調整', reasonCategory: 'grant_correction', idempotencyKey: key,
  executedByStaffId: 'staff-1', executedByStaffName: '担当者', lineAccountId: 'account-1',
});
const total = async (sql: string) => Number((await db.prepare(sql).first<{ n: number | null }>())?.n ?? 0);

describe('本物の D1 での山の書き込み', () => {
  it('batch の先頭で読んだ条件は、同じ batch の書き込みが見たのと同じ状態を返す', async () => {
    const held = { sql: `NOT EXISTS (SELECT 1 FROM probe_rows WHERE id = ?)`, binds: ['p-1'] };
    const first = await db.batch([
      guardProbe(db, held),
      db.prepare(`INSERT INTO probe_rows (id) SELECT ? WHERE ${held.sql}`).bind('p-1', ...held.binds),
    ]);
    expect(guardHeld(first[0])).toBe(true);
    expect(Number(first[1]?.meta?.changes ?? 0)).toBe(1);
    const second = await db.batch([
      guardProbe(db, held),
      db.prepare(`INSERT INTO probe_rows (id) SELECT ? WHERE ${held.sql}`).bind('p-1', ...held.binds),
    ]);
    expect(guardHeld(second[0])).toBe(false);
    expect(Number(second[1]?.meta?.changes ?? 0)).toBe(0);
  });

  it('期限が読めない山は画面の残高に入らず、手の減算は使える分までで、台帳と山が同じだけ減る', async () => {
    await grant(50, 'unreadable', 'not-a-date');
    await grant(50, 'usable');
    expect((await getMileageSummaryForFriend(db, 'friend-1')).available).toBe(50);
    await expect(adjust(-80, 'too-much')).rejects.toSatisfy((error: unknown) =>
      error instanceof MileageAdjustmentError && error.code === 'insufficient_balance');
    expect(await total(`SELECT SUM(amount) AS n FROM mileage_ledger WHERE status = 'available'`)).toBe(100);
    await adjust(-30, 'within');
    expect(await total(`SELECT SUM(amount) AS n FROM mileage_ledger WHERE status = 'available'`)).toBe(70);
    expect(await total(`SELECT SUM(remaining_amount) AS n FROM mileage_grant_lots WHERE status IN ('available', 'exhausted')`)).toBe(70);
    expect((await getMileageSummaryForFriend(db, 'friend-1')).available).toBe(20);
  });

  it('確定待ちの確定は、持ち主を確かめる条件と先頭の読み取りを付けた batch で確定する', async () => {
    const pending = await postMileageEntry(db, {
      beneficiaryFriendId: 'friend-1', entryType: 'grant', status: 'pending', amount: 40,
      reason: '確定待ち', source: 'test', sourceEventId: 'pending-1', idempotencyKey: 'test:pending-1',
    });
    const result = await confirmPendingMileageEntry(db, {
      entryId: pending.id, lineAccountId: 'account-1', staffId: 'staff-1', staffName: '担当者', reason: '確定',
    });
    expect(result.entry.status).toBe('available');
    expect((await getMileageSummaryForFriend(db, 'friend-1')).available).toBe(60);
  });
});
