// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  accountId: 'account-a',
  fetchApi: vi.fn(),
  overview: vi.fn(),
  orderDetail: vi.fn(),
  retry: vi.fn(),
  identities: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/ec-commerce',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
  useSettingsNavInline: () => {},
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { role: 'owner' } }) },
      featureSettings: { ...actual.api.featureSettings, visibility: vi.fn().mockResolvedValue({ success: true, data: {} }) },
      ecCommerce: {
        ...actual.api.ecCommerce,
        overview: fx.overview,
        orderDetail: fx.orderDetail,
        retryActionExecution: fx.retry,
        operationIdentityCandidates: fx.identities,
      },
    },
  }
})

import EcCommerceScreen from '@/v8/settings/ec-commerce/screen'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.accountId = 'account-a'
  fx.overview.mockReset().mockResolvedValue({
    success: true,
    data: { total: 1, processed: 1, identityPending: 0, failed: 0, skipped: 0, last24h: 1, lastReceivedAt: null, averageDeliverySeconds: null, latencySampleCount: 0, byType: [] },
  })
  fx.identities.mockReset().mockResolvedValue({ success: true, data: { summary: { unmatched: 0 } } })
  fx.fetchApi.mockReset().mockImplementation(async (url: string) => {
    if (url.includes('/api/ec-commerce/events')) {
      return {
        success: true,
        data: {
          items: [{
            id: 'act-1', eventId: 'ev-1', eventType: 'ec.order.confirmed', eventLabel: '注文完了',
            actionType: 'line_notification', ruleVersion: 'v1', status: 'succeeded', attemptCount: 1, maxAttempts: 3,
            errorCode: null, errorMessage: null, lastAttemptedAt: null, nextRetryAt: null, version: 1,
            receivedAt: '2026-12-01T00:00:00Z', orderNumber: 'NEN-9001', customerName: '注文太郎', friendId: 'f1',
            retryAvailable: false,
            order: {
              id: 'ord-1', externalOrderId: 'ext-9001', orderNumber: 'NEN-9001', customerName: '注文太郎',
              friendId: 'f1', status: 'current', providerStatus: '新規受付', currency: 'JPY', totalAmount: 3000,
              refundedAmount: null, orderedAt: '2026-12-01T00:00:00Z',
              orderLines: [{ productName: '鹿肉', quantity: 1, unitAmount: 3000 }],
            },
          }],
          total: 1,
          summary: { succeeded: 1, pending: 0, processing: 0, skipped: 0, retryable_failed: 0, permanent_failed: 0 },
        },
      }
    }
    return { success: true, data: { items: [], total: 0, summary: { succeeded: 0, pending: 0, processing: 0, skipped: 0, retryable_failed: 0, permanent_failed: 0 } } }
  })
  fx.orderDetail.mockReset().mockResolvedValue({
    success: true,
    data: {
      order: {
        id: 'ord-1', lineAccountId: 'account-a', externalOrderId: 'ext-9001', orderNumber: 'NEN-9001',
        customerId: 'c1', friendId: null, customerName: '注文太郎', status: 'current', providerStatus: '新規受付',
        currency: 'JPY', totalAmount: 3000, refundedAmount: null, orderedAt: '2026-12-01T00:00:00Z',
        detailUrl: null, version: 1, orderLines: [{ productName: '鹿肉', quantity: 1, unitAmount: 3000, imageUrl: null, detailUrl: null }],
      },
      events: [{
        id: 'ev-1', externalEventId: 'e1', eventType: 'ec.order.confirmed', status: 'failed',
        failureKind: 'delivery', receivedAt: '2026-12-01T00:00:00Z', processedAt: null,
        actions: [], dispatches: [{ subscriber: 'v6', status: 'failed', attemptCount: 1, updatedAt: '2026-12-01T00:00:00Z', failureKind: 'delivery', lastError: 'SECRET_RAW_SOCKET_ERR' }],
        deliveries: [],
      }],
      followUps: [],
      outcomes: { conversions: [], mileage: [], scores: [] },
    },
  })
  fx.retry.mockReset().mockResolvedValue({ success: true, data: {} })
})

afterEach(cleanup)

describe('注文の状況パネルの引き出し配線とアカウント切替', () => {
  it('行の操作から「注文の状況を見る」でDrawerを開いて詳細APIを呼び、生エラーを出さずアカウント切替で閉じる', async () => {
    const view = render(React.createElement(EcCommerceScreen, { tab: 'events' }))
    await screen.findByText('注文太郎')

    const row = screen.getByText('注文太郎').closest('tr') as HTMLElement
    fireEvent.click(row.querySelector('button') as HTMLButtonElement)
    const openItem = await screen.findByRole('menuitem', { name: '注文の状況を見る' })
    fireEvent.click(openItem)

    await waitFor(() => {
      expect(fx.orderDetail).toHaveBeenCalledWith('ord-1', 'account-a')
    })
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.body.textContent).not.toContain('SECRET_RAW_SOCKET_ERR')

    // アカウント切替で前のアカウントの注文引き出しを閉じる
    fx.accountId = 'account-b'
    view.rerender(React.createElement(EcCommerceScreen, { tab: 'events' }))
    await waitFor(() => {
      expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    })
  })
})
