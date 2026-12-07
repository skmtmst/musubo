// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { NenCampaignSetting, NenDeliveryList } from '@/lib/api'

const calls = vi.hoisted(() => ({
  getTestRecipients: vi.fn(),
  friendsList: vi.fn(),
  settings: vi.fn(),
  deliveries: vi.fn(),
  flowMetrics: vi.fn(),
  columnMetrics: vi.fn(),
  columns: vi.fn(),
  birthdayCoupon: vi.fn(),
  columnAudience: vi.fn(),
  overview: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'>) => React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/nen-campaigns',
  useSearchParams: () => new URLSearchParams(''),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '公式A' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { ...actual.api.friends, list: calls.friendsList },
      accountSettings: { ...actual.api.accountSettings, getTestRecipients: calls.getTestRecipients },
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        settings: calls.settings,
        deliveries: calls.deliveries,
        flowMetrics: calls.flowMetrics,
        columnMetrics: calls.columnMetrics,
        columns: calls.columns,
        birthdayCoupon: calls.birthdayCoupon,
        columnAudience: calls.columnAudience,
        overview: calls.overview,
      },
    },
  }
})

import NenCampaignsPage from './page'
import NenCampaignsList, { type NenCampaignsListProps } from '@/v8/nen-campaigns/list'

const setting: NenCampaignSetting = {
  campaignKey: 'birthday_coupon', label: 'お誕生日クーポン', category: 'birthday',
  triggerEvent: 'birthday', delayDays: 0, deliveryTime: '10:00', isEnabled: true,
  title: 'お誕生日クーポン', bodyText: 'おめでとうございます', buttonLabel: null, buttonUrl: null, imageUrl: null,
  dedupWindowDays: 30, excludeFormRespondents: false, afterActions: [], formIssue: null, updatedAt: '2026-08-25T10:00:00+09:00',
} as unknown as NenCampaignSetting

const deliveries: NenDeliveryList = {
  summary: { pending: 2, processing: 1, sent: 4, skipped: 0, failed: 3, cancelled: 0 },
  deliveries: [
    { id: 'd-pending', campaignKey: 'birthday_coupon', label: 'お誕生日クーポン', friendName: '顧客A', lineAccountName: '公式A', scheduledAt: '2026-08-23T11:00:00Z', sentAt: null, status: 'pending', attempts: 0, unmetReason: null, unmetReasonCode: null, reaction: { value: null, state: 'unavailable', reason: '' }, version: 1 },
    { id: 'd-failed', campaignKey: 'birthday_coupon', label: 'お誕生日クーポン', friendName: '顧客B', lineAccountName: '公式A', scheduledAt: '2026-08-23T11:00:00Z', sentAt: null, status: 'failed', attempts: 1, unmetReason: null, unmetReasonCode: null, reaction: { value: null, state: 'unavailable', reason: '' }, version: 1 },
  ],
  pagination: { total: 2, limit: 20, cursor: '0', nextCursor: null },
} as unknown as NenDeliveryList

