'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AccountStyle } from '@line-crm/shared'
import { ACCOUNT_STYLE_UPDATED } from '@/hooks/use-account-style'
import { FEATURE_SETTINGS_UPDATED_EVENT, type FeatureSettingsUpdate } from '@/lib/feature-settings-event'
import { forgetTabSnapshot, readTabSnapshot, writeTabSnapshot } from '@/lib/tab-read-snapshot'
import type { StyleSetupProgress } from '@/v8/settings/public/getting-started-steps/index'
import { loadStyleSetupProgress, unknownStyleSetupProgress } from './style-setup-progress'

type Revalidation =
  | { scope: string; status: 'loading'; error: null }
  | { scope: string; status: 'error'; error: unknown }

function storedKey(scope: string): string {
  return `v8:style-setup-progress:${scope}`
}

/** 通信の失敗を含む結果・1つも確かめられなかった結果は控えに残さない。 */
function worthStoring(progress: StyleSetupProgress): boolean {
  return !progress.readFailed && Object.values(progress.steps).some(step => step?.complete === true || step?.complete === false)
}

function isStoredProgress(value: unknown, style: AccountStyle): value is StyleSetupProgress {
  const data = value as Partial<StyleSetupProgress> | null
  return Boolean(data && data.style === style && data.steps && typeof data.steps === 'object')
}

/**
 * 店とスタイルを切り替えた直後に、前の設定を「済み」として見せない。
 * `storedMaxAgeMs` を渡した時は、同じタブで新しく読んだ結果がその長さより新しければ、開いた時の読み込みを省いて使う。
 * 控えから出している間に新しい値が要る形（storedMaxAgeMs が 0）へ変わったら、すぐ読み直す。
 */
