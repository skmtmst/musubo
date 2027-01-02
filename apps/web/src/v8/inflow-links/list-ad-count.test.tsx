// @vitest-environment happy-dom
/* 数の帯の「広告とつないだ」が、一覧の読み直しやアカウントの切り替えで食い違わない。 */
import React, { act } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const account = vi.hoisted(() => ({ id: 'store-a' }))
const visibility = vi.hoisted(() => ({ status: 'loading', features: null as Record<string, boolean> | null }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: account.id, loading: false, accounts: [] }) }))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ ...visibility, enabled: (key: string) => visibility.features?.[key] === true }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
import InflowList from './list'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const connected = (...names: string[]) => json({ success: true, data: names.map((name) => ({ id: name, name, displayName: name, isActive: true })) })
const disabled = () => json({ success: false, error: { code: 'FEATURE_DISABLED', message: 'unavailable', requestId: 't', fieldErrors: [] }, featureId: 'external_integrations' }, 403)

let adReads: Array<{ store: string | null; answer: (response: Response) => void }>
let routeReads: number
const answerAd = async (index: number, response: Response) => {
  await waitFor(() => expect(adReads.length).toBeGreaterThan(index))
  await act(async () => { adReads[index].answer(response) })
}
/** 機能の可否があとから読めて、一覧がもう一度読み直される。 */
const reloadSameStore = async (view: ReturnType<typeof render>) => {
  const before = routeReads
  visibility.status = 'ready'
  visibility.features = { analytics: false }
  view.rerender(<InflowList />)
  await waitFor(() => expect(routeReads).toBeGreaterThan(before))
}
const card = () => screen.getByText('広告とつないだ').closest('[data-kpi-card], article, section, div[class]')!.parentElement!.textContent ?? ''

beforeEach(() => {
  account.id = 'store-a'
  visibility.status = 'loading'
  visibility.features = null
  adReads = []
  routeReads = 0
  forgetStaffIdentity()
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/inflow-links')
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://worker.test')
    if (url.pathname === '/api/ad-platforms') {
      const store = url.searchParams.get('lineAccountId') ?? url.searchParams.get('accountId') ?? url.searchParams.get('account_id')
      return new Promise<Response>((answer) => { adReads.push({ store, answer }) })
    }
    if (url.pathname === '/api/entry-routes') routeReads += 1
    return json({ success: true, data: [] })
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-theme') })

it('同じ店の一覧を読み直しても、読めた広告の数を消さない', async () => {
  const view = render(<InflowList />)
  await answerAd(0, connected('Google', 'Meta'))
  expect(await screen.findByText('Google・Meta')).toBeTruthy()
  await reloadSameStore(view)
  expect(screen.getByText('Google・Meta')).toBeTruthy()
  expect(card()).not.toContain('読み込めませんでした')
})

it('同じ店の一覧を読み直しても、広告連携が利用対象外の表示を消さない', async () => {
  const view = render(<InflowList />)
  await answerAd(0, disabled())
  await waitFor(() => expect(card()).toContain('未設定'))
  await reloadSameStore(view)
  expect(card()).toContain('未設定')
  expect(card()).not.toContain('読み込めませんでした')
})

it('店を替えたら、読み終わるまで前の店の広告を残さない', async () => {
  const view = render(<InflowList />)
  await answerAd(0, connected('Google'))
  expect(await screen.findByText('Google')).toBeTruthy()
  account.id = 'store-b'
  view.rerender(<InflowList />)
  await waitFor(() => expect(screen.queryByText('Google')).toBeNull())
  await answerAd(1, connected('LINE広告'))
  expect(await screen.findByText('LINE広告')).toBeTruthy()
})

it.each([
  ['成功', () => connected('Google')],
  ['利用対象外', disabled],
])('前の店の遅い返事（%s）で、今の店の広告の数を上書きしない', async (_name, late) => {
  const view = render(<InflowList />)
  await waitFor(() => expect(adReads).toHaveLength(1))
  account.id = 'store-b'
  view.rerender(<InflowList />)
  await answerAd(1, connected('LINE広告'))
  expect(await screen.findByText('LINE広告')).toBeTruthy()
  await answerAd(0, late())
  expect(screen.getByText('LINE広告')).toBeTruthy()
  expect(screen.queryByText('Google')).toBeNull()
  expect(card()).not.toContain('未設定')
})
