// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    resync: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/nen/members',
  useSearchParams: () => new URLSearchParams('tab=ranks'),
}))
vi.mock('@/components/shared/list-navigation', async (original) => ({
  ...(await original<typeof import('@/components/shared/list-navigation')>()),
  useListNavigationRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({ status: 'ready', stale: false, data: { style: 'ec', styleSelected: true } }),
}))
vi.mock('./list', () => ({ default: () => <div data-testid="members-list">会員一覧</div> }))
vi.mock('@/lib/nen-ranks-api', async (original) => {
  const actual = await original<typeof import('@/lib/nen-ranks-api')>()
  return {
    ...actual,
    nenRanksApi: {
      ...actual.nenRanksApi,
      resync: (...args: unknown[]) => fx.resync(...args),
    },
  }
})

import MembersV8 from './members'
import type { NenRankSettingsData } from '@/lib/nen-ranks-api'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleSettings: NenRankSettingsData = {
  kpis: {
    members: 10,
    linkedMembers: 8,
    petMembers: 6,
    monthPurchaseYen: 50000,
    monthBuyers: 5,
    annualTotalYen: 200000,
    lifetimeTotalYen: 500000,
    balanceTotal: 1000,
    usedThisMonth: 200,
    byRank: { gold: 3, regular: 7 },
  },
  ranks: [
    { id: 'rk-1', key: 'gold', name: 'ゴールド', annualThresholdYen: 50000, mileRatePercent: 3, tagId: 'tg-1', tagName: 'ゴールド', memberCount: 3 },
    { id: 'rk-2', key: 'regular', name: 'レギュラー', annualThresholdYen: 0, mileRatePercent: 1, tagId: 'tg-2', tagName: 'レギュラー', memberCount: 7 },
  ],
  milestones: [],
  rules: { version: 1, syncStatus: 'failed', syncedAt: null, syncError: 'timeout' },
} as unknown as NenRankSettingsData

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('MembersV8 親タブ切替境界をまたぐ RankSettingsV8 のロック保持', () => {
  it('ランク設定タブで「もう一度同期」の通信中に会員一覧タブへ切り替えて戻っても nenRanksApi.resync を2回呼ばない', async () => {
    const holdResync = deferred<{ success: boolean; data: NenRankSettingsData }>()
    fx.resync.mockReturnValue(holdResync.promise)

    const view = render(
      <MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={sampleSettings} onRetry={vi.fn()} onSaved={vi.fn()} onChangeTab={vi.fn()} />,
    )
    const resyncButtons = await screen.findAllByRole('button', { name: /もう一度同期/ })
    fireEvent.click(resyncButtons[0])
    await waitFor(() => expect(fx.resync).toHaveBeenCalledTimes(1))

    // 会員一覧タブへ切り替えて RankSettingsV8 をアンマウントし、再びランク設定タブへ戻す
    view.rerender(
      <MembersV8 accountId="acc-1" tab="members" status="ready" settings={sampleSettings} onRetry={vi.fn()} onSaved={vi.fn()} onChangeTab={vi.fn()} />,
    )
    expect(screen.getByTestId('members-list')).toBeTruthy()

    view.rerender(
      <MembersV8 accountId="acc-1" tab="ranks" status="ready" settings={sampleSettings} onRetry={vi.fn()} onSaved={vi.fn()} onChangeTab={vi.fn()} />,
    )
    const resyncButtons2 = await screen.findAllByRole('button', { name: /もう一度同期/ })
    fireEvent.click(resyncButtons2[0])
    expect(fx.resync).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdResync.resolve({ success: true, data: sampleSettings })
      await Promise.resolve()
    })
  })
})
