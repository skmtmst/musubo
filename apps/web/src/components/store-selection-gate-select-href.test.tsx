// @vitest-environment happy-dom
/*
 * 店舗未選択の門の「LINE公式アカウントを選択する」（統括の一覧へ・戻り先つき）は、今の URL から作る。
 * 同じ画面のまま ?id= などのクエリだけが変わっても（戻る・進む・同じ画面の中の移動）、古いクエリへ戻さない。
 */
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { storeSelectionHref } from '@/lib/hq-navigation'

const fx = vi.hoisted(() => ({ pathname: '/booking/bookings/detail' }))

vi.mock('next/navigation', () => ({
  usePathname: () => fx.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'prefetch' && key !== 'replace')) }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    loading: false,
    selectedAccountId: null,
    accounts: [{ id: 'acc-1', name: '見本 渋谷店' }, { id: 'acc-2', name: '見本 本店' }],
    error: null,
    refreshing: false,
    refreshAccounts: vi.fn(),
    setSelectedAccountId: vi.fn(),
  }),
}))
vi.mock('./line-account-entry-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))

import StoreSelectionGate from './store-selection-gate'

const selectLink = () => screen.getByRole('link', { name: 'LINE公式アカウントを選択する' }).getAttribute('href')
const renderGate = () => render(<StoreSelectionGate><p>本文</p></StoreSelectionGate>)

beforeEach(() => { fx.pathname = '/booking/bookings/detail' })
afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

it('同じ画面のままクエリだけが変わったら、描き直しの時点で新しいクエリの戻り先にする', () => {
  window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-1')
  const view = renderGate()
  expect(selectLink()).toBe(storeSelectionHref('/booking/bookings/detail?id=bk-1'))

  window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-2')
  view.rerender(<StoreSelectionGate><p>本文</p></StoreSelectionGate>)
  expect(selectLink()).toBe(storeSelectionHref('/booking/bookings/detail?id=bk-2'))
})

it('戻る・進むでクエリだけが変わった時も追う', () => {
  window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-1')
  renderGate()
  act(() => {
    window.history.pushState({}, '', '/booking/bookings/detail?id=bk-3')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(selectLink()).toBe(storeSelectionHref('/booking/bookings/detail?id=bk-3'))
})

it('ページ内の印（#）は戻り先に入れない', () => {
  window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-1#history')
  renderGate()
  expect(selectLink()).toBe(storeSelectionHref('/booking/bookings/detail?id=bk-1'))
})
