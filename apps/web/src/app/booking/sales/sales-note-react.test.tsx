// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

/* 予約からの売上：グラフの下の説明は、画面の作り方のメモではなく利用者向けの言葉で出す。 */
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, bookingApi: { ...actual.bookingApi, getSalesSummary: vi.fn(async () => ({ success: true, data: {
    from: '2026-11-01', to: '2026-11-30',
    total: { bookings: 3, confirmed: 2, revenue: 12000, cancelRate: 0, noshowRate: 0, cancelled: 0, noshow: 0 },
    menus: [], weekdays: [], previous: { revenue: 0, bookings: 0, cancelRate: 0, noshowRate: 0 }, revenueSource: 'menu',
  } })) } }
})
import BookingSalesPage from './page'
afterEach(cleanup)

it('売上の数え方と、数を押すと明細が開くことを利用者の言葉で出し、作り方のメモは出さない', async () => {
  render(<BookingSalesPage />)
  expect(await screen.findByText(/上の数を押すと、その明細が開きます。/)).toBeTruthy()
  expect(screen.queryByText(/そのタイルが広がって明細へ/)).toBeNull()
})
