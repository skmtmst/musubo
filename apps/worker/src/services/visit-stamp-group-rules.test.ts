import { expect, it } from 'vitest';
import type { VisitStampGroupPolicy, VisitStampSettings } from '@line-crm/shared';
import { groupSettingsAt, stampGoal } from './visit-stamp-group-settings.js';
import { rulesWithinPolicy, storeRulesFrom, validateGroupPolicy, validateStoreRules } from './visit-stamp-group-rules.js';

const card: VisitStampSettings = {
  mode: 'visit', amountUnit: 1000, maxPerVisit: 3, firstVisitBonus: 1, expiryMonths: 6, expiryBasis: 'last_visit', timezone: 'Asia/Tokyo', slotCount: 10,
  multipliers: [], rankMultipliers: [], rewards: [{ id: 'all', name: 'ドリンク', stamps: 5 }, { id: 'main', name: 'デザート', stamps: 10, accountIds: ['main'] }],
};
const policy: VisitStampGroupPolicy = { minAmountUnit: 500, maxAmountUnit: 2000, allowVisitMode: true, allowStoreRewards: true, maxStampsPerVisit: 10 };
const cafe = { ...storeRulesFrom(card), mode: 'amount' as const, amountUnit: 500, rewards: [{ id: 'cake', name: 'ケーキ', stamps: 12 }] };

it('店のたまり方と店だけの特典を重ね、見た目・期限は共通カードのまま、ほかの店の特典は使えない', () => {
  expect(groupSettingsAt(card, cafe, 'cafe')).toMatchObject({
    mode: 'amount', amountUnit: 500, expiryMonths: 6, slotCount: 10,
    rewards: [{ id: 'all' }, { id: 'cake', accountIds: ['cafe'] }],
  });
  expect(groupSettingsAt(card, storeRulesFrom(card), 'main').rewards.map(reward => reward.id)).toEqual(['all', 'main']);
});
it('店だけの特典が多くてもゴールの個数は共通カードで決まる', () => {
  expect(stampGoal(card)).toBe(10);
});
it.each([
  ['金額が下より小さい', { ...cafe, amountUnit: 499 }, policy],
  ['金額が上より大きい', { ...cafe, amountUnit: 2001 }, policy],
  ['来店1回で1個を許していない', storeRulesFrom(card), { ...policy, allowVisitMode: false }],
  ['店だけの特典を許していない', cafe, { ...policy, allowStoreRewards: false }],
  ['1回の上限を越える', { ...cafe, maxStackedStamps: 11 }, policy],
  ['受け取りボーナスが上限を越える', { ...cafe, receiptBonus: 11 }, policy],
])('%s店の決まりは保存しない', (_name, rules, limit) => {
  expect(rulesWithinPolicy(rules, limit)).toBe(false);
  expect(() => validateStoreRules(card, rules, limit)).toThrow('範囲');
});
it('範囲の境目は保存でき、共通カードと同じ番号の特典は受け付けない', () => {
  for (const amountUnit of [500, 2000]) expect(() => validateStoreRules(card, { ...cafe, amountUnit }, policy)).not.toThrow();
  expect(() => validateStoreRules(card, { ...cafe, rewards: [{ id: 'all', name: '別物', stamps: 1 }] }, policy)).toThrow('特典');
});
it('下と上が逆の範囲は保存しない', () => {
  expect(() => validateGroupPolicy({ ...policy, minAmountUnit: 3000 })).toThrow('範囲');
});
