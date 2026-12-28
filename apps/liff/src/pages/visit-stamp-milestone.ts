/*
 * 来店スタンプ（紙のカードと同じ決まり・rewardRule='milestone'）のお客さま向けの言葉と、選べる特典の取り出し。
 * 数の計算はしない。サーバーが返す progress・rewardGroups・状態を言葉にするだけ（使った個数を画面で引かない）。
 */
import type { VisitStampIssuedCard, VisitStampIssuedCardPage, VisitStampReward, VisitStampRewardGroup, VisitStampRewardRule, VisitStampWallet } from '@line-crm/shared';

export const MILESTONE_KEEPS_STAMPS = '特典を使ってもスタンプは減りません';
export const MILESTONE_FULL_TITLE = 'ゴールしました！';
export const MILESTONE_FULL_NOTE = '最後の特典を使うか、次にスタンプが付くと、新しいカードになります';
export const MILESTONE_LEGACY_TITLE = '前の決まりのカードです';
export const MILESTONE_LEGACY_NEXT = '次のカードから新しい決まりになります。';
export const MILESTONE_PENDING = '処理中です。少し待って、もう一度開いてください';
export const MILESTONE_PENDING_LONG = '何分たっても変わらないときは、お店の人に声をかけてください';
export const MILESTONE_SHOW = '選んだ特典を店員に見せる';
export const MILESTONE_USED_TITLE = '特典を使いました';
/** 処理中が長く続いたとみなす長さ（レジ前で待てる長さ）。過ぎたら店の人へ声をかける案内を足す。 */
export const MILESTONE_PENDING_LONG_MS = 60 * 1000;
export const MILESTONE_PICK_FIRST = '使う特典を選んでください';
export const MILESTONE_NONE_YET = 'スタンプがたまると、ここで使えます';

export type MilestonePick = { issuedCardId: string; rewardId: string };

export function isMilestoneWallet(wallet: Pick<VisitStampWallet, 'rewardRule'> | null | undefined): boolean {
  return wallet?.rewardRule === 'milestone';
}

/**
 * 持っているカードは旧ルールのまま、種類の今の決まりは案Aのとき。旧ルールのカードを最後まで使える案内を出す。
 * お客さまの口が返すカードは持っている版なので、種類の今の決まり（latestRule）は呼ぶ側が渡す。分からなければ出さない。
 */
export function isLegacyUnderMilestone(latestRule: VisitStampRewardRule | undefined, wallet: Pick<VisitStampWallet, 'rewardRule'>): boolean {
  return latestRule === 'milestone' && wallet.rewardRule !== 'milestone';
}

/** 旧ルールのカードの案内の1行目。特典ごとに減る数が違うときは個数を書かない。 */
export function legacyUseNote(rewards: readonly Pick<VisitStampReward, 'stamps'>[]): string {
  const counts = [...new Set(rewards.map((reward) => reward.stamps))];
  return counts.length === 1
    ? `このカードは、このまま最後まで使えます。特典を使うと${counts[0]}個減ります。`
    : 'このカードは、このまま最後まで使えます。特典を使うと、その特典の個数だけ減ります。';
}

/** 「2枚目のカード」。発行の番号が無いときは null（推し量って出さない）。 */
export function ordinalText(ordinal: number | undefined): string | null {
  return Number.isSafeInteger(ordinal) && (ordinal as number) > 0 ? `${ordinal}枚目のカード` : null;
}

/** 「10 / 20」。 */
export function progressText(progress: number, slotCount: number): string {
  return `${progress} / ${slotCount}`;
}

/** 「有効期限 2027年3月1日」「有効期限なし」（日本時間）。 */
export function expiryText(expiresAt: string | null): string {
  if (!expiresAt) return '有効期限なし';
  const f = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric' });
  return `有効期限 ${f.format(new Date(expiresAt))}`;
}

/** マスごとの見出しと右の1行。 */
export function groupText(group: VisitStampRewardGroup, progress: number): { title: string; note: string } {
  const here = group.rewards.filter((reward) => !reward.storeNames);
  const choosing = here.length > 1 && (group.status === 'available' || group.status === 'selected');
  const title = choosing ? `${group.stamps}個の特典から1つ選ぶ` : `${group.stamps}個の特典`;
  switch (group.status) {
    case 'unreached': return { title, note: `あと${Math.max(group.stamps - progress, 0)}個` };
    case 'available': return { title, note: here.length === 0 ? 'ほかの店で' : here.length > 1 ? '1つ選んで使えます' : '使えます' };
    case 'selected': {
      const picked = group.rewards.find((reward) => reward.id === group.selectedRewardId);
      return { title, note: picked ? `${picked.name}を選んでいます` : '選んでいます' };
    }
    case 'used': return { title, note: '使用済み' };
    case 'expired': return { title, note: '期限切れ' };
  }
}