export function useStyleSetupProgress(accountId: string | null, style: AccountStyle | null, enabled = true, storeId?: string | null, cacheScope?: string, storedMaxAgeMs = 0) {
  const scope = JSON.stringify([accountId, style, storeId, cacheScope])
  const activeScope = enabled && accountId && style ? scope : null
  const [snapshot, setSnapshot] = useState<{ scope: string; progress: StyleSetupProgress } | null>(null)
  const [revalidation, setRevalidation] = useState<Revalidation | null>(null)
  const [tick, setTick] = useState(0)
  const generation = useRef(0)
  const pendingReload = useRef(false)
  const cached = useRef<{ scope: string; progress: StyleSetupProgress } | null>(null)
  const needsRefresh = useRef(false)
  /* 開いた時の読み込みの途中か。途中でタブへ戻った時は、その答えを捨てずに出してから、もう一度読む。 */
  const firstRead = useRef(false)
  const readAgain = useRef(false)
  const wasDisabled = useRef(!activeScope)
  const fromStored = useRef(false)
  /* 控えを使うかは開いた時に決める。途中で変わった時の読み直しは下の効果が受け持つ。 */
  const storedMaxAge = useRef(storedMaxAgeMs)
  storedMaxAge.current = storedMaxAgeMs
  const remember = useCallback((rememberedScope: string, progress: StyleSetupProgress) => {
    fromStored.current = false
    if (cacheScope !== undefined && worthStoring(progress)) writeTabSnapshot(storedKey(rememberedScope), progress)
  }, [cacheScope])
  const markStale = useCallback(() => {
    needsRefresh.current = true
    forgetTabSnapshot(storedKey(scope))
    if (!activeScope) return
    generation.current += 1
    setRevalidation({ scope: activeScope, status: 'loading', error: null })
  }, [activeScope, scope])
  const invalidate = useCallback(() => { generation.current += 1; cached.current = null; forgetTabSnapshot(storedKey(scope)); setRevalidation(null); setSnapshot(null) }, [scope])
  const reload = useCallback(() => { pendingReload.current = true; invalidate(); setTick(value => value + 1) }, [invalidate])
  const refresh = useCallback(() => {
    needsRefresh.current = true
    forgetTabSnapshot(storedKey(scope))
    if (!enabled || !accountId || !style || pendingReload.current) return
    const currentScope = scope
    firstRead.current = false
    const at = ++generation.current
    void loadStyleSetupProgress(accountId, style, storeId).then(progress => {
      if (generation.current !== at) return
      if (progress.readFailed) {
        /*
          通信の失敗で確かめられなかった項目は、表示では今までどおり未確認にする。
          保存の後の読み直しだった時だけ、読み直しの失敗として残す（札は「読み込めません」になる）。
        */
        const error = new Error('設定の一部を読み込めませんでした')
        cached.current = { scope: currentScope, progress }
        setRevalidation(prev => (prev?.scope === currentScope ? { scope: currentScope, status: 'error', error } : null))
        setSnapshot(cached.current)
        return
      }
      needsRefresh.current = false
      remember(currentScope, progress)
      cached.current = { scope: currentScope, progress }
      setRevalidation(null)
      setSnapshot(cached.current)
    }).catch((error: unknown) => {
      if (generation.current !== at) return
      setRevalidation(prev => (prev?.scope === currentScope ? { scope: currentScope, status: 'error', error } : null))
      setSnapshot(prev => (prev?.scope === currentScope ? prev : { scope: currentScope, progress: unknownStyleSetupProgress(style, '設定を読み込めていません。もう一度読み直してください') }))
    })
  }, [accountId, enabled, storeId, style, scope, remember])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  /** 保存を伴わない読み直し（タブへ戻った）。開いた時の読み込みの途中なら、その答えの後に回す。 */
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
    let active = true
    const at = ++generation.current
    firstRead.current = false
    readAgain.current = false
    if (!activeScope || !accountId || !style) {
      wasDisabled.current = true
      if (enabled && (!accountId || !style)) cached.current = null
      return
    }
    wasDisabled.current = false
    if (!pendingReload.current && !needsRefresh.current && cached.current?.scope === activeScope) {
      setSnapshot(cached.current)
      return () => { active = false; generation.current += 1 }
    }
    const stored = !pendingReload.current && !needsRefresh.current && cacheScope !== undefined ? readTabSnapshot<unknown>(storedKey(activeScope), storedMaxAge.current) : null
    if (isStoredProgress(stored, style)) {
      fromStored.current = true
      cached.current = { scope: activeScope, progress: stored }
      setRevalidation(null)
      setSnapshot(cached.current)
      return () => { active = false; generation.current += 1 }
    }
    pendingReload.current = false
    setRevalidation(null)
    setSnapshot(null)
    cached.current = null
    firstRead.current = true
    void loadStyleSetupProgress(accountId, style, storeId).then(progress => {
      if (active && generation.current === at) {
        needsRefresh.current = false
        remember(activeScope, progress)
        cached.current = { scope: activeScope, progress }
        setRevalidation(null)
        setSnapshot(cached.current)
        finishFirstRead()
      }
    }).catch(() => {
      if (active && generation.current === at) {
        setRevalidation(null)
        setSnapshot({ scope: activeScope, progress: unknownStyleSetupProgress(style, '設定を読み込めていません。もう一度読み直してください') })
        finishFirstRead()
      }
    })
    return () => { active = false; generation.current += 1 }
  }, [accountId, style, enabled, activeScope, tick, storeId, cacheScope, remember, finishFirstRead])
  useEffect(() => {
    if (activeScope && storedMaxAgeMs <= 0 && fromStored.current && snapshot?.scope === activeScope) refresh()
  }, [activeScope, storedMaxAgeMs, snapshot, refresh])
  useEffect(() => {
    const onStyleSaved = (event: Event) => { if ((event as CustomEvent<{ accountId: string }>).detail?.accountId === accountId) refresh() }
    const onVisible = () => { if (document.visibilityState === 'visible') refreshLater() }
    const onFeatureSaved = (event: Event) => {
      const detail = (event as CustomEvent<FeatureSettingsUpdate>).detail
      if (detail?.source !== 'account-style' && (!detail?.accountId || detail.accountId === accountId)) refresh()
    }
    window.addEventListener(ACCOUNT_STYLE_UPDATED, onStyleSaved)
    window.addEventListener(FEATURE_SETTINGS_UPDATED_EVENT, onFeatureSaved)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener(ACCOUNT_STYLE_UPDATED, onStyleSaved)
      window.removeEventListener(FEATURE_SETTINGS_UPDATED_EVENT, onFeatureSaved)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [accountId, refresh, refreshLater])
  const showSnapshot = activeScope && !(wasDisabled.current && (needsRefresh.current || pendingReload.current)) && snapshot?.scope === activeScope
  const currentRevalidation = activeScope && revalidation?.scope === activeScope ? revalidation : null
  return {
    status: !activeScope ? 'idle' as const : showSnapshot ? 'ready' as const : 'loading' as const,
    revalidating: currentRevalidation?.status === 'loading',
    revalidationStatus: currentRevalidation?.status ?? 'idle' as const,
    revalidationError: currentRevalidation?.status === 'error' ? currentRevalidation.error : null,
    progress: showSnapshot && snapshot ? snapshot.progress : style ? unknownStyleSetupProgress(style) : undefined,
    invalidate,
    markStale,
    refresh,
    reload,
  }
}
