// @vitest-environment happy-dom
/*
 * LINE通知の「送れなかった」KPIカードから失敗一覧タブへの導線・0件時の非リンク・
 * アカウント切替時の前集計クリアを、純粋関数と実描画の両方で確かめる。
 */
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canOpenCustomerNotificationKpi, customerNotificationKpis } from '@/v8/settings/line-notifications/customer-kpis'

const fx = vi.hoisted(() => ({
  accountId: 'account-a',
  tab: 'customer',
  failedOverride: undefined as number | null | undefined,
  onNavigate: null as ((href: string) => void) | null,
  settings: vi.fn(),
  overview: vi.fn(),
  operatorList: vi.fn(),
  definitions: vi.fn(),
  metrics: vi.fn(),
  quota: vi.fn(),
  sendCounts: vi.fn(),
}))

vi.mock('@/v8/settings/line-notifications/customer-kpis', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/v8/settings/line-notifications/customer-kpis')>()
  return {
    ...actual,
    customerNotificationKpis: (input: Parameters<typeof actual.customerNotificationKpis>[0]) =>
      actual.customerNotificationKpis(
        fx.failedOverride !== undefined ? { ...input, failed: fx.failedOverride } : input,
      ),
  }
})
vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, replace: _replace, onClick, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean; replace?: boolean }) =>
    React.createElement(
      'a',
      {
        href,
        ...props,
        onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
          onClick?.(event)
          if (fx.onNavigate) {
            event.preventDefault()
            fx.onNavigate(href)
          }
        },
      },
      children,
    ),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/line-notifications',
  useSearchParams: () => new URLSearchParams(fx.tab === 'failures' ? 'tab=failures' : ''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, loading: false }),
}))
vi.mock('@/v8/settings/line-notifications/runs-tab', () => ({
  default: ({ mode }: { mode: string }) => React.createElement('div', { 'data-testid': `runs-tab-${mode}` }, '送れなかったもの一覧'),
}))
vi.mock('@/v8/settings/line-notifications/operator-tab', () => ({ default: () => null }))
vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffIdentity: () => null,
  useStaffRole: () => 'owner',
  canManageRole: (role: string) => role === 'owner' || role === 'admin',
}))
vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    status: number
    constructor(status: number, message: string) { super(message); this.status = status }
  },
  fetchApi: fx.quota,
  api: {
    ecCommerce: { settings: fx.settings, overview: fx.overview, testSend: vi.fn() },
    accountSettings: { getTestRecipients: vi.fn() },
    staff: { me: vi.fn(async () => ({ success: true, data: { role: 'owner' } })) },
    lineNotifications: {
      operatorRules: { list: fx.operatorList },
      definitions: fx.definitions,
      metrics: fx.metrics,
      sendCounts: fx.sendCounts,
      updateDraft: vi.fn(),
      publishDefinition: vi.fn(),
      stopDefinition: vi.fn(),
      createDefinition: vi.fn(),
    },
  },
}))

import LineNotificationsPage from './page'

function NavigableLineNotificationsPage() {
  const [, setTick] = useState(0)
  fx.onNavigate = (href: string) => {
    const nextTab = new URL(href, 'http://localhost').searchParams.get('tab') ?? 'customer'
    fx.tab = nextTab
    setTick((n) => n + 1)
  }
  return React.createElement(LineNotificationsPage)
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'account-a'
  fx.tab = 'customer'
  fx.failedOverride = undefined
  fx.onNavigate = null
  fx.operatorList.mockResolvedValue({ success: true, data: { summary: { total: 0 }, items: [] } })
  fx.settings.mockResolvedValue({ success: true, data: [] })
  fx.overview.mockResolvedValue({ success: true, data: { last24h: 20, failed: 2, byType: [] } })
  fx.metrics.mockResolvedValue({ success: true, data: { items: [] } })
  fx.sendCounts.mockResolvedValue({ success: true, data: { sentToday: 20, sentLast30d: 300, byEventType: [] } })
  fx.quota.mockResolvedValue({
    success: true,
    data: { quota: { state: 'available', total: 500, used: 10, remaining: 490, asOf: '2026-09-15T00:00:00Z' } },
  })
  fx.definitions.mockResolvedValue({ success: true, data: [] })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
})

afterEach(() => {
  cleanup()
  fx.onNavigate = null
  vi.unstubAllGlobals()
})

