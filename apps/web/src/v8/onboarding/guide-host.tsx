'use client'

import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { useOptionalAccount } from '@/contexts/account-context'
import { useAccountStyle } from '@/hooks/use-account-style'
import { canManageRole, useStaffRole } from '@/lib/staff-role'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { isLineAccountEntryReady, resolveLineAccountEntry, subscribeLineAccountEntry } from '@/lib/line-account-entry'
import { isAccountIndependentRoute } from '@/lib/store-route-guard'
import { useFirstSteps } from '@/v8/dashboard/public/first-steps-model/index'
import { GUIDE_ENGINE_EVENT, readGuideEngineState } from './guide-engine'
import { GuideOverlay } from './guide-overlay'
import type { GuideSetupComplete as GuideSetupCompleteType } from './guide-last-step'
import type { GuideFirstMessage as GuideFirstMessageType } from './guide-first-message'
import type { GuideBookingTrial as GuideBookingTrialType } from './guide-booking-trial'
import type { GuideMenuPicker as GuideMenuPickerType } from './guide-menu-picker'
import type { GuidePrecheck as GuidePrecheckType } from './guide-precheck'
import type { GuidePublishMenu as GuidePublishMenuType } from './guide-publish-menu'
import { deferredGuideWindow } from './guide-window-slot'
import { BOOKING_SITES_SAVED_SIGNAL, guideProcedure, MANUAL_HOURS_PROCEDURE } from './guide-script'
import { GuideSharedProvider, type SharedGuide } from './guide-shared'
import { useGuideSignal } from './guide-signal'
import { useSetupMutationRefresh } from './use-setup-mutation-refresh'

/*
  はじめの設定ガイドの入れ物。全画面で1つ。画面側は置かない。
  案内はどの画面でも同じ形で出すため、画面ごとに別の入れ物を作らない。

  案内する手順の対象（卓を作る・メニューを保存する…）は、はじめにやることの画面ではなく
  それぞれの設定画面にあるので、重ね表示はダッシュボードではなくアプリ全体に1つ置く。

  進み具合は全画面で共有する。

  札（はじめの設定 N/M）と途中からの再開はどの画面でも出すので、進み具合はどの画面でも持つ（札そのものは統括の画面では出さない。setup-chip）。
  ただし、ガイドの中身を出す画面（ダッシュボード・はじめの設定・LINEアカウントの一覧）と、
  案内中・最初の1通を待っている間だけは毎回読み直す。それ以外の画面では、同じタブで
  少し前に読んだ値を使い回して開いた時の読み込みを省く。保存した時・タブへ戻った時・店を切り替えた時は今までどおり読み直す。
  はじめの設定を閉じている人には、札の数のための業種の設定は読まない。
*/

/** 札だけを出す画面で、同じタブの前の読み込みを使い回す長さ。 */
export const SETUP_SNAPSHOT_MAX_AGE_MS = 5 * 60_000

/** ガイドの中身（はじめにやること・ポップアップ・手順の確認）を出す画面。 */
export function isGuideDetailScreen(pathname: string): boolean {
  return pathname === '/' || pathname === '/getting-started' || pathname.startsWith('/getting-started/') || pathname === '/accounts'
}

/** 最初の1通を、ダッシュボードの上の窓で受け取る店の使い方。 */
export function opensFirstMessageWindow(style: string | null | undefined): boolean {
  return style === 'restaurant' || style === 'standard'
}

type GuideSetupCompleteSlotProps = ComponentProps<typeof GuideSetupCompleteType> & {
  onFallbackCancel: () => void
  fallbackBusy?: boolean
}

const GuidePrecheck = deferredGuideWindow<ComponentProps<typeof GuidePrecheckType>>(
  () => import('./guide-precheck').then((module) => module.GuidePrecheck),
  (props) => ({
    size: 'large',
    headerIcon: false,
    headerDivider: true,
    showCloseButton: true,
    onCancel: props.onClose,
  }),
)

const GuideMenuPicker = deferredGuideWindow<ComponentProps<typeof GuideMenuPickerType>>(
  () => import('./guide-menu-picker').then((module) => module.GuideMenuPicker),
  (props) => ({
    designLayout: 'stacked-picker',
    designWidth: 860,
    exactDesignWidth: true,
    designMinHeight: 726,
    headerIcon: false,
    showCloseButton: true,
    plainCloseButton: true,
    footerDivider: false,
    onCancel: props.onClose,
  }),
)

const GuideBookingTrial = deferredGuideWindow<ComponentProps<typeof GuideBookingTrialType>>(
  () => import('./guide-booking-trial').then((module) => module.GuideBookingTrial),
  (props) => ({
    size: 'large',
    headerIcon: false,
    showCloseButton: true,
    plainCloseButton: true,
    onCancel: props.onLater,
  }),
)

const GuideFirstMessage = deferredGuideWindow<ComponentProps<typeof GuideFirstMessageType>>(
  () => import('./guide-first-message').then((module) => module.GuideFirstMessage),
  (props) => ({
    designLayout: 'stacked-guided',
    designWidth: 650,
    exactDesignWidth: true,
    designMinHeight: 350,
    headerIcon: false,
    showCloseButton: true,
    plainCloseButton: true,
    footerDivider: false,
    onCancel: props.onLater,
  }),
)

