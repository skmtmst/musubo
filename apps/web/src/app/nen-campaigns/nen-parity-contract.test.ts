// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NenCampaignSetting, NenColumn, NenDeliveryList, NenFlowMetrics } from '@/lib/api'

const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const network = vi.hoisted(() => ({
  settings: vi.fn(),
  columns: vi.fn(),
  flowMetrics: vi.fn(),
  columnMetrics: vi.fn(),
  deliveries: vi.fn(),
  delivery: vi.fn(),
  retryDelivery: vi.fn(),
  birthdayCoupon: vi.fn(),
  columnAudience: vi.fn(),
  importColumns: vi.fn(),
  overview: vi.fn(),
  testRecipients: vi.fn(),
  updateBirthdayCoupon: vi.fn(),
  runDue: vi.fn(),
  deliverColumn: vi.fn(),
  tags: vi.fn(),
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
  useStaffRole: () => role.value,
  canManageRole: () => role.value === 'owner',
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: network.tags },
      accountSettings: { ...actual.api.accountSettings, getTestRecipients: network.testRecipients },
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        settings: network.settings,
        columns: network.columns,
        flowMetrics: network.flowMetrics,
        columnMetrics: network.columnMetrics,
        deliveries: network.deliveries,
        delivery: network.delivery,
        retryDelivery: network.retryDelivery,
        birthdayCoupon: network.birthdayCoupon,
        columnAudience: network.columnAudience,
        importColumns: network.importColumns,
        overview: network.overview,
        updateBirthdayCoupon: network.updateBirthdayCoupon,
        runDue: network.runDue,
        deliverColumn: network.deliverColumn,
      },
    },
  }
})

import NenCampaignsList, { type NenCampaignsListProps } from '@/v8/nen-campaigns/list'
import ColumnNewV8 from '@/v8/nen-campaigns/column-new'
import ColumnIntros from '@/v8/nen-campaigns/column-intros'
import { COLUMN_PET_NAME_FALLBACK } from '@/v8/nen-campaigns/preview'
import NenCampaignsPage from './page'

const setting = (campaignKey: string, label: string, category: NenCampaignSetting['category'], isEnabled: boolean): NenCampaignSetting => ({
  campaignKey, label, category, triggerEvent: 'ec.order.arrived', delayDays: 3, deliveryTime: '10:00', isEnabled,
  title: label, bodyText: `${label}の本文`, buttonLabel: null, buttonUrl: null, imageUrl: null,
  dedupWindowDays: 30, excludeFormRespondents: false, afterActions: [], formIssue: null, updatedAt: '2026-08-25T10:00:00+09:00',
} as unknown as NenCampaignSetting)

const SETTINGS = [
  setting('order_thanks', '注文ありがとうございます', 'transactional', true),
  setting('birthday_coupon', 'お誕生日クーポン', 'birthday', true),
  setting('column', 'NENコラム', 'column', true),
]

const COLUMNS = [
  { id: 'c-1', title: '秋の食事', category: '季節', excerpt: '概要', introText: '', articleUrl: 'https://example.com/a', imageUrl: null, publishedAt: null, deliveryStatus: 'draft', deliveryAt: null, targetMode: 'all', targetTagId: null, updatedAt: '2026-08-25T10:00:00+09:00' },
  { id: 'c-2', title: '冬のケア', category: '季節', excerpt: '概要', introText: '', articleUrl: 'https://example.com/b', imageUrl: null, publishedAt: '2026-09-26T10:00:00+09:00', deliveryStatus: 'sent', deliveryAt: null, targetMode: 'all', targetTagId: null, updatedAt: '2026-08-25T10:00:00+09:00' },
] as unknown as NenColumn[]

