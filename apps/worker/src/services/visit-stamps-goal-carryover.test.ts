import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VisitStampSettings } from '@line-crm/shared';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import {
  currentStampTier,
  grantStamps,
  inspectStampWallet,
  offerStampReward,
  saveStampCard,
  setStampPin,
  stampWallet,
  upgradeLegacyStampPrograms,
  useStampReward,
} from './visit-stamps.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const baseSettings: VisitStampSettings = {
  mode: 'visit',
  amountUnit: 1000,
  maxPerVisit: 100,
  firstVisitBonus: 0,
  receiptBonus: 0,
  expiryBasis: 'none',
  expiryMonths: null,
  timezone: 'Asia/Tokyo',
  slotCount: 20,
  multipliers: [],
  rankMultipliers: [],
  rewards: [
    { id: 'r10', name: '10個の特典', stamps: 10 },
    { id: 'goal', name: '20個の特典', stamps: 20 },
  ],
};

describe('版切替時のゴール回数引き継ぎとランク昇格', () => {
  let f: SqliteD1;

  beforeEach(async () => {
    f = createTestD1({ foreignKeys: true, now: () => new Date() });
    f.raw.exec(`
      INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id,login_channel_id)
        VALUES ('shop','試験店舗','ch','secret','token','${tenant}','login-shop');
      INSERT INTO friends(id,line_user_id,line_account_id) VALUES
        ('f-goal-use','U-goal-use','shop'),
        ('f-goal-overflow','U-goal-overflow','shop'),
        ('f-one-goal','U-one-goal','shop');
      INSERT INTO staff_members(id,name,role,api_key,tenant_id)
        VALUES ('staff','店員','owner','fixture','${tenant}');
    `);
    await setStampPin(f.db, 'shop', 'staff', '1234');
  });

  afterEach(() => {
    f.raw.close();
  });

  it('残高方式で達成済みのゴール回数を引き継ぎ、切替後の残回数達成で上位種類へ昇格する', async () => {
    const gold = await saveStampCard(f.db, tenant, {
      name: 'ゴールド',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: { ...baseSettings, tier: 'gold', completion: 'repeat' },
    });
    const silver = await saveStampCard(f.db, tenant, {
      name: 'シルバー',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: {
        ...baseSettings,
        tier: 'silver',
        completion: 'next_card',
        nextCardId: gold.id,
        upgradeAfterGoals: 2,
      },
    });
    const normal = await saveStampCard(f.db, tenant, {
      name: 'ノーマル',
      active: true,
      accountIds: ['shop'],
      expectedVersion: 0,
      settings: {
        ...baseSettings,
        tier: 'normal',
        completion: 'next_card',
        nextCardId: silver.id,
        upgradeAfterGoals: 3,
      },
    });

    for (const friendId of ['f-goal-use', 'f-goal-overflow'] as const) {
      await grantStamps(f.db, {
        cardId: normal.id,
        friendId,
        accountId: 'shop',
        count: 55,
        reason: '来店',
        actorId: 'staff',
        requestId: `${friendId}-init`,
        kind: 'manual',
      });
      for (const n of [1, 2]) {
        const offer = await offerStampReward(f.db, normal.id, friendId, 'shop', 'goal', `${friendId}-goal-${n}`);
        await useStampReward(f.db, offer.id, friendId, 'shop', 'staff', '1234');
      }
      expect((await stampWallet(f.db, normal.id, friendId, 'shop')).balance).toBe(15);
    }

    await grantStamps(f.db, {
      cardId: normal.id,
      friendId: 'f-one-goal',
      accountId: 'shop',
      count: 35,
      reason: '来店',
      actorId: 'staff',
      requestId: 'f-one-goal-init',
      kind: 'manual',
    });
    const oneOffer = await offerStampReward(f.db, normal.id, 'f-one-goal', 'shop', 'goal', 'f-one-goal-1');
    await useStampReward(f.db, oneOffer.id, 'f-one-goal', 'shop', 'staff', '1234');
    expect((await stampWallet(f.db, normal.id, 'f-one-goal', 'shop')).balance).toBe(15);

    const upgraded = await upgradeLegacyStampPrograms({
      DB: f.db,
      VISIT_STAMP_MILESTONE_ENABLED: 'true',
    });
    expect(upgraded).toEqual({ upgradedPrograms: 1, upgradedCards: 3, skippedPrograms: 0 });

    const projected = await inspectStampWallet(f.db, normal.id, 'f-goal-use', 'shop');
    expect(projected.cardId).toBe(normal.id);
    expect(projected.progress).toBe(15);

    const firstRead = await stampWallet(f.db, normal.id, 'f-goal-use', 'shop');
    expect(firstRead.cardId).toBe(normal.id);
    expect(firstRead.progress).toBe(15);

    const memberRow = f.raw
      .prepare('SELECT completed_goals FROM visit_stamp_series_members WHERE series_id=? AND friend_id=?')
      .get(normal.id, 'f-goal-use') as { completed_goals: number };
    expect(memberRow.completed_goals).toBe(2);

    const atTwenty = await grantStamps(f.db, {
      cardId: normal.id,
      friendId: 'f-goal-use',
      accountId: 'shop',
      count: 5,
      reason: '来店',
      actorId: 'staff',
      requestId: 'f-goal-use-to-20',
      kind: 'manual',
    });
    const thirdGoalOffer = await offerStampReward(
      f.db,
      normal.id,
      'f-goal-use',
      'shop',
      'goal',
      'f-goal-use-3',
      atTwenty.issuedCardId!,
    );
    const afterThirdGoalUse = await useStampReward(f.db, thirdGoalOffer.id, 'f-goal-use', 'shop', 'staff', '1234');
    if (!('wallet' in afterThirdGoalUse)) throw new Error('wallet expected');
    expect(afterThirdGoalUse.wallet.cardId).toBe(silver.id);
    expect(afterThirdGoalUse.wallet.progress).toBe(0);
    expect((await currentStampTier(f.db, normal.id, 'f-goal-use')).tier).toBe('silver');

    const overflowed = await grantStamps(f.db, {
      cardId: normal.id,
      friendId: 'f-goal-overflow',
      accountId: 'shop',
      count: 7,
      reason: '来店',
      actorId: 'staff',
      requestId: 'f-goal-overflow-7',
      kind: 'manual',
    });
    expect(overflowed.cardId).toBe(silver.id);
    expect(overflowed.progress).toBe(2);
    expect(overflowed.previousCards?.[0]?.cardId).toBe(normal.id);
    expect(overflowed.previousCards?.[0]?.progress).toBe(20);
    expect((await currentStampTier(f.db, normal.id, 'f-goal-overflow')).tier).toBe('silver');

    const secondGoalOnNormal = await grantStamps(f.db, {
      cardId: normal.id,
      friendId: 'f-one-goal',
      accountId: 'shop',
      count: 6,
      reason: '来店',
      actorId: 'staff',
      requestId: 'f-one-goal-second',
      kind: 'manual',
    });
    expect(secondGoalOnNormal.cardId).toBe(normal.id);
    expect(secondGoalOnNormal.progress).toBe(1);

    const thirdGoalToSilver = await grantStamps(f.db, {
      cardId: normal.id,
      friendId: 'f-one-goal',
      accountId: 'shop',
      count: 20,
      reason: '来店',
      actorId: 'staff',
      requestId: 'f-one-goal-third',
      kind: 'manual',
    });
    expect(thirdGoalToSilver.cardId).toBe(silver.id);
    expect(thirdGoalToSilver.progress).toBe(1);
  });
});
