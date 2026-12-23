import { useSyncExternalStore } from 'react'

/*
 * 止める・アーカイブ・再開の「確認できない」印。窓や画面の部品ではなく、店 × 紹介者ごとに1つ持つ。
 * 窓を閉じる・開き直す・別の人の窓を開く・店やタブを切り替える、では消えない。
 * 消えるのは、はっきりした返事が来た時か、返事の後に始めた一覧の読み取りで今の状態が分かった時だけ。
 */

export type ReferralKind = 'pause' | 'archive' | 'resume'
export type ReferralMark = {
  key: string
  kind: ReferralKind
  /** 今の状態を確かめる一覧の店。無ければ、窓を開いた店。 */
  listAccountId: string | null
  /** 返事が無いと分かった時の番号。送っている間は null。 */
  unknownAt: number | null
  /** 確かめている窓が開いている間は、窓の読み取りだけが消す。 */
  held: boolean
}

const marks = new Map<string, ReferralMark>()
const listeners = new Set<() => void>()
let clock = 0
let version = 0
const notify = () => { version += 1; for (const listener of listeners) listener() }
const keyOf = (accountId: string | null | undefined, id: string) => `${accountId ?? ''}\n${id}`

export function getReferralMark(accountId: string | null | undefined, id: string): ReferralMark | undefined {
  return marks.get(keyOf(accountId, id))
}

/** 送る直前に付ける。返事が来るまで、同じ人へもう一度送らない。 */
export function startReferralSend(accountId: string | null | undefined, id: string, kind: ReferralKind, listAccountId: string | null = null): ReferralMark {
  const mark: ReferralMark = { key: keyOf(accountId, id), kind, listAccountId, unknownAt: null, held: false }
  marks.set(mark.key, mark)
  notify()
  return mark
}

export function markReferralUnknown(mark: ReferralMark) {
  clock += 1
  mark.unknownAt = clock
  notify()
}

export function clearReferralMark(mark: ReferralMark) {
  if (marks.get(mark.key) !== mark) return
  marks.delete(mark.key)
  notify()
}

/** 一覧の読み始めに取る番号。 */
export function beginReferralRead(): number {
  clock += 1
  return clock
}

/** 読めた一覧で今の状態が分かった人の印を消す。一覧にいない人と、止まっているだけのアーカイブは残す。 */
export function settleReferralMarks(accountId: string | null | undefined, rows: ReadonlyArray<{ id: string; isActive: boolean }>, readAt: number) {
  for (const row of rows) {
    const mark = getReferralMark(accountId, row.id)
    if (!mark || mark.held || mark.unknownAt === null || readAt <= mark.unknownAt) continue
    if (mark.kind === 'archive' && !row.isActive) continue
    clearReferralMark(mark)
  }
}

/** 印が変わったら描き直す。返る番号は、印が変わるたびに進む。 */
export function useReferralMarks(): number {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => version,
    () => 0,
  )
}

/** 試験用。画面からは呼ばない。 */
export function resetReferralMarks() {
  marks.clear()
  notify()
}
