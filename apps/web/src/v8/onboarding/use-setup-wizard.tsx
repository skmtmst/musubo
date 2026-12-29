'use client'

import dynamic from '@/components/shared/deferred-component'
import { useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useListNavigationRouter } from '@/components/shared/list-navigation'
import { canManageRole } from '@/lib/staff-role'
import type { StyleState } from './model'

const StyleSetupWizard = dynamic(() => import('./wizard'))

/** 閉じた後の戻り先。設定 › アカウントとダッシュボードの入口だけが窓を開ける。 */
const RETURN_PATH = { accounts: '/accounts', dashboard: '/' } as const
type SetupReturn = keyof typeof RETURN_PATH
function setupReturnOf(value: string | null): SetupReturn | null {
  return value === 'accounts' || value === 'dashboard' ? value : null
}

/** 登録やはじめの設定とは独立した、設定・ダッシュボードからのスタイル変更だけを開く。 */
export function useSetupWizard(accountId: string | null, state: StyleState | null | undefined, role: string | null, onChanged: () => void, loadFailed = false) {
  const router = useListNavigationRouter()
  const params = useSearchParams()
  const setupParam = params.get('setup')
  const setupReturn = setupReturnOf(params.get('setupReturn'))
  const qrRequested = params.has('qr')
  const [closed, setClosed] = useState<string | null>(null)
  const requestKey = accountId && setupReturn && setupParam === '0' ? accountId : null
  const blockedByGuide = params.has('guide')

  useEffect(() => { if (!requestKey) setClosed(null) }, [requestKey])
  useEffect(() => {
    if (!accountId || !state || setupParam === null || requestKey || blockedByGuide) return
    const next = new URLSearchParams(params.toString())
    next.delete('setup')
    next.delete('setupReturn')
    if (setupParam === '1' && state.styleSelected && state.style === 'restaurant') next.set('guide', 'precheck')
    router.replace(next.size ? `/?${next.toString()}` : '/')
  }, [accountId, state, setupParam, requestKey, blockedByGuide, params, router])

  const close = (changed: boolean) => {
    setClosed(requestKey)
    router.replace(RETURN_PATH[setupReturn ?? 'accounts'])
    if (changed) onChanged()
  }

  const active = Boolean(requestKey && closed !== requestKey && !blockedByGuide && !qrRequested && (role === null || canManageRole(role)))

  return {
    qrRequested,
    /** 窓を出しているか、出すための読み込みを待っている間だけ true。読み込みに失敗した時は、ほかの案内を止めない。 */
    open: active && (Boolean(state) || !loadFailed),
    dialog: active && requestKey && state && canManageRole(role)
      ? <StyleSetupWizard key={requestKey} accountId={requestKey} state={state} initialStep={0} styleOnly onClose={close} />
      : null,
  }
}
