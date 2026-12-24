'use client'

/*
  はじめにやることの状態・保存・実測だけを置く。表示の部品はここに持たない。
  画面の部品と案内の入れ物が互いを読み合わないよう、どちらもこの層だけを読む。
*/

import { useCallback, useEffect, useRef, useState } from 'react'
import { canManageRole } from '@/lib/staff-role'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { useFirstRun } from '@/v8/onboarding/public/use-first-run/index'
import { doneCount, stepsForStyle, type StepResult, type StyleSetupProgress } from '@/v8/settings/public/getting-started-steps/index'
import { useStyleSetupProgress } from '@/v8/onboarding/public/style-setup-progress/index'
import { useGuideEngine, type GuideControl } from '@/v8/onboarding/public/guide-engine/index'
import { useSharedGuide } from '@/v8/onboarding/public/guide-shared/index'
import type { AccountStyle } from '@line-crm/shared'

export type FirstStepsSummary = {
  steps: Array<{ key: string; ordinal?: string; label: string; href: string | null; link: string; done: boolean; state: StepResult['state']; reason?: string }>
  done: number
  total: number
}

/** 全段の状態を確認できた場合だけ、完了した案内を隠せる。 */
export function isFirstStepsComplete(summary: FirstStepsSummary | null): boolean {
  return Boolean(summary && summary.total > 0 && summary.done === summary.total && summary.steps.length === summary.total && summary.steps.every(step => step.state === 'done'))
}

/** 確認中や取得失敗を、完了によるカード非表示より優先する。 */
export function shouldKeepFirstStepsVisible(start: { status: string; error: unknown }, setup: { status: string; error: unknown }): boolean {
  return start.status !== 'ready' || setup.status === 'loading' || Boolean(start.error || setup.error)
}

/** ガイドの操作だけを受け取る。完了判定は持たず、はじめにやることの実測に従う。 */
export type FirstStepsGuide = GuideControl

/** 設定画面と同じ状態・権限・行き先を使い、別の完了条件を持たない。 */
export function summarizeFirstSteps(steps: ReadonlyArray<StepResult>, style: AccountStyle | null = null, progress?: StyleSetupProgress): FirstStepsSummary {
  const displaySteps = stepsForStyle(steps, style, progress)
  /* 行の操作名は Pen v04 どおり「開く」1つに揃える。最終確認だけ「確かめる」。 */
  return { steps: displaySteps.map((step) => ({ key: step.key, ordinal: step.ordinal, label: step.title, href: step.action?.href ?? null, link: step.action ? (step.key === 'firstMessage' ? (style === 'restaurant' ? '試す →' : '確かめる →') : step.key === 'precheck' ? '答える →' : '開く →') : step.blockedReason ?? '状態を確認する', done: step.state === 'done', state: step.state, reason: step.state === 'unknown' ? step.next : undefined })), done: doneCount(displaySteps), total: displaySteps.length }
}

export function shouldShowFirstSteps(role: string | null, summary: FirstStepsSummary | null): boolean {
  return role !== null && summary !== null
}

export function firstStepsStorageKey(accountId: string): string {
  return `lh:v8:first-steps-folded:${accountId}`
}

/** 前の「閉じる」の印。押した人は畳んだ形で出す。 */
export function firstStepsLegacyDismissedKey(accountId: string): string {
  return `lh:v8:first-steps-dismissed:${accountId}`
}

/** 畳んでいるか。'1' 畳む・'0' 開く。印が無ければ前の「閉じる」、どちらも無ければ入口の既定を見る。 */
export function readFirstStepsFolded(accountId: string | null, defaultFolded = false): boolean {
  if (!accountId || typeof window === 'undefined') return defaultFolded
  try {
    const saved = window.localStorage.getItem(firstStepsStorageKey(accountId))
    if (saved === '1' || saved === '0') return saved === '1'
    return window.localStorage.getItem(firstStepsLegacyDismissedKey(accountId)) === '1' || defaultFolded
  } catch { return defaultFolded }
}

/** 最初の1通を待っている（友だち追加の時の配信は済み、最初の1通はまだ）。 */
export function waitingForFirstMessage(steps: ReadonlyArray<StepResult>): boolean {
  return steps.find((step) => step.key === 'friendAdd')?.state === 'done' && steps.find((step) => step.key === 'firstMessage')?.state === 'todo'
}

/**
 * 最初の1通が、この画面で見ている間に「まだ」から「済み」に変わったか。
 * 開いた時にもう済みだった人・別のアカウントへ移った直後は数えない（後から来た人には出さない）。
 */
export function useFirstMessageArrived(accountId: string | null, steps: ReadonlyArray<StepResult>, ready: boolean) {
  const seen = useRef<{ accountId: string | null; state: StepResult['state'] | null }>({ accountId: null, state: null })
  const [arrived, setArrived] = useState(false)
  useEffect(() => {
    if (!ready) return
    const state = steps.find((step) => step.key === 'firstMessage')?.state ?? null
    const before = seen.current
    seen.current = { accountId, state }
    if (before.accountId === accountId && before.state === 'todo' && state === 'done') setArrived(true)
  }, [accountId, steps, ready])
  useEffect(() => { setArrived(false) }, [accountId])
  return { arrived, dismiss: useCallback(() => setArrived(false), []) }
}

/**
 * 閲覧のみの人ははじめの設定の進み具合を読めない（サーバーが権限なしで断る）。
 * 読みに行かず、断られた時と同じ「権限がありません」の形で返す。
 */