const GuideSetupComplete = deferredGuideWindow<GuideSetupCompleteSlotProps>(
  () =>
    import('./guide-last-step').then((module) => {
      const LoadedSetupComplete = module.GuideSetupComplete
      return function GuideSetupCompleteWindow({
        onFallbackCancel: _onFallbackCancel,
        fallbackBusy: _fallbackBusy,
        ...rest
      }: GuideSetupCompleteSlotProps) {
        return <LoadedSetupComplete {...rest} />
      }
    }),
  (props) => ({
    designLayout: 'stacked-centered',
    designWidth: 560,
    exactDesignWidth: true,
    designMinHeight: 472,
    headerIcon: false,
    footerDivider: false,
    busy: props.fallbackBusy,
    onCancel: props.onFallbackCancel,
  }),
)

const GuidePublishMenu = deferredGuideWindow<ComponentProps<typeof GuidePublishMenuType>>(
  () => import('./guide-publish-menu').then((module) => module.GuidePublishMenu),
  (props) => ({
    designLayout: 'stacked-centered',
    designWidth: 540,
    exactDesignWidth: true,
    headerIcon: false,
    showCloseButton: true,
    plainCloseButton: true,
    footerDivider: false,
    onCancel: props.onLater,
  }),
)

export function GuideHost({ children }: { children: ReactNode }) {
  const account = useOptionalAccount()
  const accountId = account?.selectedAccountId ?? null
  const role = useStaffRole()
  const staffId = readStaffIdentity()?.id
  /**
   * 案内が動いているか。控え（localStorage）を最初の描画から読み、
   * 控えが変わった合図でも見直す（ダッシュボードで「開始」を押した直後もここで気づく）。
   */
  const subscribeGuideState = useCallback((onStoreChange: () => void) => {
    if (typeof window === 'undefined') return () => {}
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ accountId?: string }>).detail
      if (!detail?.accountId || detail.accountId === accountId) onStoreChange()
    }
    window.addEventListener(GUIDE_ENGINE_EVENT, changed)
    return () => window.removeEventListener(GUIDE_ENGINE_EVENT, changed)
  }, [accountId])
  const snapshotKey = useSyncExternalStore(
    subscribeGuideState,
    () => {
      const { phase, stepKey } = readGuideEngineState(accountId, staffId)
      return `${phase}:${stepKey ?? ''}`
    },
    () => '',
  )
  const [phase = 'idle', stepKey = ''] = snapshotKey ? snapshotKey.split(':') : []
  const known = snapshotKey !== ''
  return <GuideSession accountId={accountId} staffId={staffId} role={role} armed={known && (phase === 'active' || phase === 'paused')} active={known && phase === 'active'}
    watchFirstMessage={known && phase === 'active' && stepKey === 'firstMessage'} checkingAccount={known && phase === 'active' && stepKey === 'accounts'} rememberedReady={known}>{children}</GuideSession>
}

function useAccountsGuideEntry(accountId: string | null, scope: string | null, checkingAccount: boolean): boolean {
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null)
  const verified = scope !== null && verifiedScope === scope
  // 一覧を離れるか対象が変わるまで、次の手順へ進むための確認を保つ。
  useEffect(() => { setVerifiedScope(null) }, [scope])
  useEffect(() => {
    if (!scope || !accountId || !checkingAccount || verified) return
    let current = true
    void resolveLineAccountEntry(accountId).then(result => {
      if (current && result.destination === 'dashboard') setVerifiedScope(scope)
    }).catch(() => {})
    return () => { current = false }
  }, [scope, accountId, checkingAccount, verified])
  return verified
}

type GuideReviewSessionState = {
  scope: string
  index: number
  requestedPlace: string | null
  reachedPlace: string | null
  /** 見直しを終えた後、途中のまま残っている通常のガイドを、本人が始めるまで休ませる印。 */
  ended?: boolean
}

const GUIDE_REVIEW_SESSION_KEY = 'lh:v8:guide-review'

let activeGuideReviewState: GuideReviewSessionState | null | undefined
const guideReviewListeners = new Set<() => void>()

function isReloadNavigation(): boolean {
  if (typeof window === 'undefined' || typeof window.performance?.getEntriesByType !== 'function') return false
  const entries = window.performance.getEntriesByType('navigation') as Array<{ type?: string }>
  return entries[0]?.type === 'reload'
}

function hydrateGuideReviewState(): GuideReviewSessionState | null {
  if (activeGuideReviewState !== undefined) return activeGuideReviewState
  if (typeof window === 'undefined') {
    activeGuideReviewState = null
    return null
  }
  try {
    if (isReloadNavigation()) {
      window.sessionStorage.removeItem(GUIDE_REVIEW_SESSION_KEY)
      activeGuideReviewState = null
      return null
    }
    const raw = window.sessionStorage.getItem(GUIDE_REVIEW_SESSION_KEY)
    if (!raw) {
      activeGuideReviewState = null
      return null
    }
    const parsed = JSON.parse(raw) as Partial<GuideReviewSessionState> | null
    if (parsed && typeof parsed.scope === 'string' && typeof parsed.index === 'number') {
      activeGuideReviewState = {
        scope: parsed.scope,
        index: parsed.index,
        requestedPlace: typeof parsed.requestedPlace === 'string' ? parsed.requestedPlace : null,
        reachedPlace: typeof parsed.reachedPlace === 'string' ? parsed.reachedPlace : null,
        ...(parsed.ended === true ? { ended: true } : {}),
      }
      return activeGuideReviewState
    }
  } catch {
    // sessionStorage unavailable
  }
  activeGuideReviewState = null
  return null
}