describe('管理画面 LINE通知のKPIと失敗一覧リンク', () => {
  it('失敗が1件以上あるとき、数のカードに「見る」が出て、押すと失敗の一覧タブへ移る', async () => {
    const failed = customerNotificationKpis({
      ready: true, sentToday: 20, sentLast30d: 300, sentBreakdown: '注文 12・発送 8', failed: 2, quota: null,
    }).find((kpi) => kpi.label === '送れなかった')!
    expect(failed.href).toBe('/line-notifications?tab=failures')
    expect(canOpenCustomerNotificationKpi(failed)).toBe(true)

    fx.failedOverride = 2
    render(React.createElement(NavigableLineNotificationsPage))

    const failuresTab = await screen.findByRole('tab', { name: /送れなかったもの/ })
    expect(failuresTab.getAttribute('href')).toBe('/line-notifications?tab=failures')

    const seeLink = await screen.findByRole('link', { name: '見る' })
    expect(seeLink.getAttribute('href')).toBe('/line-notifications?tab=failures')
    const failedCard = seeLink.closest('[data-shared-part="kpi-card"], [data-shared-part="kpi-band"]') as HTMLElement
    expect(within(failedCard).getByText('送れなかった')).toBeTruthy()
    expect(failedCard.textContent).toContain('2')

    fireEvent.click(seeLink)
    expect(await screen.findByTestId('runs-tab-failures')).toBeTruthy()
  })

  it('0件のとき、読み込みが終わったあとに「見る」が出ない', async () => {
    const zero = customerNotificationKpis({
      ready: true, sentToday: 0, sentLast30d: 0, sentBreakdown: '', failed: 0, quota: null,
    }).find((kpi) => kpi.label === '送れなかった')!
    expect(zero.value).toBe(0)
    expect(canOpenCustomerNotificationKpi(zero)).toBe(false)

    fx.failedOverride = 0
    render(React.createElement(LineNotificationsPage))

    await waitFor(() => {
      const band = screen.getByText('送れなかった').closest('[data-shared-part="kpi-band"]')
      expect(band).not.toBeNull()
      expect(band!.textContent).toContain('300')
      expect(band!.textContent).toContain('0')
      expect(band!.textContent).not.toContain('取得中')
      expect(band!.querySelector('[aria-busy="true"]')).toBeNull()
    })
    expect(screen.queryByRole('link', { name: '見る' })).toBeNull()
  })

  it('数えていないものを0で埋めず、取得できた実値0や上限なし・取得不能を区別する', async () => {
    const unavailable = customerNotificationKpis({
      ready: false, sentToday: null, sentLast30d: null, sentBreakdown: '', failed: null, quota: null,
    })
    expect(unavailable.every((kpi) => kpi.value === null)).toBe(true)
    expect(unavailable.some(canOpenCustomerNotificationKpi)).toBe(false)

    const ready = customerNotificationKpis({
      ready: true, sentToday: 0, sentLast30d: 0, sentBreakdown: '', failed: 0,
      quota: { state: 'available', total: 500, used: 0, remaining: 500, asOf: '2026-09-15T00:00:00Z' },
    })
    expect(ready.find((kpi) => kpi.label === '今月の送信枠')?.valueText).toBe('0 / 500')

    const quotaUnavailable = customerNotificationKpis({
      ready: true, sentToday: 3, sentLast30d: 30, sentBreakdown: '注文 3', failed: 0,
      quota: { state: 'unavailable', total: null, used: null, remaining: null, asOf: null, reason: 'LINEから送信枠を取得できませんでした' },
    }).filter((kpi) => kpi.label.startsWith('今月'))
    expect(quotaUnavailable.map((kpi) => kpi.value)).toEqual([null])
    expect(quotaUnavailable.every((kpi) => kpi.note === 'LINEから送信枠を取得できませんでした')).toBe(true)

    const unlimited = customerNotificationKpis({
      ready: true, sentToday: 3, sentLast30d: 30, sentBreakdown: '注文 3', failed: 0,
      quota: { state: 'unlimited', total: null, used: 123, remaining: null, asOf: '2026-09-15T00:00:00Z' },
    })
    expect(unlimited.find((kpi) => kpi.label === '今月の送信枠')?.value).toBe('上限なし')

    fx.sendCounts.mockResolvedValue({ success: false, error: 'unavailable' })
    render(React.createElement(LineNotificationsPage))
    await waitFor(() => {
      const band = screen.getByText('送れなかった').closest('[data-shared-part="kpi-band"]')
      expect(band?.textContent).toContain('—')
    })
  })

  it('アカウント切替時に前の集計を捨て、遅れて返った古い応答を画面へ混ぜない', async () => {
    let resolveLateA!: (v: unknown) => void
    fx.sendCounts.mockImplementation((accountId?: string) => {
      if (accountId === 'account-a') return new Promise((resolve) => { resolveLateA = resolve })
      return Promise.resolve({ success: true, data: { sentToday: 2, sentLast30d: 12, byEventType: [] } })
    })
    const view = render(React.createElement(LineNotificationsPage))
    await waitFor(() => expect(fx.sendCounts).toHaveBeenCalledWith('account-a'))

    fx.accountId = 'account-b'
    view.rerender(React.createElement(LineNotificationsPage))
    await waitFor(() => expect(fx.sendCounts).toHaveBeenCalledWith('account-b'))
    await waitFor(() => expect(document.body.textContent).toContain('12'))

    await act(async () => {
      resolveLateA({ success: true, data: { sentToday: 999, sentLast30d: 8888, byEventType: [] } })
      await Promise.resolve()
    })
    expect(document.body.textContent).not.toContain('999')
    expect(document.body.textContent).not.toContain('8,888')
  })
})
