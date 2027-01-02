/*
 * 友だち詳細の来店スタンプの読み取り。見るだけで、財布・カード・本人の結び付けを作る口は呼ばない。
 *
 * - 店だけのカード：current（今の種類）→ wallet（残り・特典・期限）。どちらも読むだけ。
 * - 共通カードを使う店：current と wallet は、開いた時に店のカードの数を移して書き込む。
 *   そのため、発行したカードを並べるだけの issues から組み立てる。
 *   前の店のカードは一覧に出ないので、残った特典だけを返す leftovers から足す。
 * 数はサーバーの値をそのまま使い、読めないものを0個にしない。
 */
import { VISIT_STAMP_TIER_LABELS } from '@line-crm/shared'
import type { VisitStampCard, VisitStampCurrentTier, VisitStampIssuedCard, VisitStampLeftoverCard, VisitStampReward, VisitStampRewardGroup, VisitStampWallet } from '@line-crm/shared'
import { visitStampMilestoneApi, visitStampsApi } from '@/lib/visit-stamps-api'
import { loadAllPreviousCards } from '@/v8/visit-stamps/public/friend-stamps/index'

export type UsableReward = { key: string; text: string }
type Head = { key: string; name: string; tier: string | null; stopped: boolean }
export type StampCardView = Head & (
  | { state: 'error'; error: unknown }
  /** 共通カードを、この店でまだ開いていない。ほかの店や前のカードの数があり得るので、0個とは言わない。 */
  | { state: 'unopened' }
  /** 共通カードに替える前の店のカード。押せず、残った特典だけを使える。 */
  | { state: 'leftover'; usable: UsableReward[]; expiresAt: string | null; expiryDiffers: boolean }
  | {
    state: 'ready'; count: number; slots: number | null; ordinal: number | null; expiresAt: string | null
    status: 'active' | 'full' | 'expired' | 'revoked'
    next: { remain: number; text: string } | null
    usable: UsableReward[]
    /** 押した数・取り消しの反映の途中で、特典の可否がまだ決まっていない。 */
    settling: boolean
    used: boolean
  }
)
export type FriendStamps = { shared: boolean; cards: StampCardView[] }

const isPast = (at: string | null) => at !== null && Date.parse(at) <= Date.now()
const names = (rewards: readonly VisitStampReward[]) => rewards.map((reward) => reward.name).join(' または ')
const tierLabel = (card: VisitStampCard | undefined) => (card?.settings.tier ? VISIT_STAMP_TIER_LABELS[card.settings.tier] : null)
const slotsOf = (card: VisitStampCard) => card.settings.slotCount ?? (Math.max(0, ...card.settings.rewards.map((reward) => reward.stamps)) || null)
const headOf = (card: VisitStampCard): Head => ({ key: card.id, name: card.name, tier: tierLabel(card), stopped: !card.active })
const nextOf = (card: VisitStampCard) => (card.settings.completion === 'next_card' ? card.settings.nextCardId ?? null : null)

function usableIn(groups: readonly VisitStampRewardGroup[], id: string, prefix = ''): UsableReward[] {
  return groups.filter((group) => group.status === 'available' || group.status === 'selected').map((group) => ({
    key: `${id}:${group.stamps}`,
    text: `${prefix}${names(group.rewards.filter((reward) => group.status === 'available' || reward.id === group.selectedRewardId)) || `${group.stamps}個の特典`}`,
  }))
}

const previousUsable = (cards: readonly VisitStampIssuedCard[]) =>
  cards.flatMap((card) => usableIn(card.rewardGroups, card.issuedCardId, `前のカード（${card.ordinal}枚目）：`))

function nextReward(rewards: readonly VisitStampReward[], count: number): { remain: number; text: string } | null {
  const stamps = Math.min(...rewards.map((reward) => reward.stamps).filter((value) => value > count))
  return Number.isFinite(stamps) ? { remain: stamps - count, text: names(rewards.filter((reward) => reward.stamps === stamps)) } : null
}

