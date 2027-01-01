'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { isHqShellPath } from '@/lib/menu'
import { useSharedGuide } from '@/v8/onboarding/public/guide-shared/index'
import { moreGuideSummary } from '@/v8/onboarding/public/more-guide/index'
import styles from './setup-chip.module.css'

/*
  上の帯の「はじめの設定 N/M」の札（店の画面ならどこでも同じ動き。統括の画面には出さない）。
  承認済み Pen 枠 02 (C5i3rw) の札 IJocF は薄い主色の丸い地、文字 XzDt5 は主色の太字。
  - ガイドの案内中：押せない札（いまの手順は重ね表示が案内する）
  - 押せる札は「はじめの設定」へ移る。ホームのポップアップは開き直さない
  - 一時停止中も「はじめの設定」へ移り、そこで同じ手順からガイドを再開する
  - 保存の後の読み直し中：前の数を出さず「確認中」。読み直しに失敗したら、押すともう一度読み込む札
    一時停止中は、確認中・失敗の間も再開のボタンのまま。失敗の時は読み直し、成功してから再開する
    （もう一度失敗したら再開せず「読み込めません」のまま。待っている間にもう一度押しても重ねない）
*/

type RefreshState = 'refreshing' | 'failed' | null

/**
 * 失敗の札から再開を頼まれた時、読み直しの成功を待ってから再開する。
 * 頼んだ → 読み直し中を見た → 成功（読み直しの状態が消えた）で再開、もう一度失敗なら取りやめる。
 */
function useResumeAfterRetry(state: RefreshState, accountId: string | null, resume: (() => void) | undefined, paused: boolean) {
  const pending = useRef<{ accountId: string | null; seenRefreshing: boolean } | null>(null)
  const resumeRef = useRef(resume)
  resumeRef.current = resume
  useEffect(() => {
    const request = pending.current
    if (!request) return
    if (request.accountId !== accountId || !paused) { pending.current = null; return }
    if (state === 'refreshing') { request.seenRefreshing = true; return }
    if (!request.seenRefreshing) return
    pending.current = null
    if (state === null) resumeRef.current?.()
  }, [state, accountId, paused])
  return {
    request: () => { pending.current = { accountId, seenRefreshing: false } },
    /** 失敗の札から始めた読み直しを待っている最中か（二度押しで再開・読み直しを重ねない）。 */
    waiting: () => pending.current !== null && pending.current.accountId === accountId,
  }
}

export function SetupChip() {
  const shared = useSharedGuide()
  const pathname = usePathname()
  const summary = shared?.summary
  const guide = shared?.guide
  const accountId = shared?.setup?.accountId ?? null
  const resumeAfterRetry = useResumeAfterRetry(shared?.refresh?.state ?? null, accountId, guide?.resume, guide?.phase === 'paused')
  /*
    統括の画面は店をまたぐ所。選択中の店（保存値から戻ることがある）の札を出すと、押した先が
    その店の「はじめの設定」になってしまうので、どの状態でも出さない。店の画面へ戻ればまた出る。
  */
  if (isHqShellPath(pathname)) return null
  const previous = shared?.previousCount
  if (!summary && previous) {
    /* 最初の答えを待つ間だけ、同じ本人・同じ店の前回の数を出す。 */
    const text = `はじめの設定 ${previous.done}/${previous.total}`
    return <Link href="/getting-started" prefetch={false} className={styles.chip} data-setup-chip="previous" aria-busy="true"
      aria-label={`${text}。前回の数です。最新を確認しています。はじめの設定を開く`}>{text}</Link>
  }
  if (!summary || summary.total === 0) return null
  if (summary.done >= summary.total) {
    /* はじめにやることが全部済んだ飲食店は「もっと使いこなす N/M」（A08）。押すとダッシュボードのカードへ。全部済んだら出さない。 */
    const more = shared?.style === 'restaurant' ? moreGuideSummary(shared.setup?.progress.progress?.moreGuide) : null
    if (!more) return null
    const text = `もっと使いこなす ${more.done}/${more.total}`
    return <Link href="/#more-guide" className={styles.chip} data-setup-chip="more" aria-label={`${text}。ダッシュボードで開く`}>{text}</Link>
  }
  if (shared?.dismissed !== false) return null
  const label = 'はじめの設定'
  const refresh = shared?.refresh ?? null
  if (pathname === '/getting-started' && guide?.phase === 'paused' && refresh) {
    const failed = refresh.state === 'failed'
    return <button type="button" className={styles.chip} data-setup-chip={failed ? 'failed' : 'refreshing'} aria-busy={failed ? undefined : true}
      onClick={() => {
        if (resumeAfterRetry.waiting()) return
        if (failed) { resumeAfterRetry.request(); refresh.retry() } else guide.resume()
      }}
      aria-label={failed ? `${label}の進み具合を読み込めませんでした。読み直してガイドを再開する` : `${label}の進み具合を確認しています。ガイドを再開する`}>
      {failed ? `${label} 読み込めません` : `${label} 確認中…`}
    </button>
  }
  if (shared?.refresh?.state === 'refreshing') {
    return <span className={styles.chip} data-setup-chip="refreshing" role="status" aria-busy="true" aria-label={`${label}の進み具合を確認しています`}>{`${label} 確認中…`}</span>
  }
  if (shared?.refresh?.state === 'failed') {
    return <button type="button" className={styles.chip} onClick={shared.refresh.retry} data-setup-chip="failed"
      aria-label={`${label}の進み具合を読み込めませんでした。もう一度読み込む`}>{`${label} 読み込めません`}</button>
  }
  const count = `${label} ${summary.done}/${summary.total}`
  if (guide?.phase === 'active') return <span className={styles.chip} data-setup-chip="active">{count}</span>
  const paused = guide?.phase === 'paused'
  if (paused && pathname === '/getting-started') {
    return <button type="button" className={styles.chip} onClick={guide.resume} data-setup-chip="open" aria-label={`${count}。ガイドを再開する`}>{count}</button>
  }
  return (
    <Link
      href="/getting-started"
      prefetch={false}
      className={styles.chip}
      data-setup-chip="open"
      aria-label={`${count}。${label}を開く`}
    >
      {count}
    </Link>
  )
}
