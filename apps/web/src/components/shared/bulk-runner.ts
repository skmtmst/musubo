'use client'

import { useEffect, useRef, useState } from 'react'
import { notifyToast } from './toast'
import * as accountContext from '@/contexts/account-context'
import { BulkRunStopped, bulkStoppedElsewhereMessage, bulkStoppedMessage, sameIds, type BulkStopCounts } from './bulk-scope'

/*
 * まとめて操作の、ただ1つの実行の仕組み。一覧のまとめて操作は、どの画面もここを通して書く。
 * 画面が渡すのは「何をするか（1件ぶん・まとめて1回ぶんの書き込み）」だけ。
 *
 * - 対象は確定の時に ID で固定する。確定の直前に verify で今の対象（ID の組・版）と照らし、
 *   違えば画面は送らずに確かめ直してもらう。
 * - 書く直前ごとに「店・条件・開いた操作（scope）が同じか」「今も書けるか（権限）」
 *   「今も一覧にあって（一括なら選ばれていて）この操作が効くか」を見る。
 *   2回通信する操作は、間で ensureCurrent() を呼ぶ（消えていたらその行は送らず「一覧にありません」）。
 * - 一覧の読み込み中は、次の行を書かずに読み込みが終わるのを待つ。自分の書き込みで一覧が
 *   読み込みが入っても止まらず、読み込み後の一覧で残りを照らす。
 * - 途中で店・条件・権限が変わったら残りは書かず、終わった件数と残りを知らせる。店・条件が一度でも
 *   変われば、元の店・条件へ戻っても前の実行は続けない（scope の文字ではなく、変わるたびに進む世代で比べる）。
 *   権限（allowed）が一度でも無くなった時も同じ。
 * - 止めた時の知らせは、終わった・断られた・一覧に無い・送ったが結果が分からない・まだ送っていない、を分けて数える。
 *   遅れて来た返事は interrupted として返すだけで、呼び手は選択や結果の欄に触らない。
 * - 二度押しは同期の ref で止める。読み込み中・権限なしの間は始めない（blocked）。
 */

declare const RUNNER: unique symbol
/** この仕組みを通っている印。まとめての帯（BulkBar）はこれが無いと描けない。 */
export type BulkRunnerMark = { readonly [RUNNER]: true }

/** 書く直前に、その行が一覧から消えていたことを表す（その行だけ送らない）。 */
export class BulkItemMissing extends Error {
  constructor() { super('一覧にありません'); this.name = 'BulkItemMissing' }
}

export type BulkWriteContext = {
  /** 影響の取得と更新の間などで呼ぶ。世代が変わっていたら止め、行が消えていたらその行を送らない。 */
  ensureCurrent: () => void
}

export type BulkOutcome<T> = {
  succeeded: T[]
  failed: Array<{ row: T; cause: unknown }>
  /** 書く前に一覧から消えていた（または効かなくなった）ID。送っていない。 */
  missing: string[]
  /** 途中で店・条件・権限が変わって止めた。呼び手は選択や結果の欄に触らず、一覧を読み直すだけにする。 */
  interrupted: boolean
  /** stopOnFailure で失敗の後に送らなかった ID。 */
  unsent: string[]
  /** 送った後に店・条件・権限が変わり、その返事が失敗だった ID（サーバーで済んだかどうか分からない）。 */
  uncertain: string[]
}

type EachOptions<T> = {
  /** その操作が効く行か（止める操作なら受付中だけ、など）。効かなくなった行は送らない。 */
  applies?: (row: T) => boolean
  onProgress?: (done: number) => void
  /** 途中で止まった時の知らせを呼び手が自分の文で出す（二重に出さない）。 */
  ownStopNotice?: boolean
  /** 1件失敗したら、その先は送らずに止める（失敗の後を unsent に入れる）。 */
  stopOnFailure?: boolean
  /** 確定した時の scope（取り消しの猶予の後に送る操作など）。始める時に変わっていたら1件も書かずに止める。 */
  since?: string
}

export type BulkVerify<T> = { same: boolean; ids: string[]; rows: T[] }

export type BulkRunner<T> = BulkRunnerMark & {
  busy: boolean
  /** 今は始められない（読み込み中・権限なし・実行中）。 */
  blocked: boolean
  /** 今の scope。確定の時に覚えておき、送る時に each / batch の since へ渡す。 */
  scopeKey: string
  /** 押せない理由（読み込み中だけ）。 */
  blockedReason: string | undefined
  /** 今の対象（今見えていて選ばれていて書ける行のうち、効く物）。 */
  targets: (applies?: (row: T) => boolean) => T[]
  /** 確定の直前。固定した ID の組（と版）が、今の対象と同じか。 */
  verify: (fixedIds: readonly string[], options?: { applies?: (row: T) => boolean; versions?: ReadonlyMap<string, string>; versionOf?: (row: T) => string }) => BulkVerify<T>
  /** 1件ずつ書く。始められない時は null。 */
  each: (ids: readonly string[], write: (row: T, context: BulkWriteContext) => Promise<void>, options?: EachOptions<T>) => Promise<BulkOutcome<T> | null>
  /** サーバーのまとめての口へ1回で書く。書く直前に今も一覧にある行だけを渡す。始められない時は null。 */
  batch: (ids: readonly string[], write: (rows: T[], context: BulkWriteContext) => Promise<void>, options?: Omit<EachOptions<T>, 'onProgress'>) => Promise<BulkOutcome<T> | null>
}