function readGuideReviewState(): GuideReviewSessionState | null {
  return hydrateGuideReviewState()
}

function writeGuideReviewState(next: GuideReviewSessionState | null): void {
  activeGuideReviewState = next
  if (typeof window !== 'undefined') {
    try {
      if (next === null) window.sessionStorage.removeItem(GUIDE_REVIEW_SESSION_KEY)
      else window.sessionStorage.setItem(GUIDE_REVIEW_SESSION_KEY, JSON.stringify(next))
    } catch {
      // sessionStorage unavailable
    }
  }
  guideReviewListeners.forEach((listener) => listener())
}

function subscribeGuideReviewState(listener: () => void): () => void {
  guideReviewListeners.add(listener)
  return () => {
    guideReviewListeners.delete(listener)
  }
}

export function clearGuideReviewState(): void {
  if (hydrateGuideReviewState() !== null) writeGuideReviewState(null)
  else if (typeof window !== 'undefined') {
    try { window.sessionStorage.removeItem(GUIDE_REVIEW_SESSION_KEY) } catch { /* ignore */ }
  }
}

function matchesGuideLocation(pathname: string, query: Pick<URLSearchParams, 'get'>, href: string): boolean {
  const [path, search] = href.split('#')[0].split('?')
  return pathname === path && Array.from(new URLSearchParams(search)).every(([key, value]) => query.get(key) === value)
}

function resolveReviewStepHref(key: string, href: string | null): string | null {
  if (!href) return null
  if (href.startsWith('/?guide=')) {
    if (key === 'precheck') return '/settings'
    if (key === 'richMenu') return '/rich-menus'
    if (key === 'firstMessage') return '/restaurant-test/reservations'
    return '/'
  }
  return href
}

function defaultTabForReviewPath(path: string): string | null {
  if (path === '/restaurant-test/inventory') return 'stock'
  if (path === '/booking/menus') return 'menus'
  if (path === '/tags') return 'tags'
  return null
}

function matchesReviewLocation(pathname: string, query: Pick<URLSearchParams, 'get'>, href: string): boolean {
  if (
    (href === '/restaurant-test/google?tab=hours' || href === '/settings/google-hours')
    && pathname === '/settings/sns'
    && query.get('source') === 'hours'
  ) {
    return true
  }
  const [path, search] = href.split('#')[0].split('?')
  const params = new URLSearchParams(search)
  if (pathname !== path) return false
  if (!Array.from(params).every(([key, value]) => query.get(key) === value)) return false
  if (!params.has('tab')) {
    const currentTab = query.get('tab')
    if (currentTab && currentTab !== defaultTabForReviewPath(path)) return false
  }
  return true
}

function reviewStepBody(key: string, label: string, sub: string | undefined, href: string | null, scripted: boolean): string {
  if (scripted) {
    if (key === 'hours' && Boolean(href?.startsWith('/restaurant-test/inventory'))) return MANUAL_HOURS_PROCEDURE.body
    const firstProcedure = guideProcedure(key, 1)
    if (firstProcedure) return firstProcedure.body
    if (key === 'accounts') return 'つないでいるLINEアカウントと接続の状態を、この画面で見直せます。'
    if (key === 'precheck') return '事前確認で選んだ答えを、この画面の「事前確認の答え」で見直せます。'
    if (key === 'richMenu') return '公開しているリッチメニューとボタンの設定を、この画面で見直せます。'
    if (key === 'firstMessage') return '予約の入り方や受付の状態を、予約台帳で見直せます。'
  }
  return sub ? `「${sub}」の設定をこの画面で見直せます。` : `「${label}」の設定をこの画面で見直せます。`
}

