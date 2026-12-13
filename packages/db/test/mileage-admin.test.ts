import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  getActionScoreBandOverview,
  getMileageEarningRulesV6,
  getMileageFriendsV6,
  getMileageHistoryPeriodSummary,
  getMileageRewardReachMetrics,
  markMileageAdjustmentNotification,
  MileageV6Error,
  reserveMileageAdjustmentNotification,
  saveMileageEarningRuleDraft,
} from '../src/mileage/admin-operations.js';
import { getMileageAdminHistory, getMileageSummaryForFriend, postMileageAdjustment } from '../src/mileage/index.js';
import { getMileageHistoryForFriend, getMileageSelfInsights } from '../src/mileage/wallet.js';
import { asD1 } from './d1-test-helper.js';

const ROOT = join(import.meta.dirname, '..');

describe('mileage admin read models', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(ROOT, 'bootstrap.sql'), 'utf8'));
    sqlite.exec(`
      INSERT INTO mileage_programs (id, code, name, status, created_at, updated_at)
      VALUES ('default', 'default', 'Harnessマイル', 'active', datetime('now'), datetime('now'));
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
      VALUES ('account-1', 'channel-1', '公式A', 'token-a', 'secret-a'),
             ('account-2', 'channel-2', '公式B', 'token-b', 'secret-b');
      INSERT INTO friends (id, line_user_id, display_name, line_account_id, score)
      VALUES ('friend-1', 'U11111111111111111111111111111111', '利用者A', 'account-1', 80),
             ('friend-2', 'U22222222222222222222222222222222', '利用者B', 'account-2', 20);
      INSERT INTO mileage_rules
        (id, program_id, name, event_type, source, amount, initial_status, is_active, created_at, updated_at)
      VALUES ('builtin-message-received', 'default', 'メッセージ送信', 'message_received', 'line', 1,
              'available', 1, datetime('now'), datetime('now')),
             ('builtin-link-clicked', 'default', 'リンククリック', 'link_clicked', 'tracked_link', 2,
              'available', 1, datetime('now'), datetime('now'));
    `);
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  it('orders mixed JST/UTC rows by instant and computes running balances and JST month totals', async () => {
    // UTC's previous calendar day is still the first day of this month in Japan.
    const month = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(0, 7);
    const rows = [
      ['a', 100, `${month}-01T00:00:00.000+09:00`],
      ['b', -20, new Date(`${month}-01T00:05:00.000+09:00`).toISOString()],
      ['c', 10, new Date(`${month}-01T00:10:00.000+09:00`).toISOString()],
    ] as const;
    for (const [id, amount, at] of rows) {
      sqlite.prepare(`INSERT INTO mileage_ledger
        (id, program_id, beneficiary_friend_id, entry_type, amount, status, source, reason, idempotency_key, occurred_at, created_at)
        VALUES (?, 'default', 'friend-1', ?, ?, 'available', 'test', '時刻の検査', ?, ?, ?)`)
        .run(id, amount < 0 ? 'spend' : 'grant', amount, id, at, at);
    }
    const history = await getMileageAdminHistory(db, { accountId: 'account-1' });
    expect(history.items.map(row => [row.id, row.balanceAfter])).toEqual([['c', 90], ['b', 80], ['a', 100]]);
    expect((await getMileageHistoryForFriend(db, 'friend-1')).map(row => row.id)).toEqual(['c', 'b', 'a']);
    const friends = await getMileageFriendsV6(db, { lineAccountId: 'account-1', visibleAccountIds: ['account-1'], search: '', limit: 20, offset: 0 });
    expect(friends.items[0].monthChange).toBe(90);
    expect(friends.items[0].lastChangedAt).toBe(`${month}-01T00:10:00.000+09:00`);
    expect(Date.parse(String(friends.items[0].lastChangedAt))).toBe(Date.parse(rows[2][2]));
    expect(Date.parse((await getMileageSelfInsights(db, 'friend-1')).lastEarnedAt!)).toBe(Date.parse(rows[2][2]));
  });

  it('excludes grants and events just before the 30-day instant despite JST text sorting later', async () => {
    sqlite.exec(`INSERT INTO mileage_earning_rule_drafts (rule_id, line_account_id, draft_json) VALUES ('builtin-message-received', 'account-1', '{}')`);
    const cutoff = Date.now() - 30 * 86400000;
    const { toJstString } = await import('../src/utils.js');
    for (const [id, at] of [['old', toJstString(new Date(cutoff - 3600000))], ['new', new Date(cutoff + 3600000).toISOString()]]) {
      sqlite.prepare(`INSERT INTO engagement_events (id, program_id, event_type, source, source_event_id, actor_friend_id, idempotency_key, occurred_at, created_at)
        VALUES (?, 'default', 'message_received', 'line', ?, 'friend-1', ?, ?, ?)`)
        .run(id, id, id, at, at);
      sqlite.prepare(`INSERT INTO mileage_ledger
        (id, program_id, beneficiary_friend_id, mileage_rule_id, entry_type, amount, status, source, reason, idempotency_key, occurred_at, created_at)
        VALUES (?, 'default', 'friend-1', 'builtin-message-received', 'grant', 10, 'available', 'line', '時刻の検査', ?, ?, ?)`)
        .run(id, id, at, at);
    }
    const rules = await getMileageEarningRulesV6(db, { lineAccountId: 'account-1', limit: 20, offset: 0 });
    expect(rules.items.find(rule => rule.id === 'builtin-message-received')?.metrics30d).toMatchObject({ eligible: 1, granted: 1, grantedMiles: 10 });
  });

  it('normalizes incoming UTC grant/event instants to JST without changing the instant', async () => {
    const { postMileageEntry, recordEngagementEvent } = await import('../src/mileage/events.js');
    const occurredAt = '2026-12-11T01:05:00.123Z';
    const grant = await postMileageEntry(db, { beneficiaryFriendId: 'friend-1', entryType: 'grant', amount: 10, reason: '付与', source: 'line', idempotencyKey: 'normalized-grant', occurredAt });
    const event = await recordEngagementEvent(db, { eventType: 'message_received', source: 'line', sourceEventId: 'normalized-event', actorFriendId: 'friend-1', idempotencyKey: 'normalized-event', occurredAt });
    expect(grant.occurred_at).toBe('2026-12-11T10:05:00.123+09:00');
    expect(event.occurred_at).toBe('2026-12-11T10:05:00.123+09:00');
    const { testMileageEarningRuleDraft } = await import('../src/mileage/approvals.js');
    const simulation = await testMileageEarningRuleDraft(db, {
      lineAccountId: 'account-1', now: occurredAt,
      draft: { name: '試算', eventType: 'message_received', source: 'line', amount: 10, initialStatus: 'available', validFrom: null, validUntil: null, expiresAfterDays: null, cancellationEventTypes: [], targetConditions: null, sortOrder: 0, notification: { enabled: false, messageTemplate: '' } },
    });
    expect(simulation.matchedEvents).toBe(1);
  });

  it('keeps earning-rule drafts account-scoped and rejects stale versions and overlong conditions', async () => {
    const draft = {
      name: 'メッセージ特典', eventType: 'message_received', source: 'line', amount: 5,
      initialStatus: 'available', validFrom: null, validUntil: null, expiresAfterDays: 90,
      cancellationEventTypes: ['message_deleted'],
      targetConditions: { operator: 'AND', rules: [{ type: 'tag_exists', value: '会員' }] },
      sortOrder: 2,
      notification: {
        enabled: true,
        messageTemplate: '{awardedMiles}マイル付きました。残高は{balance}マイルです。',
      },
    } as const;
    const first = await saveMileageEarningRuleDraft(db, {
      ruleId: 'builtin-message-received', lineAccountId: 'account-1', expectedVersion: 0,
      draft, updatedByStaffId: 'staff-1',
    });
    expect(first).toMatchObject({ lineAccountId: 'account-1', version: 1, draft });

    const listed = await getMileageEarningRulesV6(db, { lineAccountId: 'account-1', limit: 20, offset: 0 });
    expect(listed.items[0]).toMatchObject({
      id: 'builtin-message-received', draftVersion: 1,
      metrics30d: { eligible: 0, granted: 0, excluded: 0 },
    });
    expect((await getMileageEarningRulesV6(db, {
      lineAccountId: 'account-2', limit: 20, offset: 0,
    })).items).toEqual([]);

    await expect(saveMileageEarningRuleDraft(db, {
      ruleId: 'builtin-message-received', lineAccountId: 'account-1', expectedVersion: 0,
      draft, updatedByStaffId: 'staff-2',
    })).rejects.toMatchObject<MileageV6Error>({ code: 'version_conflict', status: 409 });

    const tooMany = Array.from({ length: 16 }, (_, index) => ({ type: 'tag_exists', value: `tag-${index}` }));
    await expect(saveMileageEarningRuleDraft(db, {
      ruleId: 'builtin-link-clicked', lineAccountId: 'account-1', expectedVersion: 0,
      draft: { ...draft, targetConditions: { operator: 'OR', rules: tooMany } },
    })).rejects.toMatchObject<MileageV6Error>({ code: 'target_conditions_too_many' });

    await expect(saveMileageEarningRuleDraft(db, {
      ruleId: 'builtin-link-clicked', lineAccountId: 'account-1', expectedVersion: 0,
      draft: { ...draft, notification: { enabled: true, messageTemplate: '' } },
    })).rejects.toMatchObject<MileageV6Error>({ code: 'notification_message_required' });

    sqlite.prepare(
      `UPDATE mileage_rules SET line_account_id = 'account-2' WHERE id = 'builtin-link-clicked'`,
    ).run();
    await expect(saveMileageEarningRuleDraft(db, {
      ruleId: 'builtin-link-clicked', lineAccountId: 'account-1', expectedVersion: 0, draft,
    })).rejects.toMatchObject<MileageV6Error>({ code: 'rule_not_found', status: 404 });
  });

  it('friend detail and the member list read the same one-mile wallet', async () => {
    await postMileageAdjustment(db, {
      friendId: 'friend-1', lineAccountId: 'account-1', amount: 1, reason: '一致の確認',
      reasonCategory: 'campaign', idempotencyKey: 'one-mile-comparison',
      executedByStaffId: 'staff-1', executedByStaffName: '担当者',
    });
    const detail = await getMileageSummaryForFriend(db, 'friend-1');
    const list = await getMileageFriendsV6(db, { lineAccountId: 'account-1', visibleAccountIds: ['account-1'], search: '', friendId: 'friend-1', limit: 1, offset: 0 });
    expect(detail.available).toBe(1);
    expect(list.items[0]?.available).toBe(detail.available);
    expect(list.summary.available).toBe(detail.available);
  });

  it('a shared person adjusted in another store has the same balance in detail and the selected-store list', async () => {
    sqlite.exec("INSERT INTO users(id, display_name) VALUES ('same-person', '同じ人'); UPDATE friends SET user_id='same-person' WHERE id IN ('friend-1','friend-2')");
    await postMileageAdjustment(db, {
      friendId: 'friend-2', lineAccountId: 'account-2', amount: 1, reason: '別店舗での調整',
      reasonCategory: 'campaign', idempotencyKey: 'shared-wallet-comparison',
      executedByStaffId: 'staff-1', executedByStaffName: '担当者',
    });
    const detail = await getMileageSummaryForFriend(db, 'friend-1');
    const list = await getMileageFriendsV6(db, { lineAccountId: 'account-1', visibleAccountIds: ['account-1'], search: '', friendId: 'friend-1', limit: 1, offset: 0 });
    expect(detail.available).toBe(1);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.available).toBe(detail.available);
    expect(list.summary.available).toBe(detail.available);
  });

  it('returns real balances, expiration, period totals, score reasons, and reward reach', async () => {
    const expiresAt = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
    const adjustment = await postMileageAdjustment(db, {
      friendId: 'friend-1', lineAccountId: 'account-1', amount: 400,
      reason: 'キャンペーン', reasonCategory: 'campaign', idempotencyKey: 'adjustment-v6-1',
      executedByStaffId: 'staff-1', executedByStaffName: '担当者',
      expiresAt,
    });
    sqlite.exec(`
      INSERT INTO friend_scores (id, friend_id, score_change, reason, created_at)
      VALUES ('score-1', 'friend-1', 10, 'メッセージ返信', datetime('now'));
      INSERT INTO mileage_rewards
        (id, line_account_id, name, reward_kind, status, sort_order)
      VALUES ('reward-1', 'account-1', 'ゴールド', 'rank', 'published', 1);
      INSERT INTO mileage_reward_versions (id, reward_id, version_number, required_miles, status)
      VALUES ('reward-version-1', 'reward-1', 1, 300, 'published');
      UPDATE mileage_rewards SET current_published_version_id = 'reward-version-1' WHERE id = 'reward-1';
    `);

    const friends = await getMileageFriendsV6(db, {
      lineAccountId: 'account-1', visibleAccountIds: ['account-1'], search: '', limit: 20, offset: 0,
    });
    expect(friends.summary).toMatchObject({
      totalMembers: 1, available: 400, monthChange: 400,
      rankCounts: [{ rewardId: 'reward-1', rankName: 'ゴールド', requiredMiles: 300, friendCount: 1 }],
    });
    expect(friends.items[0]).toMatchObject({
      friendId: 'friend-1', available: 400, monthChange: 400, rank: 'ゴールド',
      rankThreshold: 300, nextRank: null, milesToNextRank: null,
    });
    expect(friends.items[0].expiringMiles30d).toBe(400);

    const history = await getMileageHistoryPeriodSummary(db, { lineAccountId: 'account-1' });
    expect(history).toMatchObject({ totalAmount: 400, manualCount: 1, pendingCount: 0 });
    expect(history.byType).toContainEqual({ entryType: 'adjustment', count: 1, amount: 400 });
    const adminHistory = await getMileageAdminHistory(db, { accountId: 'account-1' });
    expect(adminHistory.items[0]).toMatchObject({ lineAccountName: '公式A', balanceAfter: 400 });

    const bands = await getActionScoreBandOverview(db, 'account-1');
    expect(bands.bandSummaries).toContainEqual({
      band: 'high', friendCount: 1, change30d: 10,
      topReasons: [{ reason: 'メッセージ返信', count: 1 }],
    });

    const reach = await getMileageRewardReachMetrics(db, 'account-1');
    expect(reach[0]).toMatchObject({
      rewardName: 'ゴールド', rewardKind: 'rank', requiredMiles: 300,
      reachableFriendCount: 1, redeemedFriendCount: 0, exchangeRate: 0,
    });
    expect(adjustment.entry.id).toBeTruthy();
  });

  it('records one adjustment notification and preserves its delivery status', async () => {
    const adjustment = await postMileageAdjustment(db, {
      friendId: 'friend-1', lineAccountId: 'account-1', amount: 10,
      reason: '個別調整', reasonCategory: 'other', idempotencyKey: 'adjustment-v6-notify',
      executedByStaffId: 'staff-1', executedByStaffName: '担当者',
    });
    const input = {
      lineAccountId: 'account-1', friendId: 'friend-1', ledgerEntryId: adjustment.entry.id,
      idempotencyKey: '11111111-2222-4333-8444-555555555555', message: 'マイルが増えました',
    };
    const reserved = await reserveMileageAdjustmentNotification(db, input);
    expect(reserved).toMatchObject({ status: 'pending', attemptCount: 0 });
    const sent = await markMileageAdjustmentNotification(db, {
      id: reserved.id, status: 'sent', lineRequestId: 'line-request-1',
    });
    expect(sent).toMatchObject({ status: 'sent', attemptCount: 1, lineRequestId: 'line-request-1' });
    expect(await reserveMileageAdjustmentNotification(db, input)).toMatchObject({
      id: reserved.id, status: 'sent', attemptCount: 1,
    });
    await expect(postMileageAdjustment(db, {
      friendId: 'friend-1', lineAccountId: 'account-1', amount: 10,
      reason: '個別調整', reasonCategory: 'other', idempotencyKey: 'adjustment-v6-notify',
      executedByStaffId: 'staff-1', executedByStaffName: '担当者', notifyFriend: true,
    })).rejects.toMatchObject({ code: 'idempotency_conflict' });
  });

  it('counts unassignedLegacyCount only for legacy rules belonging to the requested line account', async () => {
    sqlite.exec(`
      INSERT INTO mileage_rules
        (id, program_id, name, event_type, source, amount, initial_status, line_account_id, is_active, created_at, updated_at)
      VALUES
        ('legacy-account-1', 'default', '店A旧ルール', 'message_received', 'line', 10, 'available', 'account-1', 1, datetime('now'), datetime('now')),
        ('legacy-account-2a', 'default', '店B旧ルール1', 'message_received', 'line', 10, 'available', 'account-2', 1, datetime('now'), datetime('now')),
        ('legacy-account-2b', 'default', '店B旧ルール2', 'link_clicked', 'tracked_link', 20, 'available', 'account-2', 1, datetime('now'), datetime('now'));
    `);
    const acc1 = await getMileageEarningRulesV6(db, { lineAccountId: 'account-1', limit: 20, offset: 0 });
    const acc2 = await getMileageEarningRulesV6(db, { lineAccountId: 'account-2', limit: 20, offset: 0 });
    expect(acc1.unassignedLegacyCount).toBe(1);
    expect(acc2.unassignedLegacyCount).toBe(2);
  });
});
