import type { VisitStampOperationStatus } from '@line-crm/shared'
import { visitStampMilestoneApi } from '@/lib/visit-stamps-api'

/*
 * 「受け付け中」で返った来店スタンプの操作の控え。店ごと・お客さまごとに、このタブの間だけ残す（画面を再読み込みしても帯を出す）。
 * 操作の番号・お客さま・店・操作を受け付けたカードは1つの組（StampOperationKey）で持ち、状態の読み取りと［続ける］はこの組だけで送る。
 * 今選んでいる人・今のカードの ID を混ぜられないよう、読む口・続ける口は組そのものを受け取る。操作の番号は秘密ではない。
 */

/** 操作を受け付けた口の組。cardId は受け付けた口の :id（旧特典の扱いは旧カードの版）。 */
export type StampOperationKey = { readonly operationId: string; readonly cardId: string; readonly accountId: string; readonly friendId: string }

/** 控え。what は帯に出す「何の処理か」。 */
export type HeldStampOperation = { readonly key: StampOperationKey; readonly friendName: string; readonly what: string }

export const operationOf = (key: StampOperationKey) => visitStampMilestoneApi.operation(key.cardId, key.accountId, key.friendId, key.operationId)
export const resumeOf = (key: StampOperationKey) => visitStampMilestoneApi.resume(key.cardId, key.accountId, key.friendId, key.operationId)

export const sameKey = (a: StampOperationKey | null | undefined, b: StampOperationKey | null | undefined) => !!a && !!b
  && a.operationId === b.operationId && a.cardId === b.cardId && a.accountId === b.accountId && a.friendId === b.friendId

/** 組の operationId 以外（カード・店・お客さま）が、表示している相手と同じか。 */
export const keyFor = (key: StampOperationKey, cardId: string, accountId: string, friendId: string) => key.cardId === cardId && key.accountId === accountId && key.friendId === friendId

/** 状態を読めない時の仮の状態。帯と［続ける］を残す（数は出さない）。 */
export const unknownProgress = (operationId: string): VisitStampOperationStatus => ({ id: operationId, status: 'pending', total: 0, applied: 0 })

const PREFIX = 'visit-stamp-held:'
const memory = new Map<string, readonly HeldStampOperation[]>()
const listeners = new Set<(accountId: string) => void>()

/** 控えが変わった時に知らせる（書いた店の ID を渡す）。店ごとに新しく作る画面は、ここで今の店の控えを読む。戻り値で外す。 */
export function subscribeHeldStampOperations(listener: (accountId: string) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
function isHeld(value: unknown): value is HeldStampOperation {
  const held = value as Partial<HeldStampOperation> | null
  const key = held?.key as Partial<StampOperationKey> | undefined
  return !!held && typeof held === 'object' && !!key && text(key.operationId) && text(key.cardId) && text(key.accountId) && text(key.friendId)
    && typeof held.friendName === 'string' && text(held.what)
}

function readSaved(accountId: string): readonly HeldStampOperation[] {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(PREFIX + accountId) ?? '[]')
    return Array.isArray(saved) ? saved.filter((held): held is HeldStampOperation => isHeld(held) && held.key.accountId === accountId) : []
  } catch {
    return []
  }
}

function save(accountId: string, list: readonly HeldStampOperation[]) {
  memory.set(accountId, list)
  try {
    if (list.length) sessionStorage.setItem(PREFIX + accountId, JSON.stringify(list))
    else sessionStorage.removeItem(PREFIX + accountId)
  } catch { /* 保存できない時も、この画面の間は memory で足りる */ }
  for (const listener of [...listeners]) listener(accountId)
}

/** この店で受け付け中の操作の控え（お客さまごと。古い順）。 */
export function readHeldStampOperations(accountId: string): readonly HeldStampOperation[] {
  return memory.get(accountId) ?? readSaved(accountId)
}

/**
 * 控えを書く口。同じ操作の番号の控えが無い時だけ足す（同じ番号は1件のまま）。
 * 同じお客さま・同じカードで番号の違う控えがあれば、受け付け中はお客さまにつき1つなので新しい番号に替える。
 */
export function holdStampOperation(next: HeldStampOperation): boolean {
  const list = readHeldStampOperations(next.key.accountId)
  if (list.some((held) => held.key.operationId === next.key.operationId)) return false
  save(next.key.accountId, [...list.filter((held) => !(held.key.friendId === next.key.friendId && held.key.cardId === next.key.cardId)), next])
  return true
}

/** 控えを消す口。組（操作の番号・カード・店・お客さま）が同じ控えだけを消す。遅れて届いた返事が、後から控えた別の操作を消さない。 */
export function releaseStampOperation(expected: StampOperationKey): boolean {
  const list = readHeldStampOperations(expected.accountId)
  const rest = list.filter((held) => !sameKey(held.key, expected))
  if (rest.length === list.length) return false
  save(expected.accountId, rest)
  return true
}

/** 試験用。画面の再読み込みと同じく、memory だけを消す。 */
export function forgetHeldStampOperationsInMemory() {
  memory.clear()
}
