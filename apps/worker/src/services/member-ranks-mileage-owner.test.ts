/**
 * 会員ランクの点（マイル）は、財布の数え方ではなく本線と同じく友だちごとに得たマイルで数える。
 * 財布の数え方をそろえても、配備した直後の日次の判定でランク・倍率・タグ・案内が動かないことを見る。
 * 予約詳細のマイルは、お客さまの画面と同じ財布の数え方で数える。
 */
import { describe, expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite';
import { evaluateRanks, rankPreview } from './member-ranks';
import { resolveRankMileageMultiplier } from '@line-crm/db/src/mileage/multiplier.js';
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
  it('ランクの点は友だちごとに得たマイルのまま数え、結び替えても点は動かない', async () => {
    const { testDb, grant } = seed();
    grant('g1', 'user-1', 'friend-2', 50);
    grant('g2', 'user-2', 'friend-2', 20);
    const program = { metric: 'miles', windowMonths: 6, status: 'active', version: 1, activatedAt: null, notifications: {},
      tiers: [{ id: 't1', name: '一般', threshold: 0, mileMultiplier: 1 }, { id: 't2', name: '上', threshold: 40, mileMultiplier: 1 }] };
    const preview = await rankPreview(testDb.db, 'account-1', program as unknown as Parameters<typeof rankPreview>[2]);
    const score = Object.fromEntries(preview.decisions.map((decision) => [decision.id, decision.score]));
    expect(score).toEqual({ 'friend-1': 0, 'friend-2': 70 });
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

/** 本線の会員ランクの点の式（友だちごとに得たマイル）。比べるための見本。 */
const MAINLINE_RANK_SCORE_SQL = `SELECT l.beneficiary_friend_id friend_id,SUM(l.amount) score FROM mileage_ledger l JOIN friends f ON f.id=l.beneficiary_friend_id
  WHERE f.line_account_id=? AND l.status='available' AND l.entry_type IN('grant','reversal') AND julianday(l.occurred_at)>=julianday(?) AND julianday(l.occurred_at)<=julianday(?)
  GROUP BY l.beneficiary_friend_id`;

describe('財布の数え方をそろえて配備した直後の日次のランクの判定', () => {
  it('同じ本人に友だち2人・結び替え済み・期限切れありでも、ランク・倍率・タグ・案内の予約が1件も動かず、点は本線と同じ', async () => {
    const { testDb, grant } = seed();
    const now = new Date();
    const expired = '2026-01-01T00:00:00.000+09:00';
    testDb.raw.exec(`
      INSERT INTO friends (id, line_user_id, display_name, user_id, line_account_id, created_at, updated_at) VALUES
        ('friend-3', 'U3', '同じ本人の2人目', 'user-1', 'account-1', '2026-01-01', '2026-01-01'),
        ('friend-4', 'U4', 'まだ何も得ていない友だち', 'user-2', 'account-1', '2026-01-01', '2026-01-01');
      INSERT INTO tags (id, name, line_account_id) VALUES ('tag-bronze', 'ブロンズ', 'account-1'), ('tag-silver', 'シルバー', 'account-1'), ('tag-gold', 'ゴールド', 'account-1');
      INSERT INTO member_rank_programs (account_id, metric, window_months, status, version, updated_at, notify_upgrade, notify_downgrade)
        VALUES ('account-1', 'miles', 6, 'active', 1, '2026-01-01T00:00:00.000Z', 1, 1);
      INSERT INTO member_rank_tiers (id, account_id, sort, name, threshold, mile_multiplier, tag_id, coupon_code) VALUES
        ('bronze', 'account-1', 0, 'ブロンズ', 0, 1, 'tag-bronze', NULL),
        ('silver', 'account-1', 1, 'シルバー', 50, 1.5, 'tag-silver', NULL),
        ('gold', 'account-1', 2, 'ゴールド', 100, 2, 'tag-gold', 'GOLD500');
    `);
    // 同じ本人（user-1）の友だち2人がそれぞれ得た分と、期限切れの分。
    grant('a1', 'user-1', 'friend-1', 60);
    grant('a2', 'user-1', 'friend-1', 40, expired);
    grant('b1', 'user-1', 'friend-3', 60);
    // friend-2 は user-1 と結ばれていた間に 120 を得て、今は user-2 に結び替え済み。
    grant('m1', 'user-1', 'friend-2', 120);
    grant('m2', 'user-2', 'friend-2', 10);

    const since = new Date(now); since.setUTCMonth(since.getUTCMonth() - 6);
    const mainline = (await testDb.db.prepare(MAINLINE_RANK_SCORE_SQL).bind('account-1', since.toISOString(), now.toISOString())
      .all<{ friend_id: string; score: number }>()).results;
    const mainlineScore = Object.fromEntries(mainline.map((row) => [row.friend_id, row.score]));
    expect(mainlineScore).toEqual({ 'friend-1': 100, 'friend-2': 130, 'friend-3': 60 });

    // 配備の前に本線が決めていたランクとタグ。
    const mainlineTier: Record<string, string> = { 'friend-1': 'gold', 'friend-2': 'gold', 'friend-3': 'silver', 'friend-4': 'bronze' };
    const before = '2026-01-02T00:00:00.000Z';
    for (const [friendId, tierId] of Object.entries(mainlineTier)) {
      testDb.raw.prepare('INSERT INTO member_ranks (account_id, friend_id, tier_id, since) VALUES (?, ?, ?, ?)').run('account-1', friendId, tierId, before);
      testDb.raw.prepare('INSERT INTO friend_tags (friend_id, tag_id) VALUES (?, ?)').run(friendId, `tag-${tierId}`);
    }
    const snapshot = () => ({
      ranks: testDb.raw.prepare('SELECT friend_id, tier_id, since, downgrade_due_at FROM member_ranks ORDER BY friend_id').all(),
      tags: testDb.raw.prepare('SELECT friend_id, tag_id FROM friend_tags ORDER BY friend_id, tag_id').all(),
      notices: testDb.raw.prepare('SELECT friend_id, kind, status FROM member_rank_notices ORDER BY friend_id').all(),
      history: testDb.raw.prepare('SELECT friend_id, to_tier_id FROM member_rank_history ORDER BY friend_id').all(),
    });
    const multipliers = async () => Promise.all(Object.keys(mainlineTier).map(async (friendId) =>
      (await resolveRankMileageMultiplier(testDb.db, friendId, now.toISOString()))?.mile_multiplier ?? null));
    const ranksBefore = snapshot();
    const multipliersBefore = await multipliers();

    const preview = await rankPreview(testDb.db, 'account-1');
    expect(Object.fromEntries(preview.decisions.map((decision) => [decision.id, decision.score])))
      .toEqual({ 'friend-1': 100, 'friend-2': 130, 'friend-3': 60, 'friend-4': 0 });
    expect([preview.wouldUpgrade, preview.wouldDowngrade]).toEqual([0, 0]);

    await evaluateRanks(testDb.db, 'account-1', false, now);
    const ranksAfter = snapshot();
    expect(ranksAfter).toEqual(ranksBefore);
    expect(ranksAfter.notices).toEqual([]);
    expect(ranksAfter.history).toEqual([]);
    expect(await multipliers()).toEqual(multipliersBefore);
    expect(multipliersBefore).toEqual([2, 2, 1.5, 1]);
  });
});

