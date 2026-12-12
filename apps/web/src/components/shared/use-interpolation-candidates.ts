'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { InterpolationCandidate, InterpolationCandidatesRequest, InterpolationCandidatesResponse } from '@line-crm/shared'
import { interpolationResponseMatches, interpolationScopeKey } from './interpolation-candidates'

export type InterpolationCandidateLoader = (request: InterpolationCandidatesRequest, signal: AbortSignal) => Promise<InterpolationCandidatesResponse>
export interface InterpolationCatalog {
  candidates: readonly InterpolationCandidate[]
  state: 'idle' | 'loading' | 'ready' | 'failed'
  capabilities: InterpolationCandidatesResponse['capabilities']
  reload: () => void
}

/** 検索は手元で行う。読み直し・店変更・権限変更で前の応答を無効にする。 */
export function useInterpolationCandidates(request: InterpolationCandidatesRequest | null, load: InterpolationCandidateLoader, permissionKey = '', enabled = true): InterpolationCatalog {
  const key = request ? interpolationScopeKey(request) : ''
  const [revision, setRevision] = useState(0)
  const scope = useRef({ key, permissionKey, enabled, revision, load })
  if (scope.current.key !== key || scope.current.permissionKey !== permissionKey || scope.current.enabled !== enabled || scope.current.revision !== revision || scope.current.load !== load) {
    scope.current = { key, permissionKey, enabled, revision, load }
  }
  const currentScope = scope.current
  const [loaded, setLoaded] = useState<{ scope: typeof currentScope; state: 'ready' | 'failed'; candidates: InterpolationCandidate[]; capabilities: InterpolationCandidatesResponse['capabilities'] } | null>(null)
  useEffect(() => {
    if (!key || !enabled) return
    const controller = new AbortController()
    // keyの内容から作るので、親のobjectの作り直しでは取得し直さない。
    const [accountId, surface, media, targetAccountIds] = JSON.parse(key)
    const snapshot: InterpolationCandidatesRequest = { accountId, surface, media, targetAccountIds }
    void Promise.resolve().then(() => load(snapshot, controller.signal)).then(response => {
      if (controller.signal.aborted || scope.current !== currentScope) return
      if (!interpolationResponseMatches(snapshot, response)) throw new Error('scope_mismatch')
      setLoaded({ scope: currentScope, state: 'ready', candidates: response.candidates, capabilities: response.capabilities })
    }).catch(() => {
      if (!controller.signal.aborted && scope.current === currentScope) setLoaded({ scope: currentScope, state: 'failed', candidates: [], capabilities: { dateOffset: false, daysUntil: false } })
    })
    return () => controller.abort()
  }, [key, enabled, currentScope, load])
  const reload = useCallback(() => setRevision(value => value + 1), [])
  if (!request || !enabled) return { candidates: [], capabilities: { dateOffset: false, daysUntil: false }, state: 'idle', reload }
  if (loaded?.scope !== currentScope) return { candidates: [], capabilities: { dateOffset: false, daysUntil: false }, state: 'loading', reload }
  return { candidates: loaded.candidates, capabilities: loaded.capabilities, state: loaded.state, reload }
}
