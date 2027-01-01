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
  /** お客さまの画面だけに付く。この店では使えず、ここに書いた店で使える。 */
  storeNames?: string[];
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
export type VisitStampRewardRule = 'balance' | 'milestone';
export interface VisitStampCardInput { rewardRule?:VisitStampRewardRule; name: string; accountIds: string[]; settings: VisitStampSettings; expectedVersion: number; active: boolean;
 /** 新しいカードを作る時の送信の鍵（UUID）。同じ鍵なら作らずに今の内容を返す。 */ requestId?: string }
export interface VisitStampCard extends VisitStampCardInput { id: string; version: number;seriesId?:string;editionId?:string;
 /** 店の一覧だけに付く。統括が決める共通カードの印。 */
 shared?:true;
 /** お客さまの共通カードだけに付く。このカードをためて使える店。 */
 storeNames?:string[] }
export interface VisitStampWallet { cardId: string; friendId: string; balance: number; earnedTotal: number; expiresAt: string | null;
 rewardRule?:VisitStampRewardRule;editionId?:string;issuedCardId?:string;progress?:number;slotCount?:number;ordinal?:number;
 issuedStatus?:VisitStampIssuedCard['status'];memberRevision?:number;issueRevision?:number;rewardGroups?:VisitStampRewardGroup[];previousCards?:VisitStampIssuedCard[];
 hasMorePreviousCards?:boolean;legacyCorrectionBalance?:number;
 /** 押印の応答だけに付く。押した数がどのカード（何枚目）に何個付いたか。current は今のカード。 */
 grantedTo?:Array<{ordinal:number;count:number;current:boolean;cardName?:string}>;
}
export interface VisitStampLiffCardItem { card: VisitStampCard; wallet: VisitStampWallet; latestRule?: VisitStampRewardRule }
export interface VisitStampLiffCardDetail extends VisitStampLiffCardItem { entries: VisitStampEntry[] }
export interface VisitStampRewardGroup {
 stamps:number;rewards:VisitStampReward[];status:'unreached'|'available'|'selected'|'used'|'expired';selectedRewardId:string|null;redemptionId:string|null;
}
export interface VisitStampIssuedCard {
 cardId:string;editionId:string;issuedCardId:string;ordinal:number;progress:number;slotCount:number;balance:number;
 expiresAt:string|null;issuedAt:string;status:'open'|'full'|'closed'|'expired'|'revoked';revision:number;rewardGroups:VisitStampRewardGroup[];
}
/** 共通カードに替えた店の、前の店のカードに残った使える特典。issued は特典が残っている1枚だけ。 */
export interface VisitStampLeftoverCard {name:string;tier:VisitStampTier|null;issued:VisitStampIssuedCard}
export interface VisitStampIssuedCardPage {items:VisitStampIssuedCard[];nextCursor:string|null}
export interface VisitStampOperationStatus {id:string;status:'pending'|'completed'|'cancelled';total:number;applied:number;blockedReason?:'next_card_stopped';unavailable?:Array<{code:'source_card_expired'|'source_card_revoked';quantity:number}>}

/**
 * 旧ルールのカードで、旧特典の使用取消で返った分。店の記録一覧（新しい契約の印つき）で返却の行にだけ付く。
 * cardId は扱う口の :id（旧カードの版）。available は旧カードで共有する残り、transferable は今のカードへ移せる上限。
 * expired は旧カードの期限切れ。期限切れでも印は返し、available・transferable は 0（使う口・移す口とも断るため）。
 * pendingOperationId はこの返却の移動が受け付け中の時の操作の番号（無ければ null）。受け付け中なら残りが0でも印を返す。
 * 印を返さない行：旧カードが終わる前・カード停止中・今のカードを扱わない店・個人情報を削除した方・期限内で残りが0（受け付け中を除く）。
 */
