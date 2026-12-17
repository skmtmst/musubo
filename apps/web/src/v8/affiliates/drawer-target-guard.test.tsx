// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    archiveImpact: vi.fn(),
    getAffiliate: vi.fn(),
    archive: vi.fn(),
    reportV2: vi.fn(),
    links: vi.fn(),
    journeys: vi.fn(),
    settlementPreview: vi.fn(),
    listApprovals: vi.fn(),
    approveConversion: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('./display', async (original) => ({
  ...(await original<typeof import('./display')>()),
  listAllConversionApprovals: (...args: unknown[]) => fx.listApprovals(...args),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliates: {
        ...actual.api.affiliates,
        archiveImpact: (...args: unknown[]) => fx.archiveImpact(...args),
        get: (...args: unknown[]) => fx.getAffiliate(...args),
        archive: (...args: unknown[]) => fx.archive(...args),
        reportV2: (...args: unknown[]) => fx.reportV2(...args),
        links: (...args: unknown[]) => fx.links(...args),
        journeys: (...args: unknown[]) => fx.journeys(...args),
        settlementPreview: (...args: unknown[]) => fx.settlementPreview(...args),
      },
      conversionApprovals: {
        ...actual.api.conversionApprovals,
        approve: (...args: unknown[]) => fx.approveConversion(...args),
      },
    },
  }
})

import { AffiliateArchiveDialog } from './dialogs'
import AffiliateDrawer from './drawer'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.archiveImpact.mockResolvedValue({
    success: true,
    data: { activeLinks: 1, unsettledReward: 1000, pendingConversions: 0 },
  })
  fx.getAffiliate.mockResolvedValue({ success: true, data: { id: 'af-1', lineAccountId: 'acc-1' } })
  fx.reportV2.mockResolvedValue({ success: true, data: { conversions: 1, conversionsApproved: 1, conversionsPending: 1, revenue: 1000, confirmedReward: 100 } })
  fx.links.mockResolvedValue({ success: true, data: [] })
  fx.journeys.mockResolvedValue({ success: true, data: [], nextCursor: null })
  fx.settlementPreview.mockResolvedValue({ success: true, data: { affiliates: [] } })
  fx.listApprovals.mockResolvedValue({
    truncated: false,
    items: [
      { eventId: 'ev-1', affiliateId: 'af-1', conversionPointName: '初回購入', value: 1000, createdAt: '2026-10-01T00:00:00Z', offerName: '紹介案件', approvalStatus: 'pending' },
    ],
  })
})

afterEach(() => {
  cleanup()
})

describe('アフィリエイト引き出し・アーカイブ窓の対象切替時のロック保持と完了照合', () => {
  it('紹介アーカイブ窓で通信中に対象が変わっても古い完了で新しい窓を閉じず、元の対象へ戻しても通信完了まで二重送信しない', async () => {
    const holdArchiveA = deferred<{ success: boolean }>()
    fx.archive.mockReturnValue(holdArchiveA.promise)
    const onClose = vi.fn()
    const onChanged = vi.fn()

    const view = render(
      <AffiliateArchiveDialog target={{ id: 'af-a', name: '紹介者A' }} accountId="acc-a" onClose={onClose} onChanged={onChanged} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '紹介を止める' }))
    await waitFor(() => expect(fx.archive).toHaveBeenCalledTimes(1))

    view.rerender(
      <AffiliateArchiveDialog target={{ id: 'af-b', name: '紹介者B' }} accountId="acc-b" onClose={onClose} onChanged={onChanged} />,
    )
    await waitFor(() => expect(fx.archiveImpact).toHaveBeenCalledWith('af-b'))
    expect(screen.queryByRole('button', { name: '紹介を止める' })).not.toBeNull()

    view.rerender(
      <AffiliateArchiveDialog target={{ id: 'af-a', name: '紹介者A' }} accountId="acc-a" onClose={onClose} onChanged={onChanged} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: '紹介を止める' }))
    expect(fx.archive).toHaveBeenCalledTimes(1)

    view.rerender(
      <AffiliateArchiveDialog target={{ id: 'af-b', name: '紹介者B' }} accountId="acc-b" onClose={onClose} onChanged={onChanged} />,
    )
    await waitFor(() => expect(fx.archiveImpact).toHaveBeenCalledWith('af-b'))
    expect(screen.queryByRole('button', { name: '紹介を止める' })).not.toBeNull()
    onClose.mockClear()
    onChanged.mockClear()

    await act(async () => {
      holdArchiveA.resolve({ success: true })
      await Promise.resolve()
    })

    expect(onClose).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('紹介者詳細の引き出しで成果承認の通信中に引き出しが閉じられても古い再読込を走らせず、開き直しても通信完了まで二重送信しない', async () => {
    const holdApprove = deferred<{ success: boolean }>()
    fx.approveConversion.mockReturnValue(holdApprove.promise)
    const sharedLocks = new Set<string>()
    const onChanged = vi.fn()
    const affiliate = {
      id: 'af-1',
      name: '紹介者1',
      code: 'AF1',
      isActive: true,
      commissionRate: 0,
      rewardMode: 'fixed' as const,
      email: null,
      holdDays: null,
      payoutCycle: null,
      notifyOnConversion: false,
      friendId: null,
    }

    const view = render(
      <AffiliateDrawer
        affiliate={affiliate as never}
        accountId="acc-1"
        startInEdit={false}
        linkBaseUrl="https://example.com"
        readonly={false}
        onClose={vi.fn()}
        onChanged={onChanged}
        onStopRequest={vi.fn()}
        inFlightOps={sharedLocks}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
    await waitFor(() => expect(fx.approveConversion).toHaveBeenCalledTimes(1))

    view.unmount()
    const second = render(
      <AffiliateDrawer
        affiliate={affiliate as never}
        accountId="acc-1"
        startInEdit={false}
        linkBaseUrl="https://example.com"
        readonly={false}
        onClose={vi.fn()}
        onChanged={onChanged}
        onStopRequest={vi.fn()}
        inFlightOps={sharedLocks}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
    expect(fx.approveConversion).toHaveBeenCalledTimes(1)

    second.unmount()
    const reportCallsBeforeResolve = fx.reportV2.mock.calls.length
    onChanged.mockClear()

    await act(async () => {
      holdApprove.resolve({ success: true })
      await Promise.resolve()
    })

    expect(onChanged).not.toHaveBeenCalled()
    expect(fx.reportV2.mock.calls.slice(reportCallsBeforeResolve)).toEqual([])
  })
})
