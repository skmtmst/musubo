// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import { storeSelectionHref } from '@/lib/hq-navigation'

const fx = vi.hoisted(() => ({
  pathname: '/booking/bookings/detail',
  selectedAccountId: null as string | null,
  accounts: [] as Array<{ id: string; name: string; displayName?: string }>,
  setSelectedAccountId: vi.fn(),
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
    selectedAccountId: fx.selectedAccountId,
    accounts: fx.accounts,
    error: null,
    refreshing: false,
    refreshAccounts: vi.fn(),
    setSelectedAccountId: fx.setSelectedAccountId,
  }),
}))
vi.mock('./line-account-entry-gate', () => ({ default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children) }))
vi.mock('@/lib/api', () => ({
  bookingApi: {
    getBookingStore: fx.getBookingStore,
  },
}))

import StoreSelectionGate from './store-selection-gate'

const ACCOUNTS = [
  { id: 'acc-1', name: 'shibuya', displayName: '見本 渋谷店' },
  { id: 'acc-2', name: 'honten', displayName: '見本 本店' },
]

const renderDetailGate = () =>
  render(
    <StoreSelectionGate>
      <div>予約の詳細の本文</div>
    </StoreSelectionGate>,
  )

beforeEach(() => {
  fx.pathname = '/booking/bookings/detail'
  fx.selectedAccountId = null
  fx.accounts = ACCOUNTS
  fx.setSelectedAccountId.mockReset()
  fx.getBookingStore.mockReset()
})

afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

describe('店舗未選択で予約詳細を開いたときの所属店確認', () => {
  it('自動で店を切り替えず、見られる店の名前と「この店に切り替えて開く」を出し、押すと切り替えて詳細を開く', async () => {
    window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-1')
    fx.getBookingStore.mockResolvedValue({
      success: true,
      data: { lineAccountId: 'acc-2', displayName: '見本 本店' },
    })

    const view = renderDetailGate()
    expect(await screen.findByRole('heading', { name: '「見本 本店」の予約です' })).toBeTruthy()
    expect(screen.getByText('この店に切り替えると、予約の詳細をそのまま開きます。')).toBeTruthy()
    expect(fx.getBookingStore).toHaveBeenCalledExactlyOnceWith('bk-1')

    // ボタンを押すまでは自動で切り替えず、詳細の本文も描かない。
    expect(fx.setSelectedAccountId).not.toHaveBeenCalled()
    expect(screen.queryByText('予約の詳細の本文')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'この店に切り替えて開く' }))
    expect(fx.setSelectedAccountId).toHaveBeenCalledExactlyOnceWith('acc-2')
    expect(`${window.location.pathname}${window.location.search}`).toBe('/booking/bookings/detail?id=bk-1')

    fx.selectedAccountId = 'acc-2'
    view.rerender(
      <StoreSelectionGate>
        <div>予約の詳細の本文</div>
      </StoreSelectionGate>,
    )
    expect(screen.getByText('予約の詳細の本文')).toBeTruthy()
  })

  it('見られない店の予約・存在しない予約・選べる店に無い応答はすべて同じ「この予約は見つかりません」を出す', async () => {
    const notFoundError = () =>
      new ApiError(404, '予約が見つかりません。一覧から開き直してください。', 'BOOKING_NOT_FOUND')

    for (const setup of [
      () => fx.getBookingStore.mockRejectedValueOnce(notFoundError()),
      () => fx.getBookingStore.mockResolvedValueOnce({ success: true, data: { lineAccountId: 'acc-hidden', displayName: '別店舗' } }),
    ]) {
      cleanup()
      // URL に returnAccount が付いていても偽の所属店を名指しせず、同じ「見つかりません」を出す。
      const url = '/booking/bookings/detail?id=bk-other&returnAccount=acc-1'
      window.history.replaceState({}, '', url)
      setup()

      renderDetailGate()
      expect(await screen.findByRole('heading', { name: 'この予約は見つかりません' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'この店に切り替えて開く' })).toBeNull()
      expect(screen.queryByRole('button', { name: /を選ぶ$/ })).toBeNull()
      expect(screen.getByRole('link', { name: 'LINE公式アカウントを選択する' }).getAttribute('href')).toBe(storeSelectionHref(url))
      expect(fx.setSelectedAccountId).not.toHaveBeenCalled()
    }
  })

  it('通信失敗時は再試行でき、段階配備中で口がまだ無い404は従来の未選択案内に戻す', async () => {
    window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-1')
    fx.getBookingStore
      .mockRejectedValueOnce(new ApiError(503, '通信エラー'))
      .mockResolvedValueOnce({ success: true, data: { lineAccountId: 'acc-1', displayName: '見本 渋谷店' } })

    renderDetailGate()
    expect(await screen.findByText('予約を確認できませんでした')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    expect(await screen.findByRole('heading', { name: '「見本 渋谷店」の予約です' })).toBeTruthy()

    cleanup()
    window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-1&returnAccount=acc-2')
    fx.getBookingStore.mockRejectedValueOnce(new ApiError(404, 'Not found', 'NOT_FOUND'))
    renderDetailGate()
    expect(await screen.findByRole('heading', { name: 'LINE公式アカウントを選んでください' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '見本 本店 を選ぶ' })).toBeTruthy()
  })

  it('予約IDが変わった後に遅れて届いた古い応答は捨てる', async () => {
    let resolveFirst!: (value: unknown) => void
    fx.getBookingStore.mockImplementation((id: string) =>
      id === 'bk-1'
        ? new Promise((resolve) => {
            resolveFirst = resolve
          })
        : Promise.resolve({
            success: true,
            data: { lineAccountId: 'acc-2', displayName: '見本 本店' },
          }),
    )

    window.history.replaceState({}, '', '/booking/bookings/detail?id=bk-1')
    renderDetailGate()
    await vi.waitFor(() => expect(fx.getBookingStore).toHaveBeenCalledWith('bk-1'))

    act(() => {
      window.history.pushState({}, '', '/booking/bookings/detail?id=bk-2')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: '「見本 本店」の予約です' })).toBeTruthy()

    await act(async () => {
      resolveFirst({ success: true, data: { lineAccountId: 'acc-1', displayName: '見本 渋谷店' } })
    })
    expect(screen.getByRole('heading', { name: '「見本 本店」の予約です' })).toBeTruthy()
  })
})
