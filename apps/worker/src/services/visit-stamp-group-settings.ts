import type { VisitStampSettings, VisitStampStoreRules } from '@line-crm/shared';

/** 店が決めてよい項目だけを取り出す。見た目・マスの数・期限・次のカードなど、統括が決める項目は混ざっていても捨てる。省ける項目は、統括の値が入り込まないように店の初めの値で埋める。 */
export function onlyStoreRules(rules: VisitStampStoreRules): VisitStampStoreRules {
  return {
    mode: rules.mode, amountUnit: rules.amountUnit, maxPerVisit: rules.maxPerVisit, maxStackedStamps: rules.maxStackedStamps ?? rules.maxPerVisit, stackingOrder: rules.stackingOrder ?? 'bonus_then_multipliers',
    stampInterval: { mode: rules.stampInterval?.mode ?? 'none', ...(rules.stampInterval?.mode === 'hours' ? { hours: rules.stampInterval.hours } : {}) },
    firstVisitBonus: rules.firstVisitBonus, receiptBonus: rules.receiptBonus ?? 0, multipliers: rules.multipliers, rankMultipliers: rules.rankMultipliers,
    rewards: rules.rewards.map(({ id, name, stamps }) => ({ id, name, stamps })),
  };
}

/** その店で実際に使う設定。見た目・期限・ランクは共通カード、たまり方・ボーナスは店。特典は、その店で使える物だけ。 */
export function groupSettingsAt(card: VisitStampSettings, rules: VisitStampStoreRules, accountId: string): VisitStampSettings {
  const { rewards, ...earning } = rules;
  return { ...card, ...earning, rewards: [...card.rewards.filter(reward => !reward.accountIds || reward.accountIds.includes(accountId)), ...rewards.map(reward => ({ ...reward, accountIds: [accountId] }))] };
}

/** 共通カードのゴールの個数。店だけの特典はゴールに数えない。 */
export const stampGoal = (card: VisitStampSettings) => Math.max(...card.rewards.map(reward => reward.stamps));
