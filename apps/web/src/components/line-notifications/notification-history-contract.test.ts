// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const mocks = vi.hoisted(() => ({
  deliveriesList: vi.fn(),
  deliveriesRetry: vi.fn(),
  customerList: vi.fn(),
  operatorList: vi.fn(),
  staffMe: vi.fn(),
  params: new URLSearchParams(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableRole = verifiedStaffRole('owner')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => mocks.params,
  usePathname: () => '/line-notifications',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  usePermissionLockReason: () => null,
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        me: mocks.staffMe,
      },
      lineNotifications: {
        ...actual.api.lineNotifications,
        list: mocks.customerList,
        operatorRules: { ...actual.api.lineNotifications.operatorRules, list: mocks.operatorList },
        deliveries: mocks.deliveriesList,
        retryDelivery: mocks.deliveriesRetry,
      },
    },
  }
})

import LineNotificationsPage from '@/app/line-notifications/page'
import RunsTab from '@/v8/settings/line-notifications/runs-tab'

beforeEach(() => {
  clearApiReadCache()
  mocks.params = new URLSearchParams()
  mocks.staffMe.mockResolvedValue({
    success: true,
    data: {
      id: 'staff-1', name: '店長', email: null, role: 'owner',
      lineLinked: false, twoFactorEnabled: false, isActive: true,
      permissionKeys: [], notificationPreferences: {}, inviteStatus: 'active',
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      assignedLineAccountId: null, canAccessDescendantAccounts: true,
    },
  })
  mocks.customerList.mockResolvedValue({ success: true, data: [] })
  mocks.operatorList.mockResolvedValue({ success: true, data: { items: [], summary: { total: 0, published: 0, draft: 0, recipients: 0 } } })
  mocks.deliveriesList.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'del-1', recipientType: 'customer', notificationName: '発送のお知らせ',
        source: 'EC連携', sourceEventId: 'ev-1', friendId: 'f-1', friendName: '山田太郎',
        orderNumber: 'NEN-1', channel: 'line', status: 'failed', reason: '送信失敗',
        receivedAt: '2026-10-01T01:00:00+09:00', acceptedAt: null, clickedAt: null,
        attemptCount: 2, recordVersion: 7, version: 1, retryAvailable: true,
      }],
      summary: { accepted: 0, failed: 1, excluded: 0, pending: 0 },
      coverage: { source: 'notification_delivery_ledger', unassignedHistoricalRowsExcluded: true, attemptHistoryAvailable: true, retryAvailable: true },
    },
    pagination: { total: 1, limit: 20, offset: 0 },
  })
  mocks.deliveriesRetry.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('LINE通知履歴の表示・再送・アカウント要求契約', () => {
  it('タブに「送れなかったもの」「記録」を置き、アカウント未選択時は一覧APIを呼ばない', async () => {
    render(React.createElement(LineNotificationsPage))
    expect(await screen.findByText('送れなかったもの')).toBeTruthy()
    expect(screen.getByText('記録')).toBeTruthy()
    cleanup()

    mocks.deliveriesList.mockClear()
    render(React.createElement(RunsTab, { lineAccountId: null, mode: 'history', canManage: true } as never))
    expect(mocks.deliveriesList).not.toHaveBeenCalled()
  })

  it('読込中・空・失敗をdata-list-stateで区別し、再試行可能な行からrecordVersion付きで再送APIを呼ぶ', async () => {
    mocks.deliveriesList.mockImplementationOnce(() => new Promise(() => {}))
    const loadingView = render(React.createElement(RunsTab, { lineAccountId: 'acc-1', mode: 'failures', canManage: true } as never))
    expect(loadingView.container.querySelector('[data-list-state="loading"]')).not.toBeNull()
    cleanup()

    mocks.deliveriesList.mockResolvedValueOnce({
      success: true,
      data: {
        items: [],
        summary: { accepted: 0, failed: 0, excluded: 0, pending: 0 },
        coverage: { source: 'notification_delivery_ledger', unassignedHistoricalRowsExcluded: true, attemptHistoryAvailable: true, retryAvailable: true },
      },
      pagination: { total: 0, limit: 20, offset: 0 },
    })
    const emptyView = render(React.createElement(RunsTab, { lineAccountId: 'acc-1', mode: 'failures', canManage: true } as never))
    await waitFor(() => expect(emptyView.container.querySelector('[data-list-state="empty"]')).not.toBeNull())
    cleanup()

    mocks.deliveriesList.mockRejectedValueOnce(new Error('network'))
    const errView = render(React.createElement(RunsTab, { lineAccountId: 'acc-1', mode: 'failures', canManage: true } as never))
    await waitFor(() => expect(errView.container.querySelector('[data-list-state="error"]')).not.toBeNull())
    cleanup()

    const detailView = render(React.createElement(RunsTab, { lineAccountId: 'acc-1', mode: 'failures' }))
    await screen.findByText('山田太郎')
    expect(document.body.textContent).not.toContain('届きました')
    expect(document.body.textContent).not.toContain('開きました')
    const detailBtn = detailView.container.querySelector('button[title$="の記録の詳細を開く"]') as HTMLButtonElement
    expect(detailBtn).not.toBeNull()
    fireEvent.click(detailBtn)
    fireEvent.click(await screen.findByRole('button', { name: '送信を再試行する' }))
    await waitFor(() => expect(mocks.deliveriesRetry).toHaveBeenCalledWith('del-1', expect.objectContaining({ expectedVersion: 7 })))
  })

  it('再送APIは対象IDの /retry 経路へPOSTする', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(`${init?.method ?? 'GET'} ${String(input)}`)
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const actualApi = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
    await actualApi.api.lineNotifications.retryDelivery('del-9', { lineAccountId: 'acc-1', expectedVersion: 3 } as never)
    expect(urls.some((u) => u.includes('POST') && u.includes('/api/line-notifications/deliveries/del-9/retry'))).toBe(true)
    void api
  })
})