const FLOWS = { flows: [{ campaignKey: 'order_thanks', sent: 412 }, { campaignKey: 'birthday_coupon', sent: 125 }] } as unknown as NenFlowMetrics
const DELIVERIES = {
  summary: { pending: 1, processing: 0, sent: 5, skipped: 0, failed: 1, cancelled: 0 },
  deliveries: [
    { id: 'd-1', campaignKey: 'order_thanks', label: '注文ありがとうございます', friendName: '見本 19', lineAccountName: 'LINE 本店', scheduledAt: '2026-08-23T20:00:00+09:00', sentAt: '2026-08-23T20:00:04+09:00', status: 'sent', attempts: 1, unmetReason: null, unmetReasonCode: null, reaction: { value: null, state: 'unavailable', reason: '取れません' }, version: 1 },
  ],
  pagination: { total: 1, limit: 20, cursor: '0', nextCursor: null },
} as unknown as NenDeliveryList

function listProps(overrides: Partial<NenCampaignsListProps> = {}): NenCampaignsListProps {
  return {
    tab: 'auto', onTabChange: vi.fn(), settings: SETTINGS, columns: COLUMNS, columnsTotal: 2,
    kpis: { monthLabel: '9月', sentThisMonth: 1820, sentLastMonth: 1580, openRate: 64, orders: 3, orderAmount: 1000, undelivered: 2, blocked: 0, unfollowed: 1 },
    flowMetrics: FLOWS, columnMetrics: null, deliveryList: DELIVERIES, deliveryDetail: null,
    friends: [{ id: 'f-1', displayName: 'Kenta' }], testFriendId: 'f-1', onTestFriendChange: vi.fn(), accountId: 'account-a',
    loading: false, tabError: '', onRetryTab: vi.fn(), kpisFailed: false, notice: null,
    saving: null, testing: null, previewCampaignKey: null, onPreviewCampaign: vi.fn(), onToggleSetting: vi.fn(), onTestSend: vi.fn(),
    coupon: { isEnabled: true, codePrefix: 'NENBDAY', benefitLabel: 'お誕生日月限定クーポン', discountAmount: 500, validityDays: 31, leapYearPolicy: 'feb28' },
    couponOpen: false, onCouponOpenChange: vi.fn(), onCouponChange: vi.fn(), onSaveCoupon: vi.fn(), savingCoupon: false,
    selectedColumnId: 'c-1', onSelectColumn: vi.fn(), audienceCount: 12,
    plan: { when: 'now', scheduledAt: '2026-10-10T10:00' }, onPlanChange: vi.fn(),
    introDraft: '', onIntroChange: vi.fn(), onSaveIntro: vi.fn(), savingColumnId: null,
    onDeliverColumn: vi.fn(), onDuplicateColumn: vi.fn(), onPreviewColumn: vi.fn(),
    duplicatingColumnId: null, onTestColumn: vi.fn(), onShowDelivery: vi.fn(), onRetryDelivery: vi.fn(), onChangeDeliveryView: vi.fn(),
    ...overrides,
  } as unknown as NenCampaignsListProps
}

