'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { InterpolationCandidate, InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
import { interpolationResponseMatches, interpolationScopeKey } from './interpolation-candidates'

export type InterpolationCandidateLoader = (request: InterpolationCandidatesRequest, signal: AbortSignal) => Promise<InterpolationCandidatesResponse>
export interface InterpolationCatalog {
  scopeKey: string
  candidates: readonly InterpolationCandidate[]
  state: 'idle' | 'loading' | 'ready' | 'failed'
  capabilities: InterpolationCandidatesResponse['capabilities']
  reload: () => void
  /** お店を選ぶ前の統括だけ。お店を選ぶと増える物の案内と、選ぶ所を開く処理。 */
  beforeStore?: { onChooseStore?: () => void }
}

/** 検索は手元で行う。読み直し・店変更・権限変更で前の応答を無効にする。 */
export function useInterpolationCandidates(request: InterpolationCandidatesRequest | null, load: InterpolationCandidateLoader, permissionKey = '', enabled = true): InterpolationCatalog {
  const key = request ? interpolationScopeKey(request) : ''
  const [revision, setRevision] = useState(0)
  const loader = useRef(load)
  loader.current = load
  const scope = useRef({ key, permissionKey, enabled, revision })
  if (scope.current.key !== key || scope.current.permissionKey !== permissionKey || scope.current.enabled !== enabled || scope.current.revision !== revision) {
    scope.current = { key, permissionKey, enabled, revision }
  }
  const currentScope = scope.current
  const [loaded, setLoaded] = useState<{ scope: typeof currentScope; state: 'ready' | 'failed'; candidates: InterpolationCandidate[]; capabilities: InterpolationCandidatesResponse['capabilities'] } | null>(null)
  useEffect(() => {
    if (!key || !enabled) return
    // keyの内容から作るので、親のobjectの作り直しでは取得し直さない。
    const [accountId, surface, media, targetAccountIds] = JSON.parse(key)
    if (!accountId.trim()) return
    const controller = new AbortController()
    const snapshot: InterpolationCandidatesRequest = { accountId, surface, media, targetAccountIds }
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new Error('aborted')
      return loader.current(snapshot, controller.signal)
    }).then(response => {
      if (controller.signal.aborted || scope.current !== currentScope) return
      if (!interpolationResponseMatches(snapshot, response) || !Array.isArray(response.candidates) || response.candidates.some(item => !item || typeof item.token !== 'string' || typeof item.label !== 'string' || !item.source)) throw new Error('scope_mismatch')
      setLoaded({ scope: currentScope, state: 'ready', candidates: response.candidates, capabilities: { dateOffset: response.capabilities?.dateOffset === true, daysUntil: response.capabilities?.daysUntil === true } })
    }).catch(() => {
      if (!controller.signal.aborted && scope.current === currentScope) setLoaded({ scope: currentScope, state: 'failed', candidates: [], capabilities: { dateOffset: false, daysUntil: false } })
    })
    return () => controller.abort()
  }, [key, enabled, currentScope])
  const reload = useCallback(() => setRevision(value => value + 1), [])
  if (!request?.accountId.trim() || !enabled) return { scopeKey: `${key}:${permissionKey}`, candidates: [], capabilities: { dateOffset: false, daysUntil: false }, state: 'idle', reload }
  if (loaded?.scope !== currentScope) return { scopeKey: `${key}:${permissionKey}`, candidates: [], capabilities: { dateOffset: false, daysUntil: false }, state: 'loading', reload }
  return { scopeKey: `${key}:${permissionKey}`, candidates: loaded.candidates, capabilities: loaded.capabilities, state: loaded.state, reload }
}
