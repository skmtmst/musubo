import type { VisitStampGroupPolicy, VisitStampSettings, VisitStampStoreRules } from '@line-crm/shared';
import { StampError, validateStampSettings } from './visit-stamp-rules.js';

const count = (value: unknown, max: number) => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max;

export function validateGroupPolicy(policy: VisitStampGroupPolicy): void {
  if (!policy || !count(policy.minAmountUnit, 100_000_000) || !count(policy.maxAmountUnit, 100_000_000) || policy.minAmountUnit > policy.maxAmountUnit
    || !count(policy.maxStampsPerVisit, 10_000) || typeof policy.allowVisitMode !== 'boolean' || typeof policy.allowStoreRewards !== 'boolean')
    throw new StampError('店が決めてよい範囲を確認してください', 400, ['policy']);
}

/** 店のカードの設定から、店が独自に決める分だけを取り出す。店だけの特典は引き継がない。 */
export function storeRulesFrom(settings: VisitStampSettings): VisitStampStoreRules {
  return {
    mode: settings.mode, amountUnit: settings.amountUnit, maxPerVisit: settings.maxPerVisit, maxStackedStamps: settings.maxStackedStamps ?? settings.maxPerVisit,
    stackingOrder: settings.stackingOrder ?? 'bonus_then_multipliers', stampInterval: settings.stampInterval ?? { mode: 'none' },
    firstVisitBonus: settings.firstVisitBonus, receiptBonus: settings.receiptBonus ?? 0,
    multipliers: settings.multipliers, rankMultipliers: settings.rankMultipliers, rewards: [],
  };
}

/** カードの無い店が加わる時の、初めの決まり。統括の範囲に入る形にする。 */
export function firstStoreRules(settings: VisitStampSettings, policy: VisitStampGroupPolicy): VisitStampStoreRules {
  const rules = storeRulesFrom(settings), cap = Math.min(rules.maxPerVisit, policy.maxStampsPerVisit);
  return { ...rules, mode: policy.allowVisitMode ? rules.mode : 'amount', amountUnit: Math.min(Math.max(rules.amountUnit, policy.minAmountUnit), policy.maxAmountUnit),
    maxPerVisit: cap, maxStackedStamps: Math.min(rules.maxStackedStamps ?? cap, policy.maxStampsPerVisit), receiptBonus: Math.min(rules.receiptBonus ?? 0, policy.maxStampsPerVisit) };
}

/** 店の決まりが統括の範囲に入っているか。 */
export function rulesWithinPolicy(rules: VisitStampStoreRules, policy: VisitStampGroupPolicy): boolean {
  if (rules.mode === 'visit' && !policy.allowVisitMode) return false;
  if (rules.mode === 'amount' && (rules.amountUnit < policy.minAmountUnit || rules.amountUnit > policy.maxAmountUnit)) return false;
  if ((rules.maxStackedStamps ?? rules.maxPerVisit) > policy.maxStampsPerVisit || (rules.receiptBonus ?? 0) > policy.maxStampsPerVisit) return false;
  return policy.allowStoreRewards || rules.rewards.length === 0;
}

/** 店の決まりを保存してよいか確かめる。個数や倍率の形は、店のカードと同じ決まりで見る。 */
export function validateStoreRules(card: VisitStampSettings, rules: VisitStampStoreRules, policy: VisitStampGroupPolicy): void {
  // 抜けた項目を統括の値で補って見ると、範囲の確かめをすり抜ける。必ず要る項目は、そろっている時だけ受ける。
  if (!rules || !Array.isArray(rules.rewards) || (['mode', 'amountUnit', 'maxPerVisit', 'firstVisitBonus', 'multipliers', 'rankMultipliers'] as const).some(key => rules[key] === undefined || rules[key] === null)) throw new StampError('スタンプの設定を確認してください', 400, ['settings']);
  const cardIds = new Set(card.rewards.map(reward => reward.id));
  if (rules.rewards.some(reward => cardIds.has(reward.id))) throw new StampError('特典を確認してください', 400, ['settings']);
  validateStampSettings({ ...card, ...rules, rewards: [...card.rewards, ...rules.rewards] });
  if (!rulesWithinPolicy(rules, policy)) throw new StampError('統括が決めた範囲の中で設定してください', 422, ['settings']);
}