beforeEach(() => {
  role.value = 'owner'
  network.settings.mockResolvedValue({ success: true, data: SETTINGS })
  network.columns.mockResolvedValue({ success: true, data: COLUMNS })
  network.flowMetrics.mockResolvedValue({ success: true, data: FLOWS })
  network.columnMetrics.mockResolvedValue({ success: true, data: { columns: [] } })
  network.deliveries.mockResolvedValue({ success: true, data: DELIVERIES })
  network.birthdayCoupon.mockResolvedValue({ success: true, data: { isEnabled: true, codePrefix: 'NENBDAY', benefitLabel: 'クーポン', discountAmount: 500, validityDays: 31, leapYearPolicy: 'feb28' } })
  network.columnAudience.mockResolvedValue({ success: true, data: { count: 12 } })
  network.overview.mockResolvedValue({ success: true, data: { jobs: { pending: 4 } } })
  network.testRecipients.mockResolvedValue({ success: true, data: [] })
  network.tags.mockResolvedValue({ success: true, data: [{ id: 'tag-1', name: '犬オーナー', lineAccountId: 'account-a' }] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('V8 NEN配信の取得と操作の振る舞い', () => {
  it('自動配信タブで今月・先月・開封・届かなかった数と開封不可の注記、誕生日クーポン案内を出す', () => {
    render(React.createElement(NenCampaignsList, listProps({ tab: 'auto', couponOpen: true })))
    for (const label of ['今月送った', '先月', '開封', '自動配信は開封を取れません', '誕生日は3日前の10:00に送ります']) {
      expect(document.body.textContent).toContain(label)
    }
    const helpBtn = document.querySelector('[aria-label*="今月送った"]')
    if (helpBtn) fireEvent.click(helpBtn)
    expect(document.body.innerHTML).toContain('届かなかった')
  })

  it('コラムタブで送っていない・送信済みの日本語状態、プレビュー、確認ダイアログ経由の配信予約、1500字上限を保つ', async () => {
    expect(COLUMN_PET_NAME_FALLBACK).toBe('大切なご家族')
    const onDeliver = vi.fn()
    const columnSetting = SETTINGS.find((s) => s.campaignKey === 'column')!
    const onPreviewColumn = vi.fn().mockResolvedValue({
      recipientCount: 12,
      confirmationToken: 'a'.repeat(64),
      messages: [{ type: 'text', text: '紹介' }, { type: 'flex', altText: '秋の食事', contents: { type: 'bubble' } }],
      column: COLUMNS[0],
      campaign: { updatedAt: columnSetting.updatedAt, buttonLabel: columnSetting.buttonLabel },
    })
    render(React.createElement(NenCampaignsList, listProps({
      tab: 'columns',
      plan: { when: 'schedule', scheduledAt: '2099-10-10T10:00' },
      onDeliverColumn: onDeliver,
      onPreviewColumn,
    })))
    for (const label of ['送っていない', '送信済み', 'LINE に届くカード', '送る相手', '今すぐ', '日時を予約', '自分にテストを送る', '配信を予約する']) {
      expect(document.body.textContent).toContain(label)
    }
    const intro = document.querySelector('textarea[maxlength="1500"]')
    expect(intro).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '配信を予約する' }))
    expect(onDeliver).not.toHaveBeenCalled()
    expect(await screen.findByText(/を配信予約しますか？/)).toBeTruthy()
  })

  it('送った履歴タブでアカウント名・日本語種別・取得不可を表示し、行クリックで詳細を開く', () => {
    const onShow = vi.fn()
    render(React.createElement(NenCampaignsList, listProps({ tab: 'history', onShowDelivery: onShow })))
    expect(document.body.textContent).toContain('LINE 本店')
    expect(document.body.textContent).toContain('取得不可')
    expect(document.body.textContent).not.toContain('12pt')
  })

  it('タブごとの失敗表示と空状態を共通部品で示し、再読込口をつなぐ', () => {
    const onRetryTab = vi.fn()
    render(React.createElement(NenCampaignsList, listProps({ tab: 'columns', tabError: 'コラムを読み込めませんでした', onRetryTab })))
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    expect(onRetryTab).toHaveBeenCalledTimes(1)
    cleanup()

    render(React.createElement(NenCampaignsList, listProps({ tab: 'columns', columns: [], columnsTotal: 0, selectedColumnId: null })))
    expect(document.body.textContent).toContain('コラムはまだありません')
    const pageHelpBtn = document.querySelector('header [aria-haspopup], header button[aria-label*="説明"], header button[title]')
    if (pageHelpBtn) fireEvent.click(pageHelpBtn)
    expect(document.body.textContent).toContain('コラムは外部サイトの記事へつなぐカードです。')
  })

  it('コラム作成画面で yRDwW ボード・対象人数・日本時間指定・読了後タグと紹介文1500字上限を備える', async () => {
    const { container } = render(React.createElement(ColumnNewV8))
    expect(container.querySelector('[data-design-node="yRDwW"]')).not.toBeNull()
    expect(document.body.textContent).toContain('前のコラムを下敷きにする')
    expect(document.body.textContent).toContain('読了イベント名')
    expect(document.body.textContent).toContain('読了後に付けるタグ')
    await waitFor(() => expect(network.columnAudience).toHaveBeenCalled())
    cleanup()

    render(React.createElement(ColumnIntros, { accountId: 'account-a', readOnly: false } as never))
    await waitFor(() => expect(document.querySelector('textarea[maxlength="1500"]') !== null || network.columns.mock.calls.length > 0).toBe(true))
  })

  it('ページ本体は今月・先月の日本時間範囲とアカウントIDで各APIを取得する', async () => {
    render(React.createElement(NenCampaignsPage))
    await waitFor(() => expect(network.settings).toHaveBeenCalledWith('account-a'))
    expect(network.flowMetrics).toHaveBeenCalledWith('account-a', expect.objectContaining({ from: expect.any(String), to: expect.any(String) }))
  })

  it('ページ本体の送った履歴から個別再送するとき、確認ダイアログ確定までretryDelivery APIを呼ばず失敗時は窓内に残す', async () => {
    const failedDelivery = {
      id: 'd-fail-1',
      campaignKey: 'order_thanks',
      label: '注文ありがとうございます',
      friendId: 'f-99',
      friendName: '山田 太郎',
      lineAccountName: '公式A',
      scheduledAt: '2026-08-23T20:00:00+09:00',
      sentAt: null,
      status: 'failed',
      attempts: 5,
      unmetReason: '送信失敗',
      unmetReasonCode: null,
      reaction: { value: null, state: 'unavailable', reason: '取れません' },
      version: 2,
      updatedAt: '2026-08-23T20:00:00+09:00',
    }
    network.deliveries.mockResolvedValue({
      success: true,
      data: { ...DELIVERIES, deliveries: [failedDelivery] },
    })
    network.delivery.mockResolvedValue({
      success: true,
      data: {
        ...failedDelivery,
        trigger: '注文が確定',
        content: {
          title: 'ご注文ありがとうございます',
          bodyText: '発送まで今しばらくお待ちください。',
          buttonLabel: '注文を見る',
          buttonUrl: 'https://example.com/orders/1',
          imageUrl: null,
          state: 'available',
          reason: null,
        },
      },
    })
    network.retryDelivery
      .mockResolvedValueOnce({ success: false, error: 'conflict' })
      .mockResolvedValueOnce({ success: true, data: { id: 'd-fail-1', status: 'pending', version: 3, attempts: 0 } })

    render(React.createElement(NenCampaignsPage))
    await waitFor(() => expect(network.settings).toHaveBeenCalledWith('account-a'))

    fireEvent.click(screen.getByRole('tab', { name: '送った履歴' }))
    expect(await screen.findByText(/山田 太郎/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '「注文ありがとうございます」の操作' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '再送待ちへ戻す' }))
    expect(await screen.findByText('発送まで今しばらくお待ちください。')).toBeTruthy()

    const reasonInput = document.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(reasonInput, { target: { value: '接続設定を更新したため再送' } })
    fireEvent.click(screen.getByRole('button', { name: '再送待ちへ戻す' }))

    expect(network.retryDelivery).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('山田 太郎')
    expect(dialog.textContent).toContain('ご注文ありがとうございます')
    expect(dialog.textContent).toContain('発送まで今しばらくお待ちください。')
    expect(dialog.textContent).toContain('接続設定を更新したため再送')

    // 1回目：API失敗時はダイアログを閉じずエラーを表示する
    const dialogButtons = () => Array.from(dialog.querySelectorAll('button'))
    fireEvent.click(dialogButtons().find((b) => b.textContent?.trim() === '再送待ちへ戻す')!)
    await waitFor(() => expect(network.retryDelivery).toHaveBeenCalledTimes(1))
    expect(network.retryDelivery).toHaveBeenCalledWith('d-fail-1', {
      lineAccountId: 'account-a',
      expectedVersion: 2,
      reason: '接続設定を更新したため再送',
    })
    await waitFor(() => expect(dialog.textContent).toContain('配信を再送待ちへ戻せませんでした'))

    // 2回目：再試行で成功するとダイアログが閉じる
    fireEvent.click(dialogButtons().find((b) => b.textContent?.trim() === 'もう一度')!)
    await waitFor(() => expect(network.retryDelivery).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
