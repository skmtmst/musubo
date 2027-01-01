// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dashboardNotificationDestination } from '@/components/dashboard/notification-summary'
import { notificationLinkLabel } from '@/v8/notifications/destination'

const fx = vi.hoisted(() => ({
  entryRoutesList: vi.fn(),
  shipments: vi.fn(),
  listRequests: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, loading: false }),
}))
vi.mock('@/lib/qr-image', () => ({
  qrToDataURL: vi.fn().mockResolvedValue('data:image/png;base64,'),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    bookingApi: {
      ...actual.bookingApi,
      listRequests: fx.listRequests,
    },
    api: {
      ...actual.api,
      entryRoutes: { ...actual.api.entryRoutes, list: fx.entryRoutesList },
      ecCommerce: { ...actual.api.ecCommerce, shipments: fx.shipments },
    },
  }
})

import QrDialog from '@/components/dashboard/qr-dialog'
import ShipmentPanel from '@/components/dashboard/shipment-panel'
import DashboardPage from '@/v8/dashboard/dashboard'

beforeEach(() => {
  fx.entryRoutesList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.shipments.mockReset().mockRejectedValue(new Error('INTERNAL_SQL_ERR'))
  fx.listRequests.mockReset().mockResolvedValue({
    requests: [{ id: 'req-bad', requestedDate: 'invalid-date', status: 'pending', customerName: '顧客' }],
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ダッシュボードのQR・出荷予定・通知遷移・予約明細の振る舞い', () => {
  it('QRダイアログはroutesを親から受け取れば追加でentryRoutes.listを呼ばない', () => {
    render(
      React.createElement(QrDialog, {
        open: true,
        onClose: vi.fn(),
        accountName: '本店',
        routes: [{ id: 'r1', name: '店頭QR', code: 'shop', url: 'https://example.com/r/shop' } as never],
      }),
    )
    expect(fx.entryRoutesList).not.toHaveBeenCalled()
  })

  it('出荷予定の取得失敗時は内部エラーを出さず定型文と再読込ボタンを出し、押すと再取得する', async () => {
    const { container } = render(React.createElement(ShipmentPanel, { accountId: 'account-a' }))
    await waitFor(() => {
      expect(container.textContent).toContain('出荷予定を読み込めませんでした。')
    })
    expect(container.textContent).not.toContain('INTERNAL_SQL_ERR')
    expect(container.textContent).not.toContain('取得できません')

    const retryBtn = screen.getByRole('button', { name: 'もう一度読み込む' })
    fireEvent.click(retryBtn)
    await waitFor(() => expect(fx.shipments).toHaveBeenCalledTimes(2))
  })

  it('未知の通知種別でも/updatesへ遷移先を返し、nullにしない', () => {
    expect(
      dashboardNotificationDestination({
        id: 'n1', eventType: 'unknown_future_kind', title: 'お知らせ', body: '', createdAt: '2026-12-01T00:00:00Z', read: false,
      } as never),
    ).toBe('/updates')
  })

  it('完了後の移動ができなかった知らせは、そのシナリオの詳細へ行く', () => {
    const notice = (metadata: Record<string, unknown> | null) => ({
      id: 'n1', eventType: 'scenario_move_unavailable', category: 'error', title: '', body: '', metadata, createdAt: '2026-12-01T00:00:00Z', isRead: false,
    } as never)
    expect(dashboardNotificationDestination(notice({ scenarioId: 'sc/1' }))).toBe('/scenarios/detail?id=sc%2F1')
    expect(dashboardNotificationDestination(notice({ scenarioId: null }))).toBe('/scenarios')
    expect(notificationLinkLabel(notice({ scenarioId: 'sc/1' }))).toBe('シナリオを開く')
  })

  it('最初のメッセージを送れなかった知らせは、選び直せる友だち追加URLの詳細へ行く', () => {
    const notice = (metadata: Record<string, unknown> | null) => ({
      id: 'n1', eventType: 'entry_first_message_unavailable', category: 'error', title: '', body: '', metadata, createdAt: '2026-12-01T00:00:00Z', isRead: false,
    } as never)
    expect(dashboardNotificationDestination(notice({ entryRouteId: 'r/1' }))).toBe('/inflow-links/detail?id=r%2F1')
    expect(dashboardNotificationDestination(notice(null))).toBe('/inflow-links')
    expect(notificationLinkLabel(notice({ entryRouteId: 'r/1' }))).toBe('友だち追加URLを開く')
  })

  it('ダッシュボードは予約明細を今日以降100件で取得し、壊れた日付でも画面を落とさない', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: false, error: 'none' }), { status: 404 }))
    render(React.createElement(DashboardPage))

    await waitFor(() => {
      expect(fx.listRequests).toHaveBeenCalledWith(
        'account-a',
        'all',
        expect.objectContaining({ limit: 100, from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) }),
      )
    })
    expect(document.body.textContent).not.toContain('Invalid Date')
  })
})
