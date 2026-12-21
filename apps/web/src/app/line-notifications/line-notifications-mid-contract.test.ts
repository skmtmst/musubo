// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  tab: 'operator',
  operatorList: vi.fn(),
  definitions: vi.fn(),
  sendCounts: vi.fn(),
  metrics: vi.fn(),
  deliveries: vi.fn(),
  notificationRuns: vi.fn(),
  settings: vi.fn(),
  overview: vi.fn(),
  quota: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn() },
  params: new URLSearchParams(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  usePathname: () => '/line-notifications',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/components/layout/merged-tabs', () => ({
  default: () => null,
  useMergedTab: () => fx.tab,
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffIdentity: () => null,
  useStaffRole: () => 'owner',
  canManageRole: (role: string) => role === 'owner' || role === 'admin',
}))
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    status: number
    constructor(status: number) {
      super(`API error ${status}`)
      this.status = status
    }
  }
  return {
    ApiError,
    fetchApi: fx.quota,
    api: {
      ecCommerce: { settings: fx.settings, overview: fx.overview, testSend: vi.fn(), notificationRuns: fx.notificationRuns },
      accountSettings: { getTestRecipients: vi.fn() },
      staff: { me: vi.fn(async () => ({ success: true, data: { role: 'owner' } })) },
      lineNotifications: {
        operatorRules: { list: fx.operatorList },
        definitions: fx.definitions,
        metrics: fx.metrics,
        sendCounts: fx.sendCounts,
        deliveries: fx.deliveries,
        notificationRuns: fx.notificationRuns,
        retryDelivery: vi.fn(),
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import LineNotificationsPage from './page'
import OperatorTab from '@/v8/settings/line-notifications/operator-tab'
import RunsTab from '@/v8/settings/line-notifications/runs-tab'

beforeEach(() => {
  fx.tab = 'operator'
  fx.operatorList.mockReset().mockResolvedValue({
    success: true,
    data: {
      summary: { total: 4, active: 3, stopped: 1, recipients: 7, missingRecipients: 0, acceptedToday: 0, excludedToday: 0 },
      items: [{
        id: 'op-1', name: 'キャンセル通知', eventType: 'booking.canceled', status: 'published',
        isEnabled: true, recipientCount: 7, occurredToday: 0, conditions: { recipientLabel: '店長・スタッフ', scheduleLabel: 'いつでも' },
        updatedAt: '2026-12-01T00:00:00Z',
      }],
    },
  })
  fx.definitions.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.sendCounts.mockReset().mockResolvedValue({ success: true, data: { byEventType: [] } })
  fx.metrics.mockReset().mockResolvedValue({ success: true, data: { items: [] } })
  fx.settings.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.overview.mockReset().mockResolvedValue({ success: true, data: { last24h: 0, failed: 0, byType: [] } })
  fx.deliveries.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'run-1', recipientType: 'customer', notificationName: '注文受付', source: 'ec', sourceEventId: 'ev-1',
        friendId: 'f-1', friendName: '田中太郎', orderNumber: 'A-100', channel: 'line', status: 'sent',
        reason: null, receivedAt: '2026-12-01T00:00:00Z', acceptedAt: '2026-12-01T00:00:01Z',
        attemptCount: 1, retryAvailable: false, recordVersion: 1, nextRetryAt: null, clickedAt: null, version: 1, executionMode: 'automatic',
      }],
      summary: { failed: 0 },
      coverage: { source: 'notification_delivery_ledger' },
    },
    pagination: { total: 1, limit: 20, offset: 0 },
  })
  fx.notificationRuns.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'compat-1', recipientType: 'customer', notificationName: '互換取得の注文受付', source: 'ec', sourceEventId: 'ev-c1',
        friendId: 'f-1', friendName: '互換太郎', orderNumber: 'C-100', channel: 'line', status: 'failed',
        reason: '一時エラー', receivedAt: '2026-12-01T00:00:00Z', acceptedAt: null,
        attemptCount: 1, retryAvailable: true, recordVersion: 1, nextRetryAt: null, clickedAt: null, version: 1, executionMode: 'automatic',
      }],
      summary: { failed: 1 },
      coverage: { source: 'legacy_runs' },
    },
    pagination: { total: 1, limit: 20, offset: 0 },
  })
  fx.quota.mockReset().mockResolvedValue({
    success: true,
    data: { quota: { state: 'available', total: 500, used: 10, remaining: 490, asOf: '2026-12-01T00:00:00Z' } },
  })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('LINE通知タブ別のAPI取得・運用者実数・記録検索範囲の実動作', () => {
  it('運用者タブ一覧は固定値でなくAPIの summary 実数と件数帯を描画し、飾りページ送りを置かない', async () => {
    const { container } = render(
      React.createElement(OperatorTab, {
        lineAccountId: 'account-a',
        canManage: true,
        exportOpen: false,
        onExportClose: vi.fn(),
      }),
    )
    await screen.findByText('キャンセル通知')
    expect(container.textContent).not.toContain('うち止めている 2')
    expect(container.textContent).not.toContain('3つのチームに')
    expect(container.textContent).not.toContain('1　2　3')
    expect(container.textContent).toContain('4件中 1〜1件')
    expect(container.textContent).toContain('7')
  })

  it('記録タブは表示中のページ範囲のみ検索対象であると明記する', async () => {
    const { container } = render(React.createElement(RunsTab, { lineAccountId: 'account-a', mode: 'failures' }))
    await screen.findByText(/検索と絞り込みは表示中のページの中だけに効きます/)
    expect(container.textContent).toContain('検索と絞り込みは表示中のページの中だけに効きます。')
  })

  it('顧客タブ以外を開いている間は顧客定義・送信件数・metrics を取得しない', async () => {
    fx.tab = 'operator'
    render(React.createElement(LineNotificationsPage))
    await waitFor(() => expect(fx.operatorList).toHaveBeenCalled())
    expect(fx.definitions).not.toHaveBeenCalled()
    expect(fx.sendCounts).not.toHaveBeenCalled()
    expect(fx.metrics).not.toHaveBeenCalled()
  })

  it('記録取得は404のときだけ互換APIへ1回だけ切替え、再読み込みでも1要求ごとに重複呼び出ししない', async () => {
    fx.deliveries.mockRejectedValue(new ApiError(404, 'Not Found'))
    render(React.createElement(RunsTab, { lineAccountId: 'account-a', mode: 'failures' }))
    await screen.findByText('互換取得の注文受付')
    expect(fx.deliveries).toHaveBeenCalledTimes(1)
    expect(fx.notificationRuns).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '記録を再読み込み' }))
    await waitFor(() => expect(fx.deliveries).toHaveBeenCalledTimes(2))
    await screen.findByText('互換取得の注文受付')
    expect(fx.notificationRuns).toHaveBeenCalledTimes(2)
  })

  it.each([500, 403])('記録取得で %i エラーのときは互換APIへフォールバックしない', async (status) => {
    fx.deliveries.mockRejectedValue(new ApiError(status, `API error ${status}`))
    render(React.createElement(RunsTab, { lineAccountId: 'account-a', mode: 'failures' }))
    await waitFor(() => expect(fx.deliveries).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      expect(document.body.textContent).toMatch(/読み込めませんでした|権限/)
    })
    expect(fx.notificationRuns).not.toHaveBeenCalled()
  })
})
