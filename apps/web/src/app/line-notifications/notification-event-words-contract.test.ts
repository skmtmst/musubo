// @vitest-environment happy-dom
/*
 * LINE通知一覧で内部のイベントキー（ec.order.confirmed等）が本文にも title にも出ず、
 * 運用者の言葉（いつ・だれに）が表示されることを実描画で確かめる。
 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EcNotificationSetting } from '@/lib/api'

const fixture = vi.hoisted(() => ({
  settings: vi.fn(),
  overview: vi.fn(),
  operatorList: vi.fn(),
  definitions: vi.fn(),
  metrics: vi.fn(),
  quota: vi.fn(),
  sendCounts: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, replace: _replace, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/line-notifications',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', loading: false }),
}))
vi.mock('@/components/layout/merged-tabs', () => ({
  default: () => null,
  useMergedTab: () => 'customer',
}))
vi.mock('@/v8/settings/line-notifications/runs-tab', () => ({ default: () => null }))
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
  fetchApi: fixture.quota,
  api: {
    ecCommerce: { settings: fixture.settings, overview: fixture.overview, testSend: vi.fn() },
    accountSettings: { getTestRecipients: vi.fn() },
    staff: { me: vi.fn(async () => ({ success: true, data: { role: 'owner' } })) },
    lineNotifications: {
      operatorRules: { list: fixture.operatorList },
      definitions: fixture.definitions,
      metrics: fixture.metrics,
      sendCounts: fixture.sendCounts,
      updateDraft: vi.fn(),
      publishDefinition: vi.fn(),
      stopDefinition: vi.fn(),
      createDefinition: vi.fn(),
    },
  },
}))

import LineNotificationsPage from './page'

beforeEach(() => {
  vi.clearAllMocks()
  fixture.operatorList.mockResolvedValue({ success: true, data: { summary: { total: 0 }, items: [] } })
  fixture.overview.mockResolvedValue({ success: true, data: { last24h: 0, failed: 0, byType: [] } })
  fixture.metrics.mockResolvedValue({ success: true, data: { items: [] } })
  fixture.sendCounts.mockResolvedValue({ success: true, data: { items: [] } })
  fixture.quota.mockResolvedValue({ success: true, data: { quota: { state: 'available', total: 500, used: 10, remaining: 490, asOf: '2026-09-15T00:00:00Z' } } })
  fixture.definitions.mockResolvedValue({ success: true, data: [] })
  const rows: EcNotificationSetting[] = [
    {
      eventType: 'ec.order.confirmed',
      label: '注文確定',
      title: 'ご注文ありがとうございます',
      isEnabled: true,
      introText: '',
      outroText: '',
      category: 'order',
      buttonLabel: '',
      buttonUrl: '',
      imageUrl: '',
      displayOrder: 1,
      fixedFields: [],
      fixedPreview: '',
      updatedAt: '2026-10-01T00:00:00Z',
    },
  ]
  fixture.settings.mockResolvedValue({ success: true, data: rows })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('LINE通知の見出しは、内部のイベントキーを出さない', () => {
  it('eventType を本文にも title にも出さず、運用者の言葉を表示する', async () => {
    const { container } = render(React.createElement(LineNotificationsPage))
    expect(await screen.findByText('注文が確定したとき')).toBeTruthy()
    expect(container.textContent).not.toContain('ec.order.confirmed')
    const titles = [...container.querySelectorAll('[title]')].map((el) => el.getAttribute('title') ?? '')
    expect(titles.some((t) => t.includes('ec.order.confirmed'))).toBe(false)
    expect(container.textContent).toContain('その注文のお客さまだけ')
  })
})