beforeEach(() => {
  calls.getTestRecipients.mockResolvedValue({ success: true, data: [] })
  calls.friendsList.mockResolvedValue({ success: true, data: [] })
  calls.settings.mockResolvedValue({ success: true, data: [setting] })
  calls.deliveries.mockResolvedValue({ success: true, data: deliveries })
  calls.flowMetrics.mockResolvedValue({ success: true, data: { flows: [] } })
  calls.columnMetrics.mockResolvedValue({ success: true, data: { columns: [] } })
  calls.columns.mockResolvedValue({ success: true, data: [] })
  calls.birthdayCoupon.mockResolvedValue({ success: true, data: { isEnabled: true, codePrefix: 'NEN', benefitLabel: 'クーポン', discountAmount: 500, validityDays: 31, leapYearPolicy: 'feb28' } })
  calls.columnAudience.mockResolvedValue({ success: true, data: { count: 0 } })
  calls.overview.mockResolvedValue({ success: true, data: { jobs: { pending: 2 } } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('NEN配信のテスト送信先とアカウント限定取得', () => {
  test('テスト送信先の候補は accountSettings.getTestRecipients から取得し friends.list を使わず、各APIを選択中アカウントで呼ぶ', async () => {
    render(React.createElement(NenCampaignsPage))
    await waitFor(() => expect(calls.getTestRecipients).toHaveBeenCalledWith('account-a'))
    expect(calls.friendsList).not.toHaveBeenCalled()
    expect(calls.settings).toHaveBeenCalledWith('account-a')
    expect(calls.flowMetrics).toHaveBeenCalledWith('account-a', expect.any(Object))
    expect(calls.birthdayCoupon).toHaveBeenCalledWith('account-a')
  })

  test('テスト送信先未登録時の設定リンク・配信履歴の日本語状態・誕生日案内・日本時間日時を表示する', () => {
    const props = {
      tab: 'history', onTabChange: vi.fn(), settings: [setting], columns: [], columnsTotal: 0,
      kpis: { monthLabel: '9月', sentThisMonth: 4, sentLastMonth: 2, openRate: null, orders: 0, orderAmount: 0, undelivered: 3, blocked: 0, unfollowed: 0 },
      flowMetrics: { flows: [] }, columnMetrics: null, deliveryList: deliveries, deliveryDetail: null,
      friends: [], testFriendId: '', onTestFriendChange: vi.fn(), accountId: 'account-a',
      loading: false, tabError: '', onRetryTab: vi.fn(), kpisFailed: false, notice: null,
      saving: null, testing: null, previewCampaignKey: null, onPreviewCampaign: vi.fn(), onToggleSetting: vi.fn(), onTestSend: vi.fn(),
      coupon: { isEnabled: true, codePrefix: 'NEN', benefitLabel: 'クーポン', discountAmount: 500, validityDays: 31, leapYearPolicy: 'feb28' },
      couponOpen: false, onCouponOpenChange: vi.fn(), onCouponChange: vi.fn(), onSaveCoupon: vi.fn(), savingCoupon: false,
      selectedColumnId: null, onSelectColumn: vi.fn(), audienceCount: null,
      plan: { when: 'now', scheduledAt: '2026-10-10T10:00' }, onPlanChange: vi.fn(),
      introDraft: '', onIntroChange: vi.fn(), onSaveIntro: vi.fn(), savingColumnId: null,
      onDeliverColumn: vi.fn(), onDuplicateColumn: vi.fn(), onPreviewColumn: vi.fn(),
      duplicatingColumnId: null, onTestColumn: vi.fn(), onShowDelivery: vi.fn(), onRetryDelivery: vi.fn(), onChangeDeliveryView: vi.fn(),
    } as unknown as NenCampaignsListProps

    render(React.createElement(NenCampaignsList, props))
    expect(document.body.textContent).toContain('これから送ります')
    expect(document.body.textContent).toContain('届きませんでした')
    expect(document.body.textContent).not.toContain('予定：2026-08-23T11:00:00Z')
    cleanup()

    render(React.createElement(NenCampaignsList, { ...props, tab: 'auto', couponOpen: true }))
    expect(document.body.textContent).toContain('誕生日は3日前の10:00に送ります')
    expect(document.body.textContent).not.toContain('誕生日月の1日に自動送信')
    cleanup()

    render(React.createElement(NenCampaignsList, { ...props, tab: 'columns', columns: [{ id: 'c1', title: 'コラム1', category: '季節', excerpt: '', introText: '', articleUrl: 'https://example.com', imageUrl: null, publishedAt: null, deliveryStatus: 'draft', deliveryAt: null, targetMode: 'all', targetTagId: null, updatedAt: '2026-08-25T10:00:00+09:00' }] as never, columnsTotal: 1, selectedColumnId: 'c1' }))
    expect(document.body.textContent).toContain('テスト送信先が未登録です')
    expect(document.querySelector('a[href*="/accounts/detail?id=account-a"]')).not.toBeNull()
  })
})