/** 特典を使っても減らないカードの1枚（wallet と issues で同じ形）。 */
function milestoneView(head: Head, card: { progress: number; slotCount: number | null; ordinal: number | null; expiresAt: string | null; status?: VisitStampIssuedCard['status']; rewardGroups: readonly VisitStampRewardGroup[]; id: string }, previous: readonly VisitStampIssuedCard[], earned: number): StampCardView {
  const status = card.status === 'revoked' ? 'revoked' : card.status === 'expired' || isPast(card.expiresAt) ? 'expired' : card.status === 'full' ? 'full' : 'active'
  const live = status === 'active' || status === 'full'
  const usable = [...(live ? usableIn(card.rewardGroups, card.id) : []), ...previousUsable(previous)]
  return {
    ...head, state: 'ready', count: card.progress, slots: card.slotCount, ordinal: card.ordinal, expiresAt: card.expiresAt, status, usable,
    next: live ? nextReward(card.rewardGroups.flatMap((group) => group.rewards.map((reward) => ({ ...reward, stamps: group.stamps }))), card.progress) : null,
    settling: live && card.rewardGroups.some((group) => group.status === 'unreached' && group.stamps <= card.progress),
    used: card.progress > 0 || earned > 0 || previous.length > 0,
  }
}

/** 使うと残りが減るカード。特典の可否はサーバーが返さないので、残りと特典の個数を比べる。 */
function balanceView(head: Head, card: VisitStampCard | undefined, wallet: VisitStampWallet, slots: number | null): StampCardView {
  const expired = isPast(wallet.expiresAt)
  const rewards = expired ? [] : card?.settings.rewards ?? []
  return {
    ...head, state: 'ready', count: wallet.balance, slots, ordinal: null, expiresAt: wallet.expiresAt, status: expired ? 'expired' : 'active',
    next: nextReward(rewards, wallet.balance),
    usable: rewards.filter((reward) => reward.stamps <= wallet.balance).map((reward) => ({ key: reward.id, text: reward.name })),
    settling: false, used: wallet.balance > 0 || wallet.earnedTotal > 0,
  }
}

const unused = (card: VisitStampCard): StampCardView => ({
  ...headOf(card), state: 'ready', count: 0, slots: slotsOf(card), ordinal: null, expiresAt: null, status: 'active',
  next: nextReward(card.settings.rewards, 0), usable: [], settling: false, used: false,
})

/** 先頭のカードと、そこから続く次のカード。 */
function programs(cards: readonly VisitStampCard[]): VisitStampCard[][] {
  const pointed = new Set(cards.map(nextOf).filter(Boolean))
  const seen = new Set<string>()
  const walk = (root: VisitStampCard) => {
    const chain: VisitStampCard[] = []
    for (let card: VisitStampCard | undefined = root; card && !seen.has(card.id); card = cards.find((item) => item.id === nextOf(chain[chain.length - 1]!))) {
      seen.add(card.id)
      chain.push(card)
    }
    return chain
  }
  return [...cards.filter((card) => !pointed.has(card.id)), ...cards].map(walk).filter((chain) => chain.length > 0)
}

async function readOwnCard(card: VisitStampCard, current: VisitStampCurrentTier, accountId: string, friendId: string, cards: readonly VisitStampCard[]): Promise<StampCardView> {
  const definition = cards.find((item) => item.id === current.cardId)
  const head: Head = { key: current.cardId, name: current.cardName, tier: current.tier ? VISIT_STAMP_TIER_LABELS[current.tier] : null, stopped: !(definition ?? card).active }
  const { wallet } = (await visitStampsApi.wallet(current.cardId, accountId, friendId)).data
  if (!Number.isFinite(wallet?.balance)) throw new Error('スタンプの数を読み取れませんでした')
  if (wallet.rewardRule !== 'milestone') {
    // 人が持つ版と今の設定が違う時は、今の特典を当てはめない。
    const sameEdition = !wallet.editionId || wallet.editionId === (definition?.editionId ?? definition?.id)
    return balanceView(head, sameEdition ? definition : undefined, wallet, current.slots)
  }
  const previous = wallet.hasMorePreviousCards
    ? await loadAllPreviousCards(async (cursor) => (await visitStampMilestoneApi.issues(current.cardId, accountId, friendId, cursor)).data, wallet.issuedCardId)
    : wallet.previousCards ?? []
  return milestoneView(head, {
    id: wallet.issuedCardId ?? current.cardId, progress: wallet.progress ?? wallet.balance, slotCount: wallet.slotCount ?? current.slots, ordinal: wallet.ordinal ?? null,
    expiresAt: wallet.expiresAt, status: wallet.issuedStatus, rewardGroups: wallet.rewardGroups ?? [],
  }, previous, wallet.earnedTotal)
}

