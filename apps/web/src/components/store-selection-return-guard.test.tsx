// @vitest-environment happy-dom
/*
 * 本物の AccountProvider と同じく、戻り先の見張り（ListReturnAccountGuard）を店舗未選択の門と同居させる。
 * 予約詳細（/booking/bookings/detail?id=bk-1）ではサーバーで所属店を確かめて「この店に切り替えて開く」を出し、
 * 選んだ店が URL の元の一覧の店（returnAccount）と同じなら、戻り先（returnTo・returnAccount）を残す。
 * 元の一覧とちがう店へ替えた時は、今までどおり古い戻り先を捨てる。
 */
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  pathname: '/booking/bookings',
  selected: null as string | null,
  select: (() => {}) as (id: string | null) => void,
  getBookingStore: vi.fn(),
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
vi.mock('@/lib/api', () => ({
  bookingApi: {
    getBookingStore: fx.getBookingStore,
  },
}))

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
  fx.getBookingStore.mockReset()
  fx.getBookingStore.mockResolvedValue({
    success: true,
    data: { lineAccountId: 'acc-2', displayName: '見本 本店' },
  })
})
afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

describe('店舗未選択の門と戻り先の見張りが同居する時', () => {
  it('店→未選択→所属店の案内で「この店に切り替えて開く」を押すと、戻り先を残して詳細を開く', async () => {
    openDetailAfterUnselect('acc-2')
    expect(await screen.findByRole('heading', { name: '「見本 本店」の予約です' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'この店に切り替えて開く' }))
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
