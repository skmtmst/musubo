'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type GettingStartedFirstRun, type GettingStartedStarter } from '@/lib/api'
import { loadFeatureSettings } from '@/lib/feature-settings-cache'
import { forgetTabSnapshot, readTabSnapshot, writeTabSnapshot } from '@/lib/tab-read-snapshot'
import { FEATURE_SETTINGS_UPDATED_EVENT, type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import { ACCOUNT_STYLE_UPDATED } from '@/hooks/use-account-style'
import { buildStepsFromApi, featureSetEntry, insertFeatureSet, type StepResult } from '@/v8/settings/public/steps/index'

/** 最初の10分の時刻（Worker が日本時間の文字で返す）。 */
export type FirstRunTimes = GettingStartedFirstRun

/** 最初の1通を待つ間の読み直しの間隔と、止めるまでの長さ。 */
export const FIRST_RUN_WATCH_INTERVAL_MS = 10_000
export const FIRST_RUN_WATCH_LIMIT_MS = 15 * 60_000

/** ダッシュボードと設定の完了条件の正本は同じ V8 API。訪問・招待人数では判定しない。 */
type FirstRunLoad = { steps: StepResult[]; firstRun: FirstRunTimes | null; starter: GettingStartedStarter | null; dismissed: boolean }

export async function loadFirstRun(accountId: string | null): Promise<FirstRunLoad> {
  const res = await api.gettingStarted.get(accountId ?? undefined, 'v8')
  if (!res.success) throw new Error(res.error)
  const { firstRun, starter } = res.data
  const dismissed = res.data.dismissed === true
  const steps = buildStepsFromApi(res.data.steps)
  if (res.data.steps.some((step) => step.key === 'featureSet')) return { steps, firstRun, starter, dismissed }
  // 更新途中の Worker でも未取得は未確認。保存済みの機能設定だけで補う。
  let entry = null
  if (accountId) {
    const features = await loadFeatureSettings(accountId)
    if (!features.success) throw new Error(features.error)
    entry = featureSetEntry({ forbidden: false, version: features.data.version ?? 0 })
  }
  return { steps: insertFeatureSet(steps, entry), firstRun, starter, dismissed }
}

export async function loadFirstRunSteps(accountId: string | null): Promise<StepResult[]> {
  return (await loadFirstRun(accountId)).steps
}

type Snapshot =
  | ({ accountId: string | null; scope: string; status: 'ready'; error: null } & FirstRunLoad)
  | { accountId: string | null; scope: string; status: 'error'; error: unknown }

type Revalidation =
  | { accountId: string | null; scope: string; status: 'loading'; error: null }
  | { accountId: string | null; scope: string; status: 'error'; error: unknown }

function storedKey(scope: string): string {
  return `v8:first-run:${scope}`
}

/** 控えとして読めるのは、形が今の読み込み結果と同じものだけ。 */
function isFirstRunLoad(value: unknown): value is FirstRunLoad {
  const data = value as Partial<FirstRunLoad> | null
  return Boolean(data && Array.isArray(data.steps) && typeof data.dismissed === 'boolean')
}

/**
 * はじめにやることの状態。開いた時のほか、タブが前に戻った時・スタイルや機能の設定を保存した時に読み直す。
 * `watch` の間（QR の窓・最初の1通を待つ帯）は 10 秒ごとに読み直し、タブが裏の間は止める。
 * 15 分たったら止めて `watchExpired` を立てる（［もう一度確かめる］で `rewatch`）。
 * 後ろで読み直す時は今の表示を消さない（読み込み中に戻さない）。
 * `storedMaxAgeMs` を渡した時は、同じタブで新しく読んだ結果がその長さより新しければ、開いた時の読み込みを省いて使う。
 * 控えから出している間に新しい値が要る形（storedMaxAgeMs が 0）へ変わったら、すぐ読み直す。
 */
export function useFirstRun(accountId: string | null, enabled = true, watch = false, cacheScope?: string, storedMaxAgeMs = 0) {
  const scope = JSON.stringify([accountId, cacheScope])
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [revalidation, setRevalidation] = useState<Revalidation | null>(null)
  const [tick, setTick] = useState(0)
  const [watchRound, setWatchRound] = useState(0)
  const [watchExpired, setWatchExpired] = useState(false)
  const generation = useRef(0)
  const pendingReload = useRef(false)
  const cached = useRef<Snapshot | null>(null)
  const needsRefresh = useRef(false)
  /* 開いた時の読み込みの途中か。途中でタブへ戻った時は、その答えを捨てずに出してから、もう一度読む。 */
  const firstRead = useRef(false)
  const readAgain = useRef(false)
  const wasDisabled = useRef(!enabled)
  const fromStored = useRef(false)
  /* 控えを使うかは開いた時に決める。途中で変わった時の読み直しは下の効果が受け持つ。 */
  const storedMaxAge = useRef(storedMaxAgeMs)
  storedMaxAge.current = storedMaxAgeMs
  const remember = useCallback((loaded: FirstRunLoad) => {
    fromStored.current = false
    if (cacheScope !== undefined) writeTabSnapshot(storedKey(scope), loaded)
  }, [cacheScope, scope])
  const markStale = useCallback(() => {
    needsRefresh.current = true
    forgetTabSnapshot(storedKey(scope))
    if (!enabled) return
    generation.current += 1
    setRevalidation({ accountId, scope, status: 'loading', error: null })
  }, [accountId, enabled, scope])
  const invalidate = useCallback(() => { generation.current += 1; cached.current = null; forgetTabSnapshot(storedKey(scope)); setRevalidation(null); setSnapshot(null) }, [scope])
  const reload = useCallback(() => { pendingReload.current = true; invalidate(); setTick((n) => n + 1) }, [invalidate])
  const refresh = useCallback(() => {
    needsRefresh.current = true
    forgetTabSnapshot(storedKey(scope))
    if (!enabled || pendingReload.current) return
    firstRead.current = false
    const at = ++generation.current
    void loadFirstRun(accountId).then((loaded) => {
      if (generation.current === at) {
        needsRefresh.current = false
        remember(loaded)
        cached.current = { accountId, scope, ...loaded, status: 'ready', error: null }
        setRevalidation(null)
        setSnapshot(cached.current)
      }
    }).catch((error: unknown) => {
      /* 後ろの読み直しの失敗では直前の値は残し、保存後の再確認と未取得は失敗として記録する（札は失敗の形で出す）。 */
      if (generation.current !== at) return
      setRevalidation((prev) => (prev?.scope === scope ? { accountId, scope, status: 'error', error } : null))
      setSnapshot((prev) => (prev?.scope === scope && prev.status === 'ready' ? prev : { accountId, scope, status: 'error', error }))
    })
  }, [accountId, enabled, scope, remember])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  /** 保存を伴わない読み直し（タブへ戻った・時間で見る）。開いた時の読み込みの途中なら、その答えの後に回す。 */
  const refreshLater = useCallback(() => {
    if (firstRead.current && !needsRefresh.current) { readAgain.current = true; return }
    refresh()
  }, [refresh])
  const finishFirstRead = useCallback(() => {
    firstRead.current = false
    if (!readAgain.current) return
    readAgain.current = false
    refreshRef.current()
  }, [])
  useEffect(() => {
    const at = ++generation.current
    firstRead.current = false
    readAgain.current = false
    if (!enabled) { wasDisabled.current = true; return }
    wasDisabled.current = false
    if (!pendingReload.current && !needsRefresh.current && cached.current?.scope === scope && cached.current.status === 'ready') {
      setSnapshot(cached.current)
      return () => { generation.current += 1 }
    }
    const stored = !pendingReload.current && !needsRefresh.current && cacheScope !== undefined ? readTabSnapshot<unknown>(storedKey(scope), storedMaxAge.current) : null
    if (isFirstRunLoad(stored)) {
      fromStored.current = true
      cached.current = { accountId, scope, ...stored, status: 'ready', error: null }
      setRevalidation(null)
      setSnapshot(cached.current)
      return () => { generation.current += 1 }
    }
    pendingReload.current = false
    setRevalidation(null)
    setSnapshot(null)
    cached.current = null
    firstRead.current = true
    void loadFirstRun(accountId).then((loaded) => {
      if (generation.current === at) {
        needsRefresh.current = false
        remember(loaded)
        cached.current = { accountId, scope, ...loaded, status: 'ready', error: null }
        setSnapshot(cached.current)
        finishFirstRead()
      }
    }).catch((error: unknown) => {
      if (generation.current !== at) return
      setSnapshot({ accountId, scope, status: 'error', error })
      finishFirstRead()
    })
    return () => { generation.current += 1 }
  }, [accountId, enabled, tick, scope, cacheScope, remember, finishFirstRead])
  useEffect(() => {
    if (enabled && storedMaxAgeMs <= 0 && fromStored.current && snapshot?.scope === scope) refresh()
  }, [enabled, storedMaxAgeMs, snapshot, scope, refresh])
  useEffect(() => {
    const featureSaved = (event: Event) => {
      const detail = (event as CustomEvent<FeatureSettingsUpdate>).detail
      if (detail?.source !== 'account-style' && (!detail?.accountId || detail.accountId === accountId)) refresh()
    }
    window.addEventListener(FEATURE_SETTINGS_UPDATED_EVENT, featureSaved)
    return () => window.removeEventListener(FEATURE_SETTINGS_UPDATED_EVENT, featureSaved)
  }, [accountId, refresh])
  useEffect(() => {
    const styleSaved = (event: Event) => { if ((event as CustomEvent<{ accountId: string }>).detail?.accountId === accountId) refresh() }
    const visible = () => { if (document.visibilityState === 'visible') refreshLater() }
    window.addEventListener(ACCOUNT_STYLE_UPDATED, styleSaved)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.removeEventListener(ACCOUNT_STYLE_UPDATED, styleSaved)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [accountId, refresh, refreshLater])
  useEffect(() => { if (!watch) setWatchExpired(false) }, [watch])
  useEffect(() => {
    if (!enabled || !watch || watchExpired) return
    const startedAt = Date.now()
    let timer: ReturnType<typeof setInterval> | null = null
    const stop = () => { if (timer !== null) { clearInterval(timer); timer = null } }
    const tickOnce = () => {
      if (Date.now() - startedAt >= FIRST_RUN_WATCH_LIMIT_MS) { stop(); setWatchExpired(true); return }
      refreshLater()
    }
    const start = () => { if (timer === null && document.visibilityState === 'visible') timer = setInterval(tickOnce, FIRST_RUN_WATCH_INTERVAL_MS) }
    const changed = () => { if (document.visibilityState === 'visible') start(); else stop() }
    start()
    document.addEventListener('visibilitychange', changed)
    return () => { stop(); document.removeEventListener('visibilitychange', changed) }
  }, [enabled, watch, watchExpired, watchRound, refreshLater])
  const rewatch = useCallback(() => { setWatchExpired(false); setWatchRound((n) => n + 1); refresh() }, [refresh])
  const current = enabled && !(wasDisabled.current && (needsRefresh.current || pendingReload.current)) && snapshot?.scope === scope ? snapshot : null
  const currentRevalidation = enabled && revalidation?.scope === scope ? revalidation : null
  return {
    steps: current?.status === 'ready' ? current.steps : [],
    firstRun: current?.status === 'ready' ? current.firstRun : null,
    dismissed: current?.status === 'ready' ? current.dismissed : null,
    starter: current?.status === 'ready' ? current.starter : null,
    status: current?.status ?? 'loading' as const,
    revalidating: currentRevalidation?.status === 'loading',
    revalidationStatus: currentRevalidation?.status ?? 'idle' as const,
    revalidationError: currentRevalidation?.status === 'error' ? currentRevalidation.error : null,
    error: current?.error ?? null,
    reload,
    invalidate,
    markStale,
    refresh,
    watchExpired: watch && watchExpired,
    rewatch,
  }
}