async function readOwnProgram(chain: VisitStampCard[], accountId: string, friendId: string, cards: readonly VisitStampCard[]): Promise<StampCardView[]> {
  const [root] = chain as [VisitStampCard]
  try {
    // 種類のカードは先頭から今の種類が分かる。種類の無い「次のカード」は、持っているカードを1枚ずつ確かめる。
    const targets = root.settings.tier ? [root] : chain
    const found = new Map<string, VisitStampCurrentTier>()
    for (const target of await Promise.all(targets.map(async (card) => (await visitStampsApi.current(card.id, accountId, friendId)).data))) {
      if (typeof target?.cardId !== 'string') throw new Error('今のカードを読み取れませんでした')
      if (target.hasWallet) found.set(target.cardId, target)
    }
    if (!found.size) return root.active ? [unused(root)] : []
    return await Promise.all([...found.values()].map((current) => readOwnCard(root, current, accountId, friendId, cards)))
  } catch (error) {
    return [{ ...headOf(root), state: 'error', error }]
  }
}

/** この店でまだ共通カードに結び付いていない人は、口が 404 で返す。失敗や「0枚」と混ぜず null で区別する。 */
async function readIssuedCards(cardId: string, accountId: string, friendId: string) {
  try {
    return await loadAllPreviousCards(async (cursor) => (await visitStampMilestoneApi.issues(cardId, accountId, friendId, cursor)).data)
  } catch (error) {
    if ((error as { status?: unknown } | null)?.status === 404) return null
    throw error
  }
}

async function readSharedProgram(chain: VisitStampCard[], accountId: string, friendId: string): Promise<StampCardView[]> {
  const [root] = chain as [VisitStampCard]
  try {
    const issued = await readIssuedCards(root.id, accountId, friendId)
    if (!issued) return root.active ? [{ ...headOf(root), state: 'unopened' }] : []
    // 新しい順に届く。使えるカードのうち、いちばん新しい1枚が今のカード。
    const now = issued.find((card) => card.status === 'open' || card.status === 'full') ?? issued[0]
    if (!now) return root.active ? [unused(root)] : []
    const definition = chain.find((card) => card.id === now.cardId) ?? root
    return [milestoneView({ ...headOf(definition), key: root.id, stopped: !root.active }, { ...now, id: now.issuedCardId }, issued.filter((card) => card !== now), 0)]
  } catch (error) {
    return [{ ...headOf(root), state: 'error', error }]
  }
}

/** 前の店のカードごとに1つへまとめる。期限が違う時は、いちばん早い日を出す。 */
function leftoverViews(items: readonly VisitStampLeftoverCard[]): StampCardView[] {
  return [...new Set(items.map((item) => item.issued.cardId))].map((cardId) => {
    const same = items.filter((item) => item.issued.cardId === cardId), [first] = same as [VisitStampLeftoverCard]
    const expiries = [...new Set(same.map((item) => item.issued.expiresAt))]
    return {
      key: `leftover:${cardId}`, name: first.name, tier: first.tier ? VISIT_STAMP_TIER_LABELS[first.tier] : null, stopped: false, state: 'leftover',
      usable: same.flatMap(({ issued }) => usableIn(issued.rewardGroups, issued.issuedCardId, same.length > 1 ? `${issued.ordinal}枚目：` : '')),
      expiresAt: expiries.filter((at) => at !== null).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null, expiryDiffers: expiries.length > 1,
    }
  })
}

async function readLeftovers(accountId: string, friendId: string): Promise<StampCardView[]> {
  try {
    return leftoverViews((await visitStampMilestoneApi.leftovers(accountId, friendId)).data)
  } catch (error) {
    return [{ key: 'leftover', name: '前の店のカード', tier: null, stopped: false, state: 'error', error }]
  }
}

export async function readFriendStamps(accountId: string, friendId: string): Promise<FriendStamps> {
  // 共通カードを使う店かを確かめられない時は、書き込む口を呼ばないよう全体を失敗にする。
  const [list, group] = await Promise.all([visitStampsApi.cards(accountId), visitStampsApi.groupCard(accountId)])
  if (!Array.isArray(list.data)) throw new Error('カードを読み取れませんでした')
  const cards = list.data.filter((card) => card.accountIds.includes(accountId))
  const shared = Boolean(group.data) || cards.some((card) => card.shared)
  const views = await Promise.all(shared
    ? [...programs(cards.filter((card) => card.shared)).map((chain) => readSharedProgram(chain, accountId, friendId)), readLeftovers(accountId, friendId)]
    : programs(cards).map((chain) => readOwnProgram(chain, accountId, friendId, cards)))
  return { shared, cards: views.flat() }
}
