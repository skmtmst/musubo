// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    search: '',
    listAffiliates: vi.fn(),
    listOffers: vi.fn(),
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
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shared/managed-folder-panel', () => ({
  default: () => null,
  managedFolderNavRows: () => [],
  folderDotFor: () => null,
  useManagedFolders: () => ({ folders: [], loaded: true, error: null, reload: vi.fn() }),
}))
vi.mock('@/components/shared/detail-panel', () => ({
  useDetailPanelUrl: (param: string) => [new URLSearchParams(fx.search).get(param), vi.fn()],
}))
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
        list: (...args: unknown[]) => fx.listAffiliates(...args),
        allReport: vi.fn(async () => ({ success: true, data: [] })),
        archiveImpact: (...args: unknown[]) => fx.archiveImpact(...args),
        get: (...args: unknown[]) => fx.getAffiliate(...args),
        archive: (...args: unknown[]) => fx.archive(...args),
        reportV2: (...args: unknown[]) => fx.reportV2(...args),
        links: (...args: unknown[]) => fx.links(...args),
        journeys: (...args: unknown[]) => fx.journeys(...args),
        settlementPreview: (...args: unknown[]) => fx.settlementPreview(...args),
      },
      lineAccounts: {
        ...actual.api.lineAccounts,
        get: vi.fn(async () => ({ success: true, data: { id: 'acc-1', name: '本店', liffId: 'liff-1' } })),
      },
      affiliateOffers: {
        ...actual.api.affiliateOffers,
        list: (...args: unknown[]) => fx.listOffers(...args),
      },
      conversionApprovals: {
        ...actual.api.conversionApprovals,
        approve: (...args: unknown[]) => fx.approveConversion(...args),
      },
    },
  }
})

import AffiliatesV8 from './affiliates'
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
  fx.search = ''
  fx.listAffiliates.mockResolvedValue({
    success: true,
    data: [
      {
        id: 'af-1',
        name: '紹介者1',
        code: 'AF1',
        isActive: true,
        commissionRate: 0,
        rewardMode: 'fixed',
        email: null,
        holdDays: null,
        payoutCycle: null,
        notifyOnConversion: false,
        friendId: null,
      },
    ],
  })
  fx.listOffers.mockResolvedValue({ success: true, data: [] })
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

  it('実際の親ページ AffiliatesV8（key=tab）で紹介者詳細の成果承認通信中に別タブへ切り替えて戻っても approveConversion を2回呼ばない', async () => {
    vi.spyOn(await import('@/components/shared/toast'), 'notifyToast').mockImplementation(() => {})
    const holdApprove = deferred<{ success: boolean }>()
    fx.approveConversion.mockReturnValue(holdApprove.promise)
    fx.search = 'tab=affiliates&affiliate=af-1'
    window.history.replaceState(null, '', '/affiliates?tab=affiliates&affiliate=af-1')

    const view = render(<AffiliatesV8 />)
    fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
    await waitFor(() => expect(fx.approveConversion).toHaveBeenCalledTimes(1))

    // 別タブ（案件）へ切り替えて AffiliatorsTab を key=tab ごと破棄し、再び affiliates タブへ戻す
    fx.search = 'tab=offers'
    view.rerender(<AffiliatesV8 />)
    fx.search = 'tab=affiliates&affiliate=af-1'
    view.rerender(<AffiliatesV8 />)

    fireEvent.click(await screen.findByRole('button', { name: /認める/ }))
    expect(fx.approveConversion).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdApprove.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