/*
 * 知らせの文に店の名前を付けるだけなので、店の文脈を持たない所（単体の描画・店の文脈を差し替えた描画）では
 * 読まずに済ませる。読む口が無ければ、店の名前の無い文で知らせる。
 */
const readAccount: () => ReturnType<typeof accountContext.useOptionalAccount> = (() => {
  try { return typeof accountContext.useOptionalAccount === 'function' ? accountContext.useOptionalAccount : () => null } catch { return () => null }
})()

export const BULK_LOADING_REASON = '一覧を読み込んでいます。終わってから押してください'

export function useBulkRunner<T>({ getId, live, scope, allowed, loading = false }: {
  getId: (row: T) => string
  /** 今見えていて（一括なら選ばれていて）書ける候補の行。描くたびに最新を渡す。 */
  live: readonly T[]
  /** 店・条件・開いた操作をまとめた文字。変わったら次を書かない。 */
  scope: string
  /** 今も書ける（権限が確かめられていて、有る）。 */
  allowed: boolean
  /** 一覧の読み込み中。始めず、実行中なら次の行を書く前に終わるのを待つ。 */
  loading?: boolean
}): BulkRunner<T> {
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false; wake() } }, [])
  /*
   * scope か権限の有り無しが変わるたびに世代を進める。A→B→A と戻っても、権限が 有→無→有 と戻っても
   * 世代は戻らないので、前の実行とは別物になる。
   */
  const basis = `${allowed ? 1 : 0}|${scope}`
  const generation = useRef({ basis, count: 0 })
  if (generation.current.basis !== basis) generation.current = { basis, count: generation.current.count + 1 }
  const key = `${generation.current.count}|${scope}`
  const state = useRef({ getId, live, scope: key, allowed, loading })
  state.current = { getId, live, scope: key, allowed, loading }
  const waiters = useRef<Array<() => void>>([])
  const wake = () => { const list = waiters.current; waiters.current = []; list.forEach(resolve => resolve()) }
  /* 読み込みが終わった・条件が変わった時に、待っている実行を起こす。 */
  useEffect(() => { if (!loading) wake() }, [loading])
  useEffect(() => { wake() }, [key, allowed])
  const account = readAccount()
  const accountRef = useRef(account); accountRef.current = account
  /*
   * 走っている実行。始めた時の scope と店（id と名前）を持つ。二度押しは同じ scope の間だけ止める。
   * 店・条件が変わった後は前の実行はもう書かないので、新しい scope では始められる。
   */
  type Run = { scope: string; place: { id: string | null; name: string | undefined } | null }
  const running = useRef<Run | null>(null)
  const [runScope, setRunScope] = useState<string | null>(null)
  const busy = runScope !== null && runScope === key

  const idOf = (row: T) => state.current.getId(row)
  const effective = (applies?: (row: T) => boolean) => state.current.live.filter(row => applies?.(row) ?? true)

  const start = () => {
    const startScope = state.current.scope
    if (running.current?.scope === startScope || !state.current.allowed || state.current.loading) return null
    const run: Run = { scope: startScope, place: accountRef.current ? { id: accountRef.current.selectedAccountId, name: accountRef.current.selectedAccount?.name } : null }
    running.current = run
    setRunScope(startScope)
    const current = () => alive.current && running.current === run && state.current.scope === startScope && state.current.allowed
    return { current, run }
  }
  /* 読み込み中なら終わるのを待つ。待つ間に条件が変われば current() が偽になる。 */
  const settle = async (current: () => boolean) => {
    while (current() && state.current.loading) await new Promise<void>(resolve => { waiters.current.push(resolve) })
  }
  const finish = <R,>(run: Run, ids: readonly string[], out: BulkOutcome<R>, ownStopNotice = false) => {
    if (running.current === run) {
      running.current = null
      if (alive.current) setRunScope(null)
    }
    if (out.interrupted && !ownStopNotice) {
      const counts: BulkStopCounts = {
        done: out.succeeded.length,
        failed: out.failed.length,
        missing: out.missing.length,
        uncertain: out.uncertain.length,
        notSent: Math.max(0, ids.length - out.succeeded.length - out.failed.length - out.missing.length - out.uncertain.length - out.unsent.length),
      }
      const place = run.place
      const moved = place !== null && accountRef.current !== null && accountRef.current.selectedAccountId !== place.id
      notifyToast(moved && place.name ? bulkStoppedElsewhereMessage(place.name, counts) : bulkStoppedMessage(counts), { tone: 'info' })
    }
    return out
  }

  return {
    busy,
    blocked: busy || loading || !allowed,
    scopeKey: key,
    blockedReason: loading ? BULK_LOADING_REASON : undefined,
    targets: effective,
    verify: (fixedIds, options = {}) => {
      const rows = effective(options.applies)
      const ids = rows.map(idOf)
      const versionsMatch = !options.versions || !options.versionOf || rows.every(row => options.versions!.get(idOf(row)) === options.versionOf!(row))
      return { same: sameIds(fixedIds, ids) && versionsMatch, ids, rows }
    },
    each: async (ids, write, options = {}) => {
      const started = start()
      if (!started) return null
      const { current, run } = started
      const out: BulkOutcome<T> = { succeeded: [], failed: [], missing: [], unsent: [], uncertain: [], interrupted: options.since !== undefined && options.since !== run.scope }
      if (out.interrupted) { finish(run, ids, out, options.ownStopNotice); return out }
      const listed = (id: string) => effective(options.applies).find(row => idOf(row) === id)
      let done = 0
      try {
        for (const id of ids) {
          if (state.current.loading) await settle(current)
          if (!current()) { out.interrupted = true; break }
          const row = listed(id)
          if (!row) { out.missing.push(id); options.onProgress?.(++done); continue }
          /* 画面が印を別の失敗に包んで投げ直しても、消えたと分かった行は「一覧にありません」、確かめで止めた行は「していません」に数える。 */
          let gone = false
          let stopped = false
          const ensureCurrent = () => {
            if (!current()) { stopped = true; throw new BulkRunStopped() }
            if (!listed(id)) { gone = true; throw new BulkItemMissing() }
          }
          try {
            await write(row, { ensureCurrent })
            out.succeeded.push(row)
          } catch (cause) {
            if (cause instanceof BulkItemMissing || gone) out.missing.push(id)
            /* 書く前の確かめで止めた行は送っていない。送った後に止まって失敗した行は、結果が分からない。 */
            else if (cause instanceof BulkRunStopped || stopped) { out.interrupted = true; break }
            else if (!current()) { out.uncertain.push(id); out.interrupted = true; break }
            else {
              out.failed.push({ row, cause })
              if (options.stopOnFailure) { out.unsent = ids.slice(ids.indexOf(id) + 1); options.onProgress?.(++done); break }
            }
          }
          options.onProgress?.(++done)
        }
        if (!current()) out.interrupted = true
      } finally {
        finish(run, ids, out, options.ownStopNotice)
      }
      return out
    },
    batch: async (ids, write, options = {}) => {
      const started = start()
      if (!started) return null
      const { current, run } = started
      const out: BulkOutcome<T> = { succeeded: [], failed: [], missing: [], unsent: [], uncertain: [], interrupted: options.since !== undefined && options.since !== run.scope }
      if (out.interrupted) { finish(run, ids, out, options.ownStopNotice); return out }
      try {
        if (state.current.loading) await settle(current)
        if (!current()) { out.interrupted = true; return out }
        const rows: T[] = []
        for (const id of ids) {
          const row = effective(options.applies).find(item => idOf(item) === id)
          if (row) rows.push(row); else out.missing.push(id)
        }
        if (rows.length === 0) return out
        let stopped = false
        const ensureCurrent = () => { if (!current()) { stopped = true; throw new BulkRunStopped() } }
        try {
          await write(rows, { ensureCurrent })
          out.succeeded.push(...rows)
        } catch (cause) {
          if (cause instanceof BulkRunStopped || stopped) out.interrupted = true
          else if (!current()) { out.uncertain.push(...rows.map(idOf)); out.interrupted = true }
          else out.failed.push(...rows.map(row => ({ row, cause })))
        }
        if (!current()) out.interrupted = true
      } finally {
        finish(run, ids, out, options.ownStopNotice)
      }
      return out
    },
  } as BulkRunner<T>
}

/*
 * お金に関わるまとめての操作だけは、お金の変更を1本ずつ入れる決まりのため、この仕組みへの載せ替えを
 * 別の変更に分けている。その間だけ、帯（BulkBar）に渡す印をこの値で出す。使ってよい所は下の名前の
 * 3か所だけ（名前を足すと試験が赤くなる）。載せ替えが済んだら名前ごと消す。
 */
export const MONEY_DEFERRED_SITES = ['delivery-accept', 'conversion-approval', 'affiliator-archive'] as const
export type MoneyDeferredSite = typeof MONEY_DEFERRED_SITES[number]
export function moneyDeferredRunner(site: MoneyDeferredSite): BulkRunnerMark {
  return { site } as unknown as BulkRunnerMark
}
