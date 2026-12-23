// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  pageTitle: vi.fn(),
  settings: vi.fn(),
  columns: vi.fn(),
  flowMetrics: vi.fn(),
  columnMetrics: vi.fn(),
  deliveries: vi.fn(),
  birthdayCoupon: vi.fn(),
  testRecipients: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => {
  const base = (await import('@/test-utils/page-chrome-mock')).pageChromeMock()
  return { ...base, usePageTitle: mocks.pageTitle }
})
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-a', loading: false }) }))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        settings: mocks.settings,
        columns: mocks.columns,
        flowMetrics: mocks.flowMetrics,
        columnMetrics: mocks.columnMetrics,
        deliveries: mocks.deliveries,
        birthdayCoupon: mocks.birthdayCoupon,
      },
      accountSettings: {
        ...actual.api.accountSettings,
        getTestRecipients: mocks.testRecipients,
      },
    },
  }
})

import { statusLabel } from '@/lib/status-labels'
import NenCampaignsPage from './page'

beforeEach(() => {
  mocks.settings.mockResolvedValue({
    success: true,
    data: [
      {
        campaignKey: 'review_request',
        label: '口コミのお願い',
        category: 'ec',
        isEnabled: true,
        triggerEvent: 'ec.order.delivered',
        title: '口コミのお願い',
        bodyText: 'ご感想をお聞かせください',
        delayDays: 7,
        deliveryTime: '11:00',
        buttonLabel: '感想を書く',
        buttonUrl: 'https://example.com',
        imageUrl: '',
        dedupWindowDays: 30,
        excludeFormRespondents: true,
        afterActions: [],
        updatedAt: '2026-10-01T00:00:00Z',
      },
    ],
  })
  mocks.columns.mockResolvedValue({
    success: true,
    data: [
      { id: 'c1', externalId: null, slug: 'c1', title: '未配信コラム', category: null, excerpt: '', introText: '', articleUrl: '', deliveryStatus: 'draft', deliveryAt: null, targetMode: 'all', targetTagId: null, publishedAt: null, updatedAt: '2026-10-01T00:00:00Z' },
      { id: 'c2', externalId: null, slug: 'c2', title: '予約コラム', category: null, excerpt: '', introText: '', articleUrl: '', deliveryStatus: 'scheduled', deliveryAt: null, targetMode: 'all', targetTagId: null, publishedAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' },
      { id: 'c3', externalId: null, slug: 'c3', title: '待機コラム', category: null, excerpt: '', introText: '', articleUrl: '', deliveryStatus: 'queued', deliveryAt: null, targetMode: 'all', targetTagId: null, publishedAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' },
      { id: 'c4', externalId: null, slug: 'c4', title: '送信済みコラム', category: null, excerpt: '', introText: '', articleUrl: '', deliveryStatus: 'sent', deliveryAt: null, targetMode: 'all', targetTagId: null, publishedAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' },
    ],
    pagination: { total: 4 },
  })
  mocks.flowMetrics.mockResolvedValue({
    success: true,
    data: { flows: [], summary: { associatedConversions: 0, associatedConversionAmount: 0 } },
  })
  mocks.columnMetrics.mockResolvedValue({
    success: true,
    data: { columns: [] },
  })
  mocks.deliveries.mockResolvedValue({
    success: true,
    data: { items: [], summary: { sent: 0, failed: 0, pending: 0, unmetReasons: {} } },
  })
  mocks.birthdayCoupon.mockResolvedValue({
    success: true,
    data: { isEnabled: true, codePrefix: 'NENBDAY', benefitLabel: 'クーポン', discountAmount: 500, validityDays: 31, leapYearPolicy: 'feb28' },
  })
  mocks.testRecipients.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('V8 NEN配信の運用者向け文言', () => {
  it('画面名をNEN配信にそろえ、使えない操作やポイント表記を出さず、コラム状態を日本語で出す', async () => {
    const { container } = render(React.createElement(NenCampaignsPage))
    expect(await screen.findByText('口コミのお願い')).toBeTruthy()
    expect(mocks.pageTitle).toHaveBeenCalledWith('NEN配信')
    expect(container.textContent).not.toContain('フォロー配信')
    expect(container.textContent).not.toContain('ポイント')
    expect(container.querySelector('[title="準備中です"]')).toBeNull()
    for (const unused of ['マニュアル', '並び替え', 'フォルダを追加する']) {
      expect(screen.queryByRole('button', { name: unused })).toBeNull()
    }

    fireEvent.click(screen.getByRole('tab', { name: /コラム/ }))
    expect(await screen.findByText('未配信コラム')).toBeTruthy()
    for (const label of ['送っていない', '予約中', '配信待ち', '送信済み'].map(statusLabel)) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0)
    }
    for (const raw of ['draft', 'scheduled', 'queued', 'sent']) {
      expect(screen.queryByText(raw)).toBeNull()
    }
    expect(container.textContent).not.toContain('ポイント')
  })
})
