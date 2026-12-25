import type { VisitStampSettings, VisitStampStoreRules } from '@line-crm/shared';

/** その店で実際に使う設定。見た目・期限・ランクは共通カード、たまり方・ボーナスは店。特典は、その店で使える物だけ。 */
export function groupSettingsAt(card: VisitStampSettings, rules: VisitStampStoreRules, accountId: string): VisitStampSettings {
  const { rewards, ...earning } = rules;
  return { ...card, ...earning, rewards: [...card.rewards.filter(reward => !reward.accountIds || reward.accountIds.includes(accountId)), ...rewards.map(reward => ({ ...reward, accountIds: [accountId] }))] };
}

/** 共通カードのゴールの個数。店だけの特典はゴールに数えない。 */
export const stampGoal = (card: VisitStampSettings) => Math.max(...card.rewards.map(reward => reward.stamps));
