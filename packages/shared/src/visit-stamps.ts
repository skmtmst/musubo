export const VISIT_STAMP_DEFAULT_COLOR = '#7b4a2e';
export function visitStampDarkInk(color: string): boolean {
  const parts = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return parts[0] * 0.2126 + parts[1] * 0.7152 + parts[2] * 0.0722 > 0.179;
}
export type VisitStampTier = 'normal' | 'silver' | 'gold';
export const VISIT_STAMP_TIERS: readonly VisitStampTier[] = ['normal', 'silver', 'gold'];
export const VISIT_STAMP_TIER_LABELS: Record<VisitStampTier, string> = { normal: 'ノーマル', silver: 'シルバー', gold: 'ゴールド' };
export interface VisitStampReward {
  id: string; name: string; stamps: number;
  /** 共通カードの特典を使える店。無しは全部の店。店だけの特典は、その店だけが入る。 */
  accountIds?: string[];
}
export interface VisitStampMultiplier {
  name?: string; active?: boolean; multiplier: number; from?: string; to?: string; weekdays?: number[];
  startMinute?: number; endMinute?: number;
}
/** 計算順: 基本個数→初回ボーナス→期間/曜日/時間の倍率を配列順→最高ランク倍率→切捨て→上限。 */
export interface VisitStampSettings {
  backgroundColor?: string; backgroundImageUrl?: string | null;
  expiryBasis?: 'last_visit' | 'first_visit' | 'none';
  expiryReminder?: 'day_before' | 'three_days_before' | 'week_before' | 'two_weeks_before' | 'month_before' | 'none';
  completion?: 'repeat' | 'next_card'; nextCardId?: string | null;
  /** カードの種類（ノーマル・シルバー・ゴールド）。種類を使わないカードは無し。 */
  tier?: VisitStampTier;
  /** 次のカードへ上がるまでに、このカードを何回ゴールするか（1〜100。無しは1回）。 */
  upgradeAfterGoals?: number;
  instructions?: string;
  stampInterval?: { mode: 'same_day' | 'hours' | 'none'; hours?: number };
  receiptBonus?: number;
  slotCount?: number; maxStackedStamps?: number; stackingOrder?: 'bonus_then_multipliers'|'multipliers_then_bonus';
  mode: 'visit' | 'amount'; amountUnit: number; maxPerVisit: number;
  firstVisitBonus: number; expiryMonths: number | null; timezone: string;
  multipliers: VisitStampMultiplier[]; rankMultipliers: Array<{ tagName: string; multiplier: number; name?: string; active?: boolean }>;
  rewards: VisitStampReward[];
}
export interface VisitStampCardInput { name: string; accountIds: string[]; settings: VisitStampSettings; expectedVersion: number; active: boolean }
export interface VisitStampCard extends VisitStampCardInput { id: string; version: number }
export interface VisitStampWallet { cardId: string; friendId: string; balance: number; earnedTotal: number; expiresAt: string | null }
export interface VisitStampEntry { id: string; cardId: string; friendId: string; accountId: string; kind: string; delta: number; actorId: string | null; reason: string; createdAt: string; originalId: string | null }
export interface VisitStampPaperInput { photoUrl: string; stamps: number }
export interface VisitStampRedemption { id: string; cardId: string; rewardId: string; rewardName: string; stamps: number; status: 'offered'|'used'|'cancelled' }

export interface VisitStampPaperRequest { id:string; cardId:string; photoUrl:string; stamps:number; status:'pending'|'approved'|'rejected'; reason:string|null; createdAt:string; reviewedAt:string|null }
export interface VisitStampEntryPage { items:VisitStampEntry[]; total:number; page:number; pageSize:number }
export interface VisitStampEntryQuery { accountId:string; from?:string; to?:string; friendId?:string; kind?:string; page?:number; pageSize?:number }
export interface VisitStampUseResult { id:string; status:'used'; staffId:string; staffName:string; nextCardId?:string }
export interface VisitStampPinStatus { staffId:string; configured:true; locked:boolean }
/** 店で手入力の「今のカード」。tier が無いカードは種類を使っていない。 */
export interface VisitStampCurrentTier { cardId:string; cardName:string; tier:VisitStampTier|null; balance:number; slots:number|null; hasWallet:boolean }
export interface VisitStampRevokeResult { cardId:string; friendId:string; revoked:number }
export interface VisitStampPhoto { id:string; photoUrl:string; contentType:string; size:number }