function GuideSession({ accountId, staffId, role, armed, active, watchFirstMessage, checkingAccount, rememberedReady, children }: {
  accountId: string | null; staffId?: string; role: string | null; armed: boolean; active: boolean; watchFirstMessage: boolean; checkingAccount: boolean; rememberedReady: boolean; children: ReactNode
}) {
  const account = useOptionalAccount()
  const pathname = usePathname()
  /* 閲覧のみの人ははじめの設定を読めない（サーバーが断る）ので読まない。ログインと稼働確認の画面でも読まない。 */
  const setupEligible = Boolean(accountId && role !== null && role !== 'viewer' && pathname !== '/login' && pathname !== '/health')
  const targetAccountId = setupEligible ? accountId : null
  const style = useAccountStyle(targetAccountId)
  const entryReady = useSyncExternalStore(subscribeLineAccountEntry, () => isLineAccountEntryReady(targetAccountId), () => false)
  const setupScopeKey = setupEligible && targetAccountId && staffId ? JSON.stringify([targetAccountId, staffId]) : null
  const verifiedSetupScope = useRef<string | null>(null)
  const verifiedGuideScope = useRef<string | null>(null)
  const [resumedScope, setResumedScope] = useState<string | null>(null)
  if (!setupScopeKey || verifiedSetupScope.current !== setupScopeKey) {
    verifiedSetupScope.current = null
  }
  if (!setupScopeKey || verifiedGuideScope.current !== setupScopeKey) {
    verifiedGuideScope.current = null
  }
  useEffect(() => { setResumedScope(null) }, [setupScopeKey])
  const accountsScope = setupEligible && pathname === '/accounts' && accountId && staffId && canManageRole(role)
    ? JSON.stringify([accountId, staffId]) : null
  const accountsGuideReady = useAccountsGuideEntry(targetAccountId, accountsScope, checkingAccount)
  const alreadyVerifiedSetup = Boolean(setupScopeKey && verifiedSetupScope.current === setupScopeKey)
  const independentScope = setupEligible && rememberedReady && !alreadyVerifiedSetup && pathname !== '/accounts' && isAccountIndependentRoute(pathname) && accountId && staffId
    ? JSON.stringify([accountId, staffId]) : null
  const independentReady = useAccountsGuideEntry(targetAccountId, independentScope, true)
  if (setupScopeKey && (entryReady || accountsGuideReady || independentReady)) {
    verifiedSetupScope.current = setupScopeKey
  }
  if (setupScopeKey && (entryReady || accountsGuideReady)) {
    verifiedGuideScope.current = setupScopeKey
  }
  const reviewRecord = useSyncExternalStore(subscribeGuideReviewState, readGuideReviewState, () => null)
  const reviewState = reviewRecord?.ended ? null : reviewRecord
  const reviewResting = Boolean(setupScopeKey && reviewRecord?.ended && reviewRecord.scope === setupScopeKey)
  const hasVerifiedReview = Boolean(setupScopeKey && reviewState?.scope === setupScopeKey && canManageRole(role))
  const verifiedSetup = Boolean(setupScopeKey && (verifiedSetupScope.current === setupScopeKey || hasVerifiedReview))
  const resumedVerifiedGuide = Boolean(setupScopeKey && verifiedSetup && resumedScope === setupScopeKey)
  const verifiedGuide = Boolean(setupScopeKey && (verifiedGuideScope.current === setupScopeKey || resumedVerifiedGuide || hasVerifiedReview))
  const canLoadSetup = setupEligible && (entryReady || accountsGuideReady || independentReady || verifiedSetup)
  const canOpenGuide = setupEligible && (accountsGuideReady || verifiedGuide || (entryReady && !isAccountIndependentRoute(pathname)))
  const search = useSearchParams()
  const query = search.toString()
  const qrOpen = search.has('qr')
  const requestedStep = pathname === '/' ? search.get('guide') : null
  const entryStep = requestedStep === 'richMenu' || requestedStep === 'firstMessage' || requestedStep === 'precheck' ? requestedStep : null
  const watchers = useRef(new Set<symbol>())
  const [sharedWatch, setSharedWatch] = useState(false)
  const [menuChosenFor, setMenuChosenFor] = useState<string | null>(null)
  const [publishedFor, setPublishedFor] = useState<string | null>(null)
  const [completeFallbackClosedFor, setCompleteFallbackClosedFor] = useState<string | null>(null)
  const [completeFallbackClosingFor, setCompleteFallbackClosingFor] = useState<string | null>(null)
  const completeFallbackClosingRef = useRef<string | null>(null)
  const setWatch = useCallback((id: symbol, enabled: boolean) => { if (enabled) watchers.current.add(id); else watchers.current.delete(id); setSharedWatch(watchers.current.size > 0) }, [])
  const cacheScope = JSON.stringify([staffId, role])
  const needsFreshSetup = isGuideDetailScreen(pathname) || active || watchFirstMessage || sharedWatch || entryStep !== null
  const first = useFirstSteps(targetAccountId, role, {
    style: style.data?.style ?? null, enabled: canLoadSetup, watchWaiting: false, watchFirstMessage: watchFirstMessage || sharedWatch, cacheScope,
    storedMaxAgeMs: needsFreshSetup ? 0 : SETUP_SNAPSHOT_MAX_AGE_MS, progressOnlyWhenShown: !needsFreshSetup && !armed && reviewState === null,
  })
  const retained = useRef<{ scope: string; summary: typeof first.summary; dismissed: boolean | null; style: typeof style.data extends infer T ? T extends { style: infer S } ? S : null : null }>({ scope: '', summary: null, dismissed: null, style: null })
  const retainedScope = JSON.stringify([targetAccountId, staffId, role])
  if (!setupEligible || retained.current.scope !== retainedScope || first.status === 'error' || style.status === 'error') {
    retained.current = { scope: retainedScope, summary: setupEligible ? first.summary : null, dismissed: setupEligible ? first.dismissed ?? null : null, style: setupEligible ? style.data?.style ?? null : null }
  } else {
    if (first.summary) retained.current.summary = first.summary
    if (first.dismissed !== null && first.dismissed !== undefined) retained.current.dismissed = first.dismissed
    if (style.data?.style) retained.current.style = style.data.style
  }
  const guide = first.guide
  const summary = canLoadSetup ? first.summary ?? retained.current.summary : null
  const dismissed = canLoadSetup ? first.dismissed ?? retained.current.dismissed : null
  /*
    保存の後は、読み直しが終わるまで札に前の数を出さない。読み直しに失敗したら失敗の形にする。
    （保存の合図を受けた時に markStale が「読み直し中」にし、成功で消え、失敗で「失敗」になる。）
  */
  const runRefresh = first.runState?.revalidationStatus
  const progressRefresh = first.styleProgress?.revalidationStatus
  const refreshState = !canLoadSetup ? null
    : runRefresh === 'error' || progressRefresh === 'error' ? 'failed' as const
    : runRefresh === 'loading' || progressRefresh === 'loading' ? 'refreshing' as const : null
  /* 読み直しの操作は描画ごとに作り直されるので、最新のものを持っておき、札へは状態が変わった時だけ渡し直す。 */
  const setupActions = useRef(first)
  setupActions.current = first
  const refresh = useMemo(() => refreshState ? { state: refreshState, retry: () => { setupActions.current.markStale(); setupActions.current.refresh() } } : null, [refreshState])
  /* 本人が通常のガイドを始める・続ける時だけ、見直しの後の休みを解く。 */
  const wakeGuide = useCallback(() => { if (readGuideReviewState()?.ended) clearGuideReviewState() }, [])
  const resumeGuide = useCallback(() => {
    wakeGuide()
    if (setupScopeKey) setResumedScope(setupScopeKey)
    setupActions.current.guide.resume()
  }, [setupScopeKey, wakeGuide])
  const currentStyle = style.data?.style ?? retained.current.style
  const scripted = currentStyle === 'restaurant'
  const allStepsDone = Boolean(summary?.total && summary.done === summary.total)
  const reviewSteps = useMemo(() => {
    if (!summary?.steps?.length) return []
    const items: Array<{ key: string; title: string; body: string; href: string }> = []
    for (const item of summary.steps) {
      const resolvedHref = resolveReviewStepHref(item.key, item.href)
      if (!resolvedHref) continue
      const detail = first.steps?.find((candidate) => candidate.key === item.key)
      const title = detail?.title ?? item.label
      items.push({
        key: item.key,
        title,
        body: reviewStepBody(item.key, title, detail?.sub, item.href, scripted),
        href: resolvedHref,
      })
    }
    return items
  }, [first.steps, scripted, summary])
  const activeReviewScope = hasVerifiedReview
  const reviewing = activeReviewScope && allStepsDone && reviewSteps.length > 0
  const endReview = useCallback(() => {
    clearGuideReviewState()
  }, [])
  /* 見る人が終えた時。通常のガイドが途中のままなら、保存した進み具合は変えずに休ませておく。 */
  const guidePhase = guide.phase
  const finishReview = useCallback(() => {
    const current = readGuideReviewState()
    if (current && !current.ended && guidePhase === 'active') writeGuideReviewState({ ...current, ended: true })
    else clearGuideReviewState()
  }, [guidePhase])
  useEffect(() => {
    if (reviewResting && (guidePhase !== 'active' || (summary !== null && !allStepsDone))) endReview()
  }, [allStepsDone, endReview, guidePhase, reviewResting, summary])
  useEffect(() => {
    if (reviewState === null) return
    if (role !== null && !activeReviewScope) {
      endReview()
      return
    }
    if (summary !== null && (!allStepsDone || reviewSteps.length === 0)) {
      endReview()
    }
  }, [activeReviewScope, allStepsDone, endReview, reviewState, reviewSteps.length, role, summary])
  const startReview = useCallback(() => {
    if (!setupScopeKey || !canManageRole(role) || !allStepsDone || reviewSteps.length === 0) return
    setResumedScope(setupScopeKey)
    writeGuideReviewState({
      scope: setupScopeKey,
      index: 0,
      requestedPlace: null,
      reachedPlace: null,
    })
  }, [allStepsDone, reviewSteps.length, role, setupScopeKey])
  const sharedGuide = useMemo(() => {
    const { restart, startAt } = guide
    return {
      ...guide, resume: resumeGuide, reviewing, startReview,
      start: () => { wakeGuide(); guide.start() },
      ...(restart ? { restart: () => { wakeGuide(); restart() } } : {}),
      ...(startAt ? { startAt: (stepKey: string) => { wakeGuide(); startAt(stepKey) } } : {}),
    }
  }, [guide, resumeGuide, reviewing, startReview, wakeGuide])
  /* 読まない人には進み具合を貸さない（画面側が自分で持つ形に戻る）。 */
  const shared = useMemo<SharedGuide>(() => ({
    guide: sharedGuide, summary, style: currentStyle, dismissed, refresh,
    ...(setupEligible ? { setup: { accountId, run: first.runState, progress: first.styleProgress, setWatch } } : {}),
  }), [sharedGuide, summary, currentStyle, dismissed, refresh, setupEligible, first.runState, first.styleProgress, accountId, setWatch])

  const index = summary?.steps.findIndex(step => step.key === guide.stepKey) ?? -1
  const step = index >= 0 ? summary?.steps[index] ?? null : null
  /** 9項目の済みは実データ計測の値のまま渡す（ガイドで済みにしない）。 */
  const segments = useMemo(() => summary?.steps.map(item => item.done) ?? [], [summary])

  const firstMessageWindow = opensFirstMessageWindow(currentStyle)
  /* 営業時間を手で入れる店（A04）は、段の行き先が予約枠・休業日の「営業時間」。手順はその1つだけ。 */
  const manualHours = scripted && step?.key === 'hours' && Boolean(step.href?.startsWith('/restaurant-test/inventory'))
  const procedure = !scripted ? null : manualHours ? MANUAL_HOURS_PROCEDURE : guideProcedure(guide.stepKey, guide.procedureIndex)
  const next = summary?.steps.slice(index + 1).find(item => !item.done && item.href)
  /* 見直しの間と終えた後は、途中のまま残っている通常のガイドを休ませる（画面の移動・手順の進み・一時停止を起こさない）。 */
  const guideResting = hasVerifiedReview || reviewResting
  const guideRunning = guide.phase === 'active' && !guideResting
  const advance = guide.advanceProcedure
  const pause = guide.pause

  /*
    段や手順が変わったら、その手順の対象がある画面へ実際に移る。
    移らないと重ね表示の対象がその画面に無く、案内が消えて先へ進めない。
    始めた直後も同じ。「続きから」は最初の未完了の段の手順1なので、
    ダッシュボードで始めたらその手順の画面まで連れていく。
    連れていかないと、ダッシュボードには対象が無いので案内が1.5秒で自動停止してしまう。
    台本が画面を指定している手順も同じ扱い。
  */
  const router = useRouter()
  const requestedPlace = useRef<string | null>(null)
  const reachedPlace = useRef<string | null>(null)
  const handledEntry = useRef<string | null>(null)
  useEffect(() => {
    if (!entryStep) { handledEntry.current = null; return }
    if (!canOpenGuide || guide.loading || !scripted || !accountId || !guide.startAt || !summary) return
    const target = summary.steps.find(item => item.key === entryStep && item.href)
    const entry = `${accountId}:${entryStep}`
    if (!target || handledEntry.current === entry) return
    handledEntry.current = entry
    wakeGuide()
    if (guide.stepKey === entryStep && guide.phase === 'paused') guide.resume()
    else if (guide.stepKey !== entryStep || guide.phase !== 'active') guide.startAt(entryStep)
    const next = new URLSearchParams(query)
    next.delete('guide')
    if (entryStep === 'firstMessage') next.delete('qr')
    router.replace(next.size ? `/?${next}` : '/')
  }, [accountId, canOpenGuide, entryStep, guide, query, router, scripted, summary, wakeGuide])
  const stepHref = step?.href ?? null
  const procedureHref = procedure?.href ?? null
  /** この手順の対象がある画面。手順の指定が無ければ段の行き先。 */
  const firstMessageStep = firstMessageWindow && step?.key === 'firstMessage'
  const menuPickerStep = scripted && step?.key === 'richMenu'
  /** ②事前確認はダッシュボードの上の窓で答える（A01）。 */
  const precheckStep = scripted && step?.key === 'precheck'
  const targetHref = firstMessageStep || menuPickerStep || precheckStep ? '/' : procedureHref ?? stepHref
  /* 型を選んで下書きができたら、そのまま公開を案内する（A02）。保存の直後は、数え直しを待たずに切り替える。 */
  const menuChosen = menuChosenFor === accountId
  const menuDraft = first.progress?.richMenuDraft === true
  const publishedHere = publishedFor === accountId
  const needsPublishReview = scripted && step?.key === 'richMenu' && (step.done || menuChosen || menuDraft || publishedHere) && guideRunning
  const inPublishReview = needsPublishReview && pathname.startsWith('/rich-menus')
  const onTargetScreen = inPublishReview || !targetHref || matchesGuideLocation(pathname, search, targetHref)
  const place = `${accountId}:${guide.stepKey}:${guide.procedureIndex}`
  const leavingGuideScreen = !onTargetScreen && reachedPlace.current === place
  useEffect(() => {
    if (!canOpenGuide || guide.loading || !guideRunning) {
      requestedPlace.current = null
      reachedPlace.current = null
      return
    }
    if (entryStep || !guide.stepKey || !targetHref) return
    if (onTargetScreen) {
      reachedPlace.current = place
      return
    }
    if (reachedPlace.current === place || requestedPlace.current === place) return
    requestedPlace.current = place
    if (menuPickerStep && pathname === '/getting-started/rich-menu') router.replace(targetHref)
    else router.push(targetHref)
  }, [canOpenGuide, entryStep, guide.loading, guideRunning, guide.stepKey, menuPickerStep, pathname, place, targetHref, onTargetScreen, router])

  /* 店舗設定の完了は保存の合図で再取得し、実測を確認してから進める。 */
  const procedureSignal = procedure?.anchor
  const followupCanConfirm = guide.stepKey === 'followup' && (guide.procedureIndex === 2 || guide.procedureIndex === 3)
  useGuideSignal(
    (procedure?.trigger === 'event' || procedure?.trigger === 'valid') && procedureSignal !== 'followup.confirm' ? procedureSignal ?? null : null,
    canOpenGuide && guideRunning,
    () => {
      /* 手で入れる営業時間は保存が最後の手順。Google 用の残りの手順を飛ばして次の段へ進む。 */
      if (manualHours) advance(true)
      else if (procedureSignal !== 'reception.save' && procedureSignal !== 'menu.save' && procedureSignal !== 'followup.save') advance()
    },
    procedureSignal === 'followup.start' ? accountId ?? undefined : undefined,
  )
  const refreshNow = useSetupMutationRefresh(accountId, first.refresh, pathname, first.markStale)
  useGuideSignal('followup.confirm', Boolean(canOpenGuide && accountId && followupCanConfirm && guideRunning),
    () => advance(false, 4), accountId ?? undefined)
  useGuideSignal('accounts.connection', accountsGuideReady && Boolean(accountId), refreshNow, accountId ?? undefined)
  /* A06：［完了して次へ］の印を保存できたら実測を読み直す（済みになると次の段へ移る）。 */
  useGuideSignal(BOOKING_SITES_SAVED_SIGNAL, Boolean(canOpenGuide && accountId && guide.stepKey === 'bookingSites' && guideRunning), refreshNow, accountId ?? undefined)
  /* A06：取り込みアドレスを発行済みの店は、手順1（発行）をとばして手順2から案内する。 */
  const bookingSitesIssued = scripted && guideRunning && guide.stepKey === 'bookingSites' && guide.procedureIndex === 1
    && first.progress?.bookingSitesAddress === true
  useEffect(() => { if (bookingSitesIssued) advance() }, [bookingSitesIssued, advance])
  useGuideSignal('reception.menuPublished', Boolean(accountId && inPublishReview), advance, accountId ?? undefined)
  /* 公開している店には確認の窓を出さない。型を選んだ直後と、この窓で公開した直後は窓を残す。 */
  const alreadyPublished = step?.done === true && !menuChosen && !publishedHere
  const skipPublishPrompt = !reviewing && canOpenGuide && needsPublishReview && !inPublishReview && onTargetScreen && alreadyPublished
  useEffect(() => { if (skipPublishPrompt) advance() }, [skipPublishPrompt, advance])
  const offerPublishing = !reviewing && canOpenGuide && needsPublishReview && !inPublishReview && onTargetScreen && !alreadyPublished
  const reviewingTables = guide.stepKey === 'attributes' && guide.procedureIndex === 3
  const reviewingHours = guide.stepKey === 'hours'
  useEffect(() => {
    if (!allStepsDone) setCompleteFallbackClosedFor(null)
  }, [allStepsDone, accountId])
  const acknowledgeComplete = useCallback(async () => {
    const saved = await guide.complete?.()
    if (saved) first.dismissArrived()
    return saved === true
  }, [guide, first])
  const closeCompleteFallback = useCallback(() => {
    if (!accountId || completeFallbackClosingRef.current === accountId) return
    const targetAccount = accountId
    completeFallbackClosingRef.current = targetAccount
    setCompleteFallbackClosingFor(targetAccount)
    void acknowledgeComplete()
      .then(
        (saved) => { if (!saved) setCompleteFallbackClosedFor(targetAccount) },
        () => { setCompleteFallbackClosedFor(targetAccount) },
      )
      .finally(() => {
        if (completeFallbackClosingRef.current === targetAccount) {
          completeFallbackClosingRef.current = null
        }
        setCompleteFallbackClosingFor((current) => (current === targetAccount ? null : current))
      })
  }, [accountId, acknowledgeComplete])
  const showComplete = !guideResting && canOpenGuide && scripted && !guide.loading && guide.phase !== 'done' && allStepsDone &&
    completeFallbackClosedFor !== accountId &&
    (first.arrived || guide.phase === 'active' || guide.phase === 'paused') && !offerPublishing && !skipPublishPrompt && !reviewingTables && !reviewingHours && !menuPickerStep && !precheckStep
  const showReceive = !reviewing && canOpenGuide && firstMessageStep && accountId && !step.done && guideRunning && pathname === '/' && !qrOpen
  const showMenuPicker = !reviewing && canOpenGuide && menuPickerStep && !needsPublishReview && guideRunning && pathname === '/' &&
    accountId && style.data?.styleSelected && !style.stale
  const showPrecheck = !reviewing && canOpenGuide && precheckStep && guideRunning && pathname === '/' && accountId
  const reviewIndex = reviewing && reviewState ? Math.min(Math.max(reviewState.index, 0), reviewSteps.length - 1) : 0
  const reviewStep = reviewing ? reviewSteps[reviewIndex] ?? null : null
  const reviewTargetHref = reviewStep?.href ?? null
  const onReviewTargetScreen = Boolean(reviewing && reviewTargetHref && matchesReviewLocation(pathname, search, reviewTargetHref))
  const reviewPlace = reviewing && setupScopeKey ? `${setupScopeKey}:${reviewIndex}` : null
  useEffect(() => {
    if (!canOpenGuide || !reviewing || !reviewPlace || !reviewTargetHref) return
    const current = readGuideReviewState()
    if (!current || current.scope !== setupScopeKey) return
    if (onReviewTargetScreen) {
      if (current.reachedPlace !== reviewPlace) {
        writeGuideReviewState({ ...current, reachedPlace: reviewPlace })
      }
      return
    }
    if (current.reachedPlace === reviewPlace) {
      finishReview()
      return
    }
    if (current.requestedPlace === reviewPlace) return
    writeGuideReviewState({ ...current, requestedPlace: reviewPlace })
    router.push(reviewTargetHref)
  }, [canOpenGuide, finishReview, onReviewTargetScreen, reviewPlace, reviewTargetHref, reviewing, router, setupScopeKey])
  const reviewOverlay = useMemo(() => {
    if (!reviewing || !reviewStep || !setupScopeKey) return null
    return {
      index: reviewIndex,
      total: reviewSteps.length,
      title: reviewStep.title,
      body: reviewStep.body,
      onBack: () => {
        if (reviewIndex <= 0) return
        const current = readGuideReviewState()
        if (!current || current.scope !== setupScopeKey) return
        writeGuideReviewState({ ...current, index: reviewIndex - 1 })
      },
      onNext: () => {
        if (reviewIndex >= reviewSteps.length - 1) return
        const current = readGuideReviewState()
        if (!current || current.scope !== setupScopeKey) return
        writeGuideReviewState({ ...current, index: reviewIndex + 1 })
      },
      onEnd: finishReview,
    }
  }, [finishReview, reviewIndex, reviewStep, reviewSteps.length, reviewing, setupScopeKey])
  useEffect(() => {
    if (canOpenGuide && firstMessageStep && guide.phase === 'active' && pathname === '/' && qrOpen && !entryStep) {
      const next = new URLSearchParams(query)
      next.delete('qr')
      router.replace(next.size ? `/?${next}` : '/')
    }
  }, [canOpenGuide, entryStep, firstMessageStep, guide.phase, pathname, qrOpen, query, router])

  const showReviewOverlay = Boolean(canOpenGuide && reviewOverlay && onReviewTargetScreen)

  return (
    <GuideSharedProvider value={shared}>
      {children}
      <GuideOverlay
        active={showReviewOverlay || (!reviewing && canOpenGuide && guideRunning && (onTargetScreen || leavingGuideScreen) && !offerPublishing && !skipPublishPrompt && !showReceive && !showComplete && !showMenuPicker && !showPrecheck)}
        stepKey={showReviewOverlay ? reviewStep?.key ?? null : guide.stepKey}
        stepLabel={showReviewOverlay ? reviewStep?.title ?? null : step?.label ?? null}
        stepOrder={showReviewOverlay ? reviewIndex + 1 : index >= 0 ? index + 1 : null}
        procedureIndex={showReviewOverlay ? 1 : guide.procedureIndex}
        onTargetScreen={showReviewOverlay ? true : !leavingGuideScreen}
        showOverlay={showReviewOverlay ? true : onTargetScreen}
        scripted={scripted}
        showProcedure={showReviewOverlay ? false : !inPublishReview}
        procedureOverride={!showReviewOverlay && manualHours ? MANUAL_HOURS_PROCEDURE : null}
        review={showReviewOverlay ? reviewOverlay : null}
        nextLabel={next?.label}
        segments={segments}
        onAdvanceProcedure={advance}
        onPause={pause}
      />
      {showPrecheck ? <GuidePrecheck key={accountId} accountId={accountId} onClose={pause}
        onSaved={() => { refreshNow(); advance() }} /> : null}
      {showMenuPicker && summary && style.data ? <GuideMenuPicker key={accountId} accountId={accountId}
        version={style.data.version} step={index + 1} total={summary.total} onLater={advance} onClose={pause} onSaved={() => { setMenuChosenFor(accountId); refreshNow() }}
        onCreate={() => { pause(); router.push('/rich-menus/new') }} onReload={style.reload} /> : null}
      {showReceive && summary && currentStyle === 'restaurant' ? <GuideBookingTrial key={JSON.stringify([accountId, staffId])}
        accountId={accountId} step={index + 1} total={summary.total} onDone={first.refresh} onLater={pause} /> : null}
      {showReceive && summary && currentStyle !== 'restaurant' ? <GuideFirstMessage key={JSON.stringify([accountId, staffId])}
        accountId={accountId} accountName={account?.selectedAccount?.name} style={currentStyle}
        step={index + 1} total={summary.total} onReceived={first.refresh} onLater={pause} /> : null}
      {showComplete ? <GuideSetupComplete key={accountId} exposure={first.progress?.bookingExposure}
        onAcknowledge={acknowledgeComplete}
        fallbackBusy={Boolean(accountId && completeFallbackClosingFor === accountId)}
        onFallbackCancel={closeCompleteFallback}
        onNavigate={href => router.push(href)} /> : null}
      {offerPublishing && accountId ? <GuidePublishMenu key={accountId} accountId={accountId}
        onLater={advance} onPublished={() => { setPublishedFor(accountId); refreshNow() }} onDone={advance} /> : null}
    </GuideSharedProvider>
  )
}
