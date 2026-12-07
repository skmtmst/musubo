// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  tab: 'customer',
  account: { selectedAccountId: 'account-a', loading: false },
  settings: vi.fn(),
  overview: vi.fn(),
  definitions: vi.fn(),
  metrics: vi.fn(),
  sendCounts: vi.fn(),
  operatorList: vi.fn(),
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
  useAccount: () => fx.account,
}))
vi.mock('@/components/layout/merged-tabs', () => ({
  default: () => null,
  useMergedTab: () => fx.tab,
}))
vi.mock('@/v8/settings/line-notifications/runs-tab', () => ({ default: () => null }))
vi.mock('@/v8/settings/line-notifications/operator-tab', () => ({ default: () => null }))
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
  }
})

import LineNotificationsPage from './page'

beforeEach(() => {
  fx.tab = 'customer'
  fx.account = { selectedAccountId: 'account-a', loading: false }
  fx.operatorList.mockReset().mockResolvedValue({ success: true, data: { summary: { total: 0 }, items: [] } })
  fx.settings.mockReset().mockResolvedValue({
    success: true,
    data: [
      {
        eventType: 'order.confirmed', label: '注文受付', isEnabled: true, title: '注文を受け付けました',
        introText: 'ご注文ありがとうございます。', outroText: '', category: 'order', buttonLabel: '注文を見る',
        buttonUrl: '', imageUrl: '', displayOrder: 0, fixedFields: ['注文番号', '商品名'], fixedPreview: '', updatedAt: '2026-12-01T00:00:00Z',
      },
      {
        eventType: 'order.shipped', label: '発送完了', isEnabled: false, title: '発送しました',
        introText: '商品を発送しました。', outroText: '', category: 'order', buttonLabel: '配送を見る',
        buttonUrl: '', imageUrl: '', displayOrder: 1, fixedFields: ['注文番号'], fixedPreview: '', updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
  })
  fx.overview.mockReset().mockResolvedValue({ success: true, data: { last24h: 3, failed: 0, byType: [] } })
  fx.definitions.mockReset().mockResolvedValue({
    success: true,
    data: [{
      id: 'def-1',
      lineAccountId: 'account-a',
      name: '注文受付',
      category: 'order',
      sourceEventType: 'order.confirmed',
      status: 'published',
      version: 2,
      currentVersionNumber: 1,
      draft: { title: '注文を受け付けました', introText: 'ご注文ありがとうございます。' },
      updatedAt: '2026-12-01T00:00:00Z',
    }],
  })
  fx.metrics.mockReset().mockResolvedValue({ success: true, data: { items: [] } })
  fx.sendCounts.mockReset().mockResolvedValue({
    success: true,
    data: {
      sentToday: 2,
      sentLast30d: 7,
      byEventType: [{ eventType: 'order.confirmed', today: 2, last30d: 7 }],
      period: { today: '2026-12-01', from30d: '2026-11-01', to: '2026-12-01' },
    },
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

describe('顧客へのお知らせ一覧と編集画面の実動作', () => {
  it('選択アカウント単位で全行をページ送りなしで表とスイッチに描画し、metrics は呼ばない', async () => {
    const { container } = render(React.createElement(LineNotificationsPage))
    await screen.findByRole('button', { name: '「注文受付」が起きたときの内容を編集' })
    expect(screen.getByRole('button', { name: '「発送完了」が起きたときの内容を編集' })).toBeTruthy()
    expect(screen.getByRole('table', { name: '顧客へのお知らせ' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: '注文受付のお知らせを出す・止める' })).toBeTruthy()
    expect(container.querySelector('[data-kpi-presentation]')).not.toBeNull()
    expect(screen.queryByRole('navigation', { name: /ページ/ })).toBeNull()

    await waitFor(() => expect(fx.settings).toHaveBeenCalledWith('account-a'))
    expect(fx.definitions).toHaveBeenCalledWith('account-a')
    expect(fx.sendCounts).toHaveBeenCalledWith('account-a')
    expect(fx.metrics).not.toHaveBeenCalled()
  })

  it('編集を開くと専用画面 Q55bb へ切り替わり、入力変更後に下書き保存と公開を分ける', async () => {
    render(React.createElement(LineNotificationsPage))
    const editBtn = await screen.findByRole('button', { name: '「注文受付」が起きたときの内容を編集' })
    fireEvent.click(editBtn)

    await waitFor(() => expect(document.body.querySelector('[data-design-node="Q55bb"]')).not.toBeNull())
    expect(document.body.textContent).toContain('いつ送りますか')
    expect(screen.getByRole('button', { name: '顧客へのお知らせを公開' })).toBeTruthy()
    const inputs = Array.from(document.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-design-node="Q55bb"] input, [data-design-node="Q55bb"] textarea'))
    fireEvent.change(inputs[0], { target: { value: '注文を受け付けました（更新）' } })
    expect(await screen.findByRole('button', { name: '下書きを保存する' })).toBeTruthy()
    expect(document.body.textContent).toContain('公開中の内容は変わりません')
  })
})