export interface VisitStampQrInput {
  requestId:string; expectedQrId?:string|null; sessionId?:string; previousQrId?:string|null;
  count?:number; amount?:number; continueAfterUse?:boolean;
}
export interface VisitStampQr {
  id:string; cardId:string; accountId:string; kind:'storefront'|'staff'; url:string;
  issuedAt:string; expiresAt:string|null; serverTime:string;
  status:'active'|'expired'|'revoked'|'used'; generation:number; count:number; amount:number|null;
}
export type VisitStampQrResult =
  | {status:'success';alreadyCounted?:boolean;card:VisitStampCard;wallet:VisitStampWallet;awarded:number;at:string;entryId:string;nextReward:VisitStampReward|null}
  | {status:'limited';retryAt:string;dailyLimit?:boolean;card:VisitStampCard;wallet:VisitStampWallet}
  | {status:'invalid';reason:'invalid'|'expired'|'used'|'revoked'}
  | {status:'visit_required';visits:Array<{id:string;storeName:string;startsAt:string;arrived:boolean}>}
  | {status:'friend_required'};
export interface VisitStampQrStatus {
  qr:VisitStampQr; result:(Extract<VisitStampQrResult,{status:'success'}>&{friendName:string})|null;
}

/** 共通カードで、統括が決める「店が変えてよい範囲」。 */
export interface VisitStampGroupPolicy {
  /** 1個にする金額の下と上（円）。 */
  minAmountUnit: number; maxAmountUnit: number;
  /** 来店1回で1個を許すか。 */
  allowVisitMode: boolean;
  /** 店だけの特典を許すか。 */
  allowStoreRewards: boolean;
  /** 倍率とボーナスを入れて1回に押せる上限。 */
  maxStampsPerVisit: number;
}
/** 共通カードを使う店が独自に決めるたまり方・ボーナス・店だけの特典。見た目・期限・ランクは統括のカードに従う。 */
export type VisitStampStoreRules = Pick<VisitStampSettings, 'mode' | 'amountUnit' | 'maxPerVisit' | 'maxStackedStamps' | 'stackingOrder' | 'stampInterval' | 'firstVisitBonus' | 'receiptBonus' | 'multipliers' | 'rankMultipliers'> & { rewards: VisitStampReward[] };
export type VisitStampTransferMode = 'move' | 'zero';
export interface VisitStampGroupStore { accountId: string; rules: VisitStampStoreRules; transferMode: VisitStampTransferMode; version: number; joinedAt: string }
/** 店ごとの月の数。押した数と使った数（個）。 */
export interface VisitStampGroupStat { accountId: string; given: number; used: number }
/** 統括が作る・変える共通カード。 */
export interface VisitStampGroupCardInput {
  name: string; settings: VisitStampSettings; policy: VisitStampGroupPolicy; active: boolean; expectedVersion: number;
  stores: Array<{ accountId: string; transferMode: VisitStampTransferMode }>;
}
export interface VisitStampGroupCard { id: string; name: string; settings: VisitStampSettings; policy: VisitStampGroupPolicy; active: boolean; version: number; stores: VisitStampGroupStore[] }
/** 店の画面に出す共通カード。ほかの店の名前や決まりは入れない。 */
export interface VisitStampStoreGroupCard { id: string; name: string; settings: VisitStampSettings; policy: VisitStampGroupPolicy; active: boolean; version: number; store: VisitStampGroupStore }
