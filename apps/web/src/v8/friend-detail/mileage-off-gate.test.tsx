// @vitest-environment happy-dom
/*
 * 友だち詳細のマイルは補助の読み込み。マイルがオフの 403（FEATURE_DISABLED・mileage）を受けても、
 * 友だち詳細の画面全体を機能オフの案内へ差し替えない（受信箱の顧客欄と同じ扱い）。
 * マイルの画面そのものでは、今までどおり差し替える（対照）。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const state = vi.hoisted(() => ({ pathname: '/friends/detail' }))
vi.mock('next/navigation', () => ({ usePathname: () => state.pathname }))
vi.mock('@/contexts/account-context', () => ({
  useOptionalAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: null, loading: false }),
}))

import FeatureDisabledGate from '@/components/feature-disabled-gate'
import { api } from '@/lib/api'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it.each([
  ['/friends/detail', false],
  ['/mileage/friends/detail', true],
])('%s でマイルのオフ（403）を受けたとき、画面全体を差し替えるのはマイルの画面だけ', async (pathname, replaced) => {
  state.pathname = pathname
  await act(async () => { root.render(<FeatureDisabledGate><p>画面の中身</p></FeatureDisabledGate>) })
  const fetch = vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'この機能は設定でオフになっています', code: 'FEATURE_DISABLED', featureId: 'mileage' }), { status: 403 }))
  vi.stubGlobal('fetch', fetch)
  await act(async () => { await api.friends.mileage('friend-1', { limit: 1, accountId: 'account-a' }).catch(() => undefined) })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(host.textContent?.includes('この機能は設定でオフになっています')).toBe(replaced)
  expect(host.textContent?.includes('画面の中身')).toBe(!replaced)
})
