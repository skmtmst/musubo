// @vitest-environment happy-dom
/*
 * 本物の AccountProvider と同じく、戻り先の見張り（ListReturnAccountGuard）を店舗未選択の門と同居させる。
 * 店を見た後に未選択へ戻り、別の店の一覧から開いた詳細で「〇〇 を選ぶ」を押しても、
 * 選んだ店が URL の元の一覧の店（returnAccount）なら、戻り先（returnTo・returnAccount）を残す。
 * 元の一覧とちがう店へ替えた時は、今までどおり古い戻り先を捨てる。
 */
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  pathname: '/booking/bookings',
  selected: null as string | null,
  select: (() => {}) as (id: string | null) => void,
}))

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
    selectedAccountId: fx.selected,
    accounts: [
      { id: 'acc-1', name: '見本 渋谷店' },
      { id: 'acc-2', name: '見本 本店' },
      { id: 'acc-3', name: '見本 新店' },
    ],
    error: null,
    refreshing: false,
    refreshAccounts: vi.fn(),
    setSelectedAccountId: (id: string) => fx.select(id),
  }),
}))
vi.mock('./line-account-entry-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))

import { ListReturnAccountGuard } from '@/components/shared/list-navigation'
import StoreSelectionGate from './store-selection-gate'

const RETURN_TO = encodeURIComponent('/booking/bookings?page=2')
const detailUrl = (returnAccount: string) => `/booking/bookings/detail?id=bk-1&returnTo=${RETURN_TO}&returnAccount=${returnAccount}`
const current = () => `${window.location.pathname}${window.location.search}`

/** AccountProvider と同じ並び：選んでいる店を持ち、戻り先の見張りと門を同じ木に置く。 */
function Shell({ initial }: { initial: string | null }) {
  const [selected, setSelected] = useState<string | null>(initial)
  fx.selected = selected
  fx.select = setSelected
  return <><ListReturnAccountGuard accountId={selected} /><StoreSelectionGate><p>予約の詳細の本文</p></StoreSelectionGate></>
}

/** 店→未選択（統括へ戻る等）→ 別の店の一覧から開いた詳細 URL を開いた所まで進める。 */
function openDetailAfterUnselect(returnAccount: string) {
  fx.pathname = '/booking/bookings'
  window.history.replaceState({}, '', '/booking/bookings')
  const view = render(<Shell initial="acc-1" />)
  act(() => { fx.select(null) })
  fx.pathname = '/booking/bookings/detail'
  window.history.replaceState({}, '', detailUrl(returnAccount))
  view.rerender(<Shell initial="acc-1" />)
  return view
}

beforeEach(() => {
  fx.pathname = '/booking/bookings'
  fx.selected = null
})
afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

describe('店舗未選択の門と戻り先の見張りが同居する時', () => {
  it('店→未選択→元の一覧の店を「〇〇 を選ぶ」で選ぶと、戻り先を残して詳細を開く', () => {
    openDetailAfterUnselect('acc-2')
    expect(screen.getByRole('heading', { name: 'LINE公式アカウントを選んでください' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '見本 本店 を選ぶ' }))
    expect(screen.getByText('予約の詳細の本文')).toBeTruthy()
    expect(current()).toBe(detailUrl('acc-2'))
  })

  it('元の一覧とちがう店へ替えた時は、今までどおり古い戻り先を捨てる', () => {
    openDetailAfterUnselect('acc-2')
    act(() => { fx.select('acc-3') })
    expect(current()).toBe('/booking/bookings/detail?id=bk-1')
  })

  it('選んでいる店から元の一覧とちがう店へ替えた時も捨てる（未選択を挟まない）', () => {
    fx.pathname = '/booking/bookings/detail'
    window.history.replaceState({}, '', detailUrl('acc-1'))
    render(<Shell initial="acc-1" />)
    act(() => { fx.select('acc-3') })
    expect(current()).toBe('/booking/bookings/detail?id=bk-1')
  })
})