const READ_ONLY_SETUP_ERROR = Object.freeze({ status: 403, message: '閲覧のみの権限でははじめの設定の進み具合を読めません' })

/**
 * はじめにやることの状態と案内。
 * - `storedMaxAgeMs`：同じタブで新しく読んだ結果をこの長さまで使い回し、開いた時の読み込みを省く（札だけを出す画面向け）。
 * - `defaultFolded`：保存した開閉がない入口で、最初に畳むか（既定は開く）。
 * - `progressOnlyWhenShown`：はじめの設定を閉じている人には、業種の設定（札の数のための実測）を読まない。
 */
export function useFirstSteps(accountId: string | null, role: string | null, options: { qrOpen?: boolean; style?: AccountStyle | null; storeId?: string | null; enabled?: boolean; watchFirstMessage?: boolean; watchWaiting?: boolean; cacheScope?: string; storedMaxAgeMs?: number; progressOnlyWhenShown?: boolean; defaultFolded?: boolean } = {}) {
  const readOnly = role === 'viewer'
  const enabled = options.enabled !== false && Boolean(accountId) && role !== null && !readOnly
  const defaultFolded = options.defaultFolded ?? false
  const [folded, setFolded] = useState(defaultFolded)
  const [waiting, setWaiting] = useState(false)
  const shared = useSharedGuide()
  const sharedSetup = accountId && shared?.setup?.accountId === accountId ? shared.setup : undefined
  const ownWatch = canManageRole(role) && (Boolean(options.qrOpen) || Boolean(options.watchFirstMessage) || waiting)
  const watchId = useRef(Symbol('setup-watch'))
  useEffect(() => {
    if (!sharedSetup) return
    const id = watchId.current
    sharedSetup.setWatch(id, ownWatch)
    return () => sharedSetup.setWatch(id, false)
  }, [sharedSetup?.setWatch, ownWatch])
  const ownRun = useFirstRun(accountId, enabled && !sharedSetup, ownWatch, options.cacheScope, options.storedMaxAgeMs)
  const style = options.style === undefined ? 'standard' : options.style
  const progressWanted = !options.progressOnlyWhenShown || ownRun.dismissed !== true
  const ownProgress = useStyleSetupProgress(accountId, style, enabled && !sharedSetup && progressWanted, options.storeId, options.cacheScope, options.storedMaxAgeMs)
  const state = sharedSetup?.run ?? ownRun
  const progress = sharedSetup?.progress ?? ownProgress
  const displaySteps = stepsForStyle(state.steps, style, progress.progress)
  const summary = state.status === 'ready' && style && progress.status !== 'loading' && progress.status !== 'idle' ? summarizeFirstSteps(state.steps, style, progress.progress) : null
  /* 待つ帯（はじめにやること）が開いて見えている間だけ、最初の1通を待って読み直す。 */
  const visibleWaiting = options.watchWaiting !== false && canManageRole(role) && state.status === 'ready' && !folded && waitingForFirstMessage(state.steps)
  useEffect(() => { setWaiting(visibleWaiting) }, [visibleWaiting])
  const done = useFirstMessageArrived(accountId, state.steps, state.status === 'ready')
  /*
    ガイドの持ち主は全画面で1つ（GuideHost）。貸してもらえる時はそれを使い、
    同じ状態を2つの持ち主がサーバーへ書かないように自前の持ち主は動かさない。
  */
  const ownGuide = useGuideEngine(shared || !canManageRole(role) ? null : accountId, canManageRole(role) ? summary : null, style === 'restaurant', readStaffIdentity()?.id, style !== 'standard')
  const guide = shared?.guide ?? ownGuide
  useEffect(() => { setFolded(readFirstStepsFolded(accountId, defaultFolded)) }, [accountId, defaultFolded])
  const toggle = useCallback(() => {
    setFolded((current) => {
      const next = !current
      if (accountId) {
        try { window.localStorage.setItem(firstStepsStorageKey(accountId), next ? '1' : '0') } catch { /* 覚えられなくても今は畳む・開く */ }
      }
      return next
    })
  }, [accountId])
  return {
    status: readOnly && accountId ? 'error' as const : !enabled ? 'idle' as const : state.status === 'loading' || progress.status === 'loading' ? 'loading' as const : state.status,
    summary: !readOnly && shouldShowFirstSteps(role, summary) ? summary : null, folded, toggle, error: readOnly && accountId ? READ_ONLY_SETUP_ERROR : state.error, reload: () => { state.reload(); progress.reload() },
    refresh: () => { state.refresh(); (progress.refresh ?? progress.reload)() },
    markStale: () => { state.markStale?.(); progress.markStale?.() },
    invalidate: () => { state.invalidate(); progress.invalidate() },
    runState: state, styleProgress: progress, steps: displaySteps, progress: progress.progress, dismissed: state.dismissed, firstRun: state.firstRun, starter: state.starter, watchExpired: state.watchExpired, rewatch: state.rewatch,
    arrived: canManageRole(role) && done.arrived, dismissArrived: done.dismiss, guide,
  }
}

/** 次にやる 1 つ。まだで、行き先があり権限で止められていないうちの最初の段。 */
export function nextFirstStepKey(
  summary: FirstStepsSummary,
  isBlocked?: (step: FirstStepsSummary['steps'][number]) => boolean,
): string | null {
  return summary.steps.find((step) => !step.done && step.href && step.state !== 'forbidden' && !isBlocked?.(step))?.key ?? null
}
