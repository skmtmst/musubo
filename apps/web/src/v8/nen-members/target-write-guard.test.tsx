// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NenRankSettingsData } from '@/lib/nen-ranks-api'

const fx = vi.hoisted(() => ({
  resync: vi.fn(),
  saveRanks: vi.fn(),
  settings: vi.fn(),
}))

vi.mock('@/components/shared/list-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/list-navigation')>()),
  useListNavigationRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/nen-ranks-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nen-ranks-api')>()
  return {
    ...actual,
    nenRanksApi: {
      ...actual.nenRanksApi,
      resync: (...args: unknown[]) => fx.resync(...args),
      saveRanks: (...args: unknown[]) => fx.saveRanks(...args),
      settings: (...args: unknown[]) => fx.settings(...args),
    },
  }
})

import RankSettingsV8 from './ranks'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const SETTINGS: NenRankSettingsData = {
  ranks: [
    { id: 'r-gd', key: 'gold', name: 'ゴールド', annualThresholdYen: 50000, mileRatePercent: 2, tagId: 't-gd', tagName: 'ゴールド', memberCount: 3 },
    { id: 'r-bz', key: 'bronze', name: 'ブロンズ', annualThresholdYen: 0, mileRatePercent: 1, tagId: 't-bz', tagName: 'ブロンズ', memberCount: 6 },
  ],
  rules: {
    yearStartMonth: 1, applyOnReach: 'immediate', keepUntil: 'next_year_end', countOrders: 'paid',
    version: 3, syncStatus: 'failed', syncError: 'timeout', syncedAt: null, updatedAt: '2026-09-30T10:12:00+09:00',
  },
  milestones: [],
  kpis: { members: 9, annualTotalYen: 0, lifetimeTotalYen: 100000, balanceTotal: 0, usedThisMonth: 0, byRank: { gold: 3, bronze: 6 }, linkedMembers: 9, petMembers: 8, monthPurchaseYen: 50000, monthBuyers: 3 },
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.settings.mockResolvedValue({ success: true, data: SETTINGS })
})

afterEach(() => {
  cleanup()
})

describe('会員ランク設定の店切替時の旧データ書き込み防止と対象別ロック保持', () => {
  it('EC同期の通信中に店を切り替えて元の店へ戻しても通信完了まで同じ店へ二重送信しない', async () => {
    const holdResync = deferred<{ success: boolean; data: NenRankSettingsData }>()
    fx.resync.mockReturnValue(holdResync.promise)

    const view = render(
      <RankSettingsV8 accountId="acc-1" status="ready" settings={SETTINGS} onSaved={vi.fn()} onRetry={vi.fn()} readonly={false} onTopBand={vi.fn()} />,
    )

    const resyncBtn = await screen.findByRole('button', { name: /もう一度同期/ })
    fireEvent.click(resyncBtn)
    await waitFor(() => expect(fx.resync).toHaveBeenCalledTimes(1))

    view.rerender(
      <RankSettingsV8 accountId="acc-2" status="loading" settings={null} onSaved={vi.fn()} onRetry={vi.fn()} readonly={false} onTopBand={vi.fn()} />,
    )
    view.rerender(
      <RankSettingsV8 accountId="acc-1" status="ready" settings={SETTINGS} onSaved={vi.fn()} onRetry={vi.fn()} readonly={false} onTopBand={vi.fn()} />,
    )

    fireEvent.click(await screen.findByRole('button', { name: /もう一度同期/ }))
    expect(fx.resync).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdResync.resolve({ success: true, data: SETTINGS })
      await Promise.resolve()
    })
  })
})