/** 次に届くマスの見出し「あと5個で15個の特典」。全部届いていれば null。 */
export function nextGroupText(groups: readonly VisitStampRewardGroup[], progress: number): string | null {
  const next = groups.find((group) => group.status === 'unreached');
  return next ? `あと${Math.max(next.stamps - progress, 0)}個で${next.stamps}個の特典` : null;
}

/** そのマスの特典を、いま選べるか。使用済み・期限切れ・未到達は選べない。 */
export function canPick(group: VisitStampRewardGroup): boolean {
  return group.status === 'available' || group.status === 'selected';
}

/** この店で使える特典が、そのマスに1つでもあるか。共通カードは、ほかの店だけの特典も並ぶ。 */
export function usableHere(group: VisitStampRewardGroup): boolean {
  return canPick(group) && group.rewards.some((reward) => !reward.storeNames);
}

/** まだ使える特典の件数（マスの数で数える。同じマスの選択肢は1件）。 */
export function usableGroupCount(groups: readonly VisitStampRewardGroup[]): number {
  return groups.filter(canPick).length;
}

/** 前のカードのうち、まだ使える特典があるものだけ。0件なら欄ごと出さない。 */
export function usablePreviousCards(cards: readonly VisitStampIssuedCard[] | undefined): VisitStampIssuedCard[] {
  return (cards ?? []).filter((card) => usableGroupCount(card.rewardGroups) > 0);
}

/** 前のカードで使える特典の合計件数。 */
export function previousUsableCount(cards: readonly VisitStampIssuedCard[] | undefined): number {
  return (cards ?? []).reduce((sum, card) => sum + usableGroupCount(card.rewardGroups), 0);
}

/** 選んだ特典。最初は何も選ばない。サーバーが選択中と返したものだけを初めの選択にする。 */
export function initialPick(issuedCardId: string | undefined, groups: readonly VisitStampRewardGroup[]): MilestonePick | null {
  const selected = groups.find((group) => group.status === 'selected' && group.rewards.some((reward) => reward.id === group.selectedRewardId && !reward.storeNames));
  return issuedCardId && selected?.selectedRewardId ? { issuedCardId, rewardId: selected.selectedRewardId } : null;
}

/**
 * 前のカードを最後まで読む（1回20枚）。使える特典が21枚目より後にあっても隠さない。
 * 同じ続きの印が2度返ったら止める（読み続けない）。
 */
export async function loadAllPreviousCards(readPage: (cursor: string | null) => Promise<VisitStampIssuedCardPage>, currentIssuedCardId?: string): Promise<VisitStampIssuedCard[]> {
  const cards: VisitStampIssuedCard[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const page = await readPage(cursor);
    cards.push(...page.items.filter((card) => card.issuedCardId !== currentIssuedCardId));
    if (!page.nextCursor || seen.has(page.nextCursor)) return cards;
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

/** 下の帯の形。使える特典が1つも無ければボタンを出さない。選んでいなければ理由を添えて押せない形。 */
export function showBarState(pick: MilestonePick | null, currentGroups: readonly VisitStampRewardGroup[], previous: readonly VisitStampIssuedCard[] | undefined): 'none' | 'pick' | 'ready' {
  if (!currentGroups.some(usableHere) && !(previous ?? []).some((card) => card.rewardGroups.some(usableHere))) return 'none';
  return pick ? 'ready' : 'pick';
}

export const MILESTONE_QR_NEW_CARD = 'カードがいっぱいになり、新しいカードになりました';
export const MILESTONE_QR_PREVIOUS_NOTE = '前のカードの特典は、カードの画面で使えます';
export const MILESTONE_QR_REACHED_NOTE = 'カードの画面で選んで、店員に見せてください';
export const MILESTONE_QR_PENDING_TITLE = '押印を処理中です';
export const MILESTONE_QR_PENDING_NOTE = '少し待って、もう一度確かめてください';
export const MILESTONE_QR_PENDING_RETRY = 'もう一度確かめる';

/**
 * QR を読んだ後に出す知らせ。サーバーが返した progress・ordinal・状態と、今回の個数だけで決める。
 * - full：このカードがゴールした
 * - newCard：今回の押印で前のカードが埋まり、2枚目以降のカードに移った（今のカードの数が全部今回の分）
 * - reached：今回の押印で届いた、このカードの特典のマス
 */
export function milestoneQrOutcome(wallet: VisitStampWallet, awarded: number): { full: boolean; newCard: boolean; reached: VisitStampRewardGroup[] } {
  const progress = wallet.progress ?? 0;
  const full = wallet.issuedStatus === 'full';
  const newCard = !full && awarded > 0 && (wallet.ordinal ?? 1) > 1 && progress <= awarded;
  const reached = awarded > 0
    ? (wallet.rewardGroups ?? []).filter((group) => canPick(group) && group.stamps <= progress && group.stamps > progress - awarded)
    : [];
  return { full, newCard, reached };
}
