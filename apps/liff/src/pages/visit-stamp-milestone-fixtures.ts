/*
 * 案Aの画面の試験と手元の撮影で使う架空のカード。実在の人・店は含まない。
 * 5つの状態：マスごとの選択肢・前のカード・満杯・旧ルールの案内・処理中（処理中はカードを描かない）。
 */
import type { VisitStampCard, VisitStampIssuedCard, VisitStampRewardGroup, VisitStampWallet } from '@line-crm/shared';

const reward = (id: string, name: string, stamps: number) => ({ id, name, stamps });

export const sampleMilestoneCard: VisitStampCard = {
  id: 'card-sample', version: 3, editionId: 'edition-3', seriesId: 'card-sample', rewardRule: 'milestone',
  name: '来店スタンプ', accountIds: ['account-sample'], expectedVersion: 3, active: true,
  settings: {
    slotCount: 20, mode: 'visit', amountUnit: 1000, maxPerVisit: 1, firstVisitBonus: 0, expiryMonths: 12, timezone: 'Asia/Tokyo',
    multipliers: [], rankMultipliers: [],
    rewards: [reward('r5', 'ドリンク1杯', 5), reward('r10a', 'デザート', 10), reward('r10b', 'ソフトドリンク2杯', 10), reward('r20', 'お食事券 1,000円', 20)],
  } as VisitStampCard['settings'],
};

const groups = (progress: number, used: readonly number[] = [], selected?: { stamps: number; rewardId: string }): VisitStampRewardGroup[] => {
  const byStamps = new Map<number, VisitStampRewardGroup['rewards']>();
  for (const r of sampleMilestoneCard.settings.rewards) byStamps.set(r.stamps, [...(byStamps.get(r.stamps) ?? []), r]);
  return [...byStamps].map(([stamps, rewards]) => {
    const isSelected = selected?.stamps === stamps;
    const status: VisitStampRewardGroup['status'] = used.includes(stamps) ? 'used' : stamps > progress ? 'unreached' : isSelected ? 'selected' : 'available';
    return { stamps, rewards, status, selectedRewardId: isSelected ? selected!.rewardId : null, redemptionId: isSelected ? 'redemption-sample' : null };
  });
};

const wallet = (progress: number, extra: Partial<VisitStampWallet> = {}): VisitStampWallet => ({
  cardId: 'card-sample', friendId: 'friend-sample', balance: progress, earnedTotal: progress, expiresAt: '2027-12-20T15:00:00.000Z',
  rewardRule: 'milestone', editionId: 'edition-3', issuedCardId: 'issued-2', progress, slotCount: 20, ordinal: 2, issuedStatus: 'open',
  rewardGroups: groups(progress, [5]), previousCards: [], hasMorePreviousCards: false, ...extra,
});

export const previousSampleCard: VisitStampIssuedCard = {
  cardId: 'card-sample', editionId: 'edition-2', issuedCardId: 'issued-1', ordinal: 1, progress: 20, slotCount: 20, balance: 20,
  expiresAt: '2027-03-31T15:00:00.000Z', issuedAt: '2026-04-01T01:00:00.000Z', status: 'closed', revision: 4,
  rewardGroups: groups(20, [5, 20]),
};

/** マスごとの選択肢：12個で、10個のマスに選択肢が2つ。5個は使用済み。 */
export const choiceWallet = wallet(12);
/** 前のカード：今のカードは3個、1枚目に使える特典が残っている。 */
export const previousWallet = wallet(3, { rewardGroups: groups(3), previousCards: [previousSampleCard], hasMorePreviousCards: true });
/** 満杯：20個たまった。最後の特典はまだ使っていない。 */
export const fullWallet = wallet(20, { issuedStatus: 'full', rewardGroups: groups(20, [5, 10]) });
/** 旧ルールのカード：種類は案Aに変わったが、持っているカードは残高の決まり。 */
export const legacyWallet: VisitStampWallet = {
  cardId: 'card-sample', friendId: 'friend-sample', balance: 7, earnedTotal: 12, expiresAt: '2027-06-30T15:00:00.000Z', rewardRule: 'balance',
};

/** QR を読んだ後：1個たまって7個（届いた特典なし）。 */
export const qrAddedWallet = wallet(7);
/** QR を読んだ後：2個たまって10個、10個のマスに届いた。5個のマスは前から使える（今回届いたものではない）。 */
export const qrReachedWallet = wallet(10, { rewardGroups: groups(10) });
/** QR を読んだ後：前のカードが埋まり、3枚目のカードに1個。 */
export const qrNewCardWallet = wallet(1, { ordinal: 3, issuedCardId: 'issued-3', rewardGroups: groups(1) });
