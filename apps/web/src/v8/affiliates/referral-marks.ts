import { useSyncExternalStore } from 'react'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'

/*
 * 止める・アーカイブ・再開の「確認できない」印。窓や画面の部品ではなく、紹介者ごとに1つ持つ。
 * 紹介者の ID は全部の店で一意（表の主キー）なので、どの店を選んで開いた窓からでも同じ印を見る。
 * 確かめの状態と結果も印に持つ。窓はそれを見るだけにし、どの窓が始めた読み取りでも同じ結果が出る。
 * 窓を閉じる・開き直す・別の人の窓を開く・店やタブを切り替える、では消えない。
 * 消えるのは、はっきりした返事が来た時か、返事の後に始めた一覧の読み取りで今の状態が分かった時だけ。
 */

export type ReferralKind = 'pause' | 'archive' | 'resume'
/** 分かった今の状態。reread は、一覧を読み直して分かった時だけ true。 */
export type ReferralResult = { done: boolean; isActive: boolean; reread: boolean }
export type ReferralMark = {
  id: string
  kind: ReferralKind
  /** 今の状態を確かめる一覧の店。鍵には使わない。無ければ、確かめる窓の店。 */
  listAccountId: string | null
  /** 返事が無いと分かった時の番号。送っている間は null。 */
  unknownAt: number | null
  /** 確かめの状態。読んでいる間は、その読み取りだけが印を消す。 */
  check: 'checking' | 'unreadable' | 'missing' | null
  /** 印が無くなる時に分かっていた今の状態。見ていた窓はこれを出す。 */
  result: ReferralResult | null
  /** この印を見ている窓の数。0 なら、結果は画面の知らせに出す。 */
  watchers: number
}

const marks = new Map<string, ReferralMark>()
const listeners = new Set<() => void>()
let clock = 0
let version = 0
const notify = () => { version += 1; for (const listener of listeners) listener() }

export function getReferralMark(id: string): ReferralMark | undefined {
  return marks.get(id)
}

/** 送る直前に付ける。返事が来るまで、同じ人へもう一度送らない。 */
export function startReferralSend(id: string, kind: ReferralKind, listAccountId: string | null = null): ReferralMark {
  const mark: ReferralMark = { id, kind, listAccountId, unknownAt: null, check: null, result: null, watchers: 0 }
  marks.set(id, mark)
  notify()
  return mark
}

/** 取得中の読み取りは送る前の状態かもしれないので、この後の読み取りを相乗りさせない。 */
export function markReferralUnknown(mark: ReferralMark) {
  invalidateApiReads('/api/affiliates')
  clock += 1
  mark.unknownAt = clock
  notify()
}

export function clearReferralMark(mark: ReferralMark, result: ReferralResult | null = null) {
  if (marks.get(mark.id) !== mark) return
  mark.result = result
  marks.delete(mark.id)
  notify()
}

export function setReferralCheck(mark: ReferralMark, check: ReferralMark['check']) {
  mark.check = check
  notify()
}

/** 窓がこの印を見ている間だけ数える。返る関数で外す。 */
export function watchReferralMark(mark: ReferralMark): () => void {
  mark.watchers += 1
  return () => { mark.watchers -= 1 }
}

/** 一覧の読み始めに取る番号。 */
export function beginReferralRead(): number {
  clock += 1
  return clock
}

/** 読めた一覧で今の状態が分かった人の印を消す。一覧にいない人と、止まっているだけのアーカイブは残す。 */
export function settleReferralMarks(rows: ReadonlyArray<{ id: string; isActive: boolean }>, readAt: number) {
  for (const row of rows) {
    const mark = getReferralMark(row.id)
    if (!mark || mark.check === 'checking' || mark.unknownAt === null || readAt <= mark.unknownAt) continue
    if (mark.kind === 'archive' && !row.isActive) continue
    clearReferralMark(mark, { done: mark.kind === 'resume' ? row.isActive : !row.isActive, isActive: row.isActive, reread: true })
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
