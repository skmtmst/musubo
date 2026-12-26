/**
 * 会員ランクの点（マイル）と予約詳細のマイルは、お客さまの画面と同じ財布の数え方で数える。
 * 友だちを別の本人へ結び替えた後も、前の本人と結ばれている間に入ったマイルは前の本人の点・残高に入る。
 */
import { describe, expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite';
import { rankPreview } from './member-ranks';
import { getBookingCustomerContext } from '../features/booking/booking-admin-detail';

function seed() {
  const testDb = createTestD1();
  testDb.raw.exec(`
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret) VALUES ('account-1', 'channel-1', '本店', '', '');
    INSERT INTO users (id, display_name) VALUES ('user-1', '本人'), ('user-2', '別の本人');
    INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id, created_at, updated_at) VALUES
      ('friend-1', 'U1', '見本の友だち', 'user-1', 'account-1', '2026-01-01', '2026-01-01'),
      ('friend-2', 'U2', '結び替えた友だち', 'user-2', 'account-1', '2026-01-01', '2026-01-01');
    INSERT INTO mileage_programs (id, code, name, status, created_at, updated_at) VALUES ('default', 'default', 'マイル', 'active', '2026-01-01', '2026-01-01');
  `);
  const row = testDb.raw.prepare(`INSERT INTO mileage_ledger (id, program_id, beneficiary_user_id, beneficiary_friend_id, entry_type, status, amount,
      reason, source, idempotency_key, metadata, occurred_at, created_at)
    VALUES (?, 'default', ?, ?, 'grant', 'available', ?, '付与', 'test', ?, ?, ?, ?)`);
  const now = new Date().toISOString();
  return { testDb, grant: (id: string, userId: string, friendId: string, amount: number, expiresAt?: string) =>
    row.run(id, userId, friendId, amount, `test:${id}`, expiresAt ? JSON.stringify({ expiresAt }) : null, now, now) };
}

describe('結び替えた後のランクの点と予約詳細のマイル', () => {
  it('前の本人と結ばれている間に入ったマイルは、前の本人の友だちの点に入り、結び替えた友だちの点には入らない', async () => {
    const { testDb, grant } = seed();
    grant('g1', 'user-1', 'friend-2', 50);
    grant('g2', 'user-2', 'friend-2', 20);
    const program = { metric: 'mileage', windowMonths: 6, status: 'active', version: 1, activatedAt: null, notifications: {},
      tiers: [{ id: 't1', name: '一般', threshold: 0, mileMultiplier: 1 }, { id: 't2', name: '上', threshold: 40, mileMultiplier: 1 }] };
    const preview = await rankPreview(testDb.db, 'account-1', program as unknown as Parameters<typeof rankPreview>[2]);
    const score = Object.fromEntries(preview.decisions.map((decision) => [decision.id, decision.score]));
    expect(score).toEqual({ 'friend-1': 50, 'friend-2': 20 });
  });

  it('予約詳細のマイルは、ほかの本人の行も期限切れの山も数えない（お客さまの画面と同じ）', async () => {
    const { testDb, grant } = seed();
    grant('g1', 'user-1', 'friend-1', 30);
    grant('g2', 'user-1', 'friend-1', 40, '2026-01-01T00:00:00.000+09:00');
    grant('g3', 'user-2', 'friend-1', 50);
    const context = await getBookingCustomerContext(testDb.db, { lineAccountId: 'account-1', friendId: 'friend-1' });
    expect(context?.mileageBalance).toBe(30);
  });
});