export interface VisitStampLegacyRefund { cardId: string; available: number; transferable: number; expiresAt: string | null; expired: boolean; rewards: VisitStampReward[]; pendingOperationId: string | null }
export interface VisitStampEntry { id: string; cardId: string; friendId: string; accountId: string; kind: string; delta: number; actorId: string | null; reason: string; createdAt: string; originalId: string | null; legacyRefund?: VisitStampLegacyRefund }
export interface VisitStampPaperInput { photoUrl: string; stamps: number }
export interface VisitStampRedemption { id: string; cardId: string; rewardId: string; rewardName: string; stamps: number; status: 'offered'|'used'|'cancelled';issuedCardId?:string }

export interface VisitStampPaperRequest { id:string; cardId:string; photoUrl:string; stamps:number; status:'pending'|'approved'|'rejected'; reason:string|null; createdAt:string; reviewedAt:string|null }
export interface VisitStampEntryPage { items:VisitStampEntry[]; total:number; page:number; pageSize:number }
export interface VisitStampEntryQuery { accountId:string; from?:string; to?:string; friendId?:string; kind?:string; page?:number; pageSize?:number }
export interface VisitStampUseResult { id:string; status:'used'; staffId:string; staffName:string; nextCardId?:string;wallet?:VisitStampWallet;operation?:VisitStampOperationStatus }
export interface VisitStampPinStatus { staffId:string; configured:true; locked:boolean }
/** 店で手入力の「今のカード」。tier が無いカードは種類を使っていない。 */
export interface VisitStampCurrentTier { cardId:string; cardName:string; tier:VisitStampTier|null; balance:number; slots:number|null; hasWallet:boolean }
export interface VisitStampRevokeResult { cardId:string; friendId:string; revoked:number;issuedCardId?:string }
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

export type VisitStampFailureCode='legacy_correction_expired'|'legacy_correction_expiry_unknown'|'operation_pending';

/** 元の押印との対応。実際のマス数と、履歴だけに残った復元量を区別する。 */
export interface VisitStampAllocation {id:string;issuedCardId:string|null;legacyMemberId:string|null;delta:number;sourceDelta:number;unavailableReason:'source_card_expired'|'source_card_revoked'|null;kind:'award'|'receipt'|'reverse'|'restore'|'legacy_transfer';originalAllocationId:string|null;operationId:string;occurredAt:string}

export interface VisitStampAllocationPage {items:VisitStampAllocation[];nextCursor:string|null}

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
/** 店ごとの月の数。押したスタンプの個数と、使った特典の件数。 */
export interface VisitStampGroupStat { accountId: string; given: number; used: number }
/** 統括が作る・変える共通カード。 */
export interface VisitStampGroupCardInput {
  name: string; settings: VisitStampSettings; policy: VisitStampGroupPolicy; active: boolean; expectedVersion: number;
  stores: Array<{ accountId: string; transferMode: VisitStampTransferMode }>;
}
/** 統括の一覧の1行。上のランクのカードは、先頭のカードの行にまとめる。 */
export interface VisitStampGroupSummary { id: string; name: string; active: boolean; accountIds: string[]; people: number; given: number; used: number }
/** 統括で店を選ぶ時の、その店の今のカード。people は今のカードを持つお客さまの人数。 */
export interface VisitStampGroupCandidate { accountId: string; state: 'group' | 'own' | 'none'; cardId: string | null; cardName: string | null; people: number; /** 保管した店の名前。使っている間だけ出す。 */ archivedName?: string }
export interface VisitStampGroupCard { id: string; name: string; settings: VisitStampSettings; policy: VisitStampGroupPolicy; active: boolean; version: number; stores: VisitStampGroupStore[] }
/** 店の画面に出す共通カード。ほかの店の名前や決まりは入れない。 */
export interface VisitStampStoreGroupCard { id: string; name: string; settings: VisitStampSettings; policy: VisitStampGroupPolicy; active: boolean; version: number; store: VisitStampGroupStore }
