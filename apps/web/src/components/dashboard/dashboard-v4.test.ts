// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import path from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultDashboardPreferences,
  normalizeDashboardPreferences,
  reorderDashboardItems,
  toggleDashboardItem,
} from './dashboard-editor'
import { activeUpcomingBookings } from './side-cards'
import { hasInboundSupportMark, summarizeTwoFactor } from './live-summary'
import {
  dashboardNotificationDestination,
  dashboardNotificationFilters,
  dashboardNotificationItems,
  isDashboardNotificationData,
  markDashboardNotificationRead,
} from './notification-summary'
import { formatDate } from './friend-trend-table'
import { resolveOfficialProfileUrl } from './qr-dialog'
import { dashboardFreshnessText } from './freshness'
import type { BookingRequest } from '@/lib/api'
import type { NotificationCenterData, StaffMember } from '@line-crm/shared'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'

const mocks = vi.hoisted(() => ({
  notifList: vi.fn(),
  notifMarkRead: vi.fn(),
  notifMarkAllRead: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className, onClick }: { children: React.ReactNode; href: string; className?: string; onClick?: React.MouseEventHandler }) =>
    React.createElement('a', { href, className, onClick }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/notifications',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      notifications: {
        ...actual.api.notifications,
        center: {
          ...actual.api.notifications.center,
          list: mocks.notifList,
          markRead: mocks.notifMarkRead,
          markAllRead: mocks.notifMarkAllRead,
        },
      },
    },
  }
})

import DashboardEditorV8 from '@/v8/dashboard/dashboard-editor'
import QrDialog from './qr-dialog'
import NotificationsListV8 from '@/v8/notifications/list'

function booking(id: string, startsAt: string, status = 'confirmed'): BookingRequest {
  return {
    id,
    friend_id: `friend-${id}`,
    booking_customer_id: null,
    starts_at: startsAt,
    ends_at: startsAt,
    status,
    customer_note: null,
    internal_note: null,
    price_at_booking: 0,
    menu_name: '相談',
    staff_name: '担当者',
    friend_name: 'テスト',
    requested_at: startsAt,
    decided_at: null,
    external_event_id: null,
  }
}

beforeEach(() => {
  mocks.notifList.mockResolvedValue({
    success: true,
    data: {
      items: [
        {
          id: 'n-1', eventType: 'account_health_danger', category: 'error',
          title: '接続を確認してください', body: '運用状態から確認してください。',
          metadata: null, isRead: false, createdAt: '2026-08-27T01:30:00.000Z',
        },
        {
          id: 'n-2', eventType: 'account_health_warning', category: 'error',
          title: '配信枠の上限に近づいています', body: '配信枠を確認してください。',
          metadata: null, isRead: false, createdAt: '2026-08-27T01:00:00.000Z',
        },
      ],
      counts: { all: 2, error: 2, update: 0, unread: 2 },
      unreadCount: 2,
      readScopes: {
        all: { before: '2026-08-27T01:30:00.000Z', maxRowId: 2, expectedCount: 2, token: 'all-2' },
        error: { before: '2026-08-27T01:30:00.000Z', maxRowId: 2, expectedCount: 2, token: 'error-2' },
        update: { before: '2026-08-27T01:30:00.000Z', maxRowId: 2, expectedCount: 0, token: 'update-0' },
      },
    },
  })
  mocks.notifMarkRead.mockResolvedValue({ success: true, data: {} })
  mocks.notifMarkAllRead.mockResolvedValue({ success: true, data: { updated: 1 } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ダッシュボードV8の実描画・設定・QR・通知契約', () => {
  it('編集パネルで反映・リセットでき、QRダイアログは画像ダウンロードとサイズ選択を描画する', async () => {
    const onApply = vi.fn()
    const onReset = vi.fn()
    render(React.createElement(DashboardEditorV8, {
      open: true,
      preferences: defaultDashboardPreferences(),
      onCancel: vi.fn(),
      onApply,
      onReset,
    }))
    expect(document.body.textContent).toContain('表示するカードと位置を変更します')
    fireEvent.click(screen.getByRole('button', { name: 'ダッシュボードに反映' }))
    expect(onApply).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '初期状態に戻す' }))
    const resetDialog = await screen.findByRole('alertdialog')
    const confirmBtn = resetDialog.querySelector('[data-dialog-action="danger"], [data-dialog-action="primary"]') as HTMLElement
    fireEvent.click(confirmBtn)
    expect(onReset).toHaveBeenCalledTimes(1)
    cleanup()

    render(React.createElement(QrDialog, {
      open: true,
      onClose: vi.fn(),
      baseLink: 'https://lin.ee/nen-official',
      officialProfileUrl: 'https://lin.ee/nen-official',
      accountName: '本店',
      visualReferenceQr: true,
      routes: [],
    }))
    expect(document.body.textContent).toContain('ダウンロード形式')
    expect(document.body.textContent).toContain('画像をダウンロード')
    expect(document.body.textContent).not.toContain('PNGをダウンロード')
    expect(screen.getByLabelText('友だち追加QRコード')).toBeTruthy()
    expect(readFileSync(path.join(process.cwd(), 'src/components/dashboard/qr-dialog.tsx'), 'utf8')).not.toContain("from 'qrcode'")
  })

  it('禁止パターン（generatedAt流用・流入元列復活・partialFailures未ガード）を残さない', () => {
    const pageSrc = readFileSync(path.join(process.cwd(), 'src/app/page.tsx'), 'utf8')
    const trendSrc = readFileSync(path.join(process.cwd(), 'src/components/dashboard/friend-trend-table.tsx'), 'utf8')
    expect(pageSrc).not.toContain('asOf={data?.generatedAt}')
    expect(pageSrc).not.toContain('data?.partialFailures.length')
    expect(trendSrc).not.toContain('row.sources')
    expect(trendSrc).not.toMatch(/<th[\s\S]*?流入元の内訳/)
    expect(dashboardFreshnessText('live', '2026-10-01T00:00:00Z')).toBeTruthy()
  })

  it('通知一覧は選択アカウントで取得・1件既読・まとめて既読後に再取得し、不完全応答を失敗扱いにする', async () => {
    render(React.createElement(NotificationsListV8))
    expect(await screen.findByText('接続を確認してください')).toBeTruthy()
    expect(mocks.notifList).toHaveBeenCalledWith('acc-1', expect.anything())

    const rowTarget = screen.getByText('接続を確認してください').closest('button, a, [role="button"], tr')
    if (rowTarget) fireEvent.click(rowTarget)
    await waitFor(() => expect(mocks.notifMarkRead).toHaveBeenCalledWith('n-1', 'acc-1'))
    const markAllBtn = screen.getByRole('button', { name: 'すべて既読にする' })
    mocks.notifList.mockClear()
    fireEvent.click(markAllBtn)
    const dialog = await screen.findByRole('dialog', { name: '通知をすべて既読にしますか？' })
    await within(dialog).findByText(/件を既読にします/)
    fireEvent.click(within(dialog).getByRole('button', { name: 'すべて既読にする' }))
    await waitFor(() => expect(mocks.notifMarkAllRead).toHaveBeenCalledWith('acc-1', 'all', expect.objectContaining({ token: 'all-2' })))
    await waitFor(() => expect(mocks.notifList).toHaveBeenCalled())
    expect(readFileSync(path.join(process.cwd(), 'src/v8/notifications/list.tsx'), 'utf8')).not.toContain('counts.unread - response.data')
  })

  it('基本QRはAPIのlin.ee短縮URLを優先し、旧WorkerだけbasicIdへ戻す', () => {
    expect(resolveOfficialProfileUrl('https://lin.ee/nen-official', '@nen')).toBe('https://lin.ee/nen-official')
    expect(resolveOfficialProfileUrl(undefined, 'nen')).toBe('https://line.me/R/ti/p/@nen')
    expect(resolveOfficialProfileUrl(null, 'nen')).toBeNull()
    expect(resolveOfficialProfileUrl(null, null)).toBeNull()
  })

  it('壊れた日付はNaN表示にせず元の文字列をそのまま出す', () => {
    expect(formatDate('2026-08-15')).toBe('8月15日(土)')
    expect(formatDate('not-a-date')).toBe('not-a-date')
    expect(formatDate('2026-08')).toBe('2026-08')
  })

  it('既存カードは表示し、追加候補と友だちの状態はOFFにする', () => {
    const preferences = defaultDashboardPreferences()
    expect(preferences.today.filter((item) => item.visible).map((item) => item.id)).toEqual([
      'today-inbox', 'today-photo-review', 'today-bookings', 'today-shipments',
    ])
    expect(preferences.main.filter((item) => item.visible).map((item) => item.id)).toEqual([
      'shipment', 'pending-inbox', 'friend-trend', 'friend-add',
    ])
    expect(preferences.right.filter((item) => item.visible).map((item) => item.id)).toEqual([
      'send-quota', 'operational-alerts', 'connection-status', 'support-mark-status',
      'upcoming', 'delivery-failures', 'monthly-delivery', 'recent-results',
    ])
    expect(preferences.right.find((item) => item.id === 'friend-status')?.visible).toBe(false)
  })

  it('古い保存設定へ新しいOFFカードを追加し、並べ替え・上限4枚切替ができる', () => {
    const normalized = normalizeDashboardPreferences({
      main: [{ id: 'friend-trend', visible: true }],
      right: [{ id: 'monthly-delivery', visible: true }],
    })
    expect(normalized.today).toEqual(defaultDashboardPreferences().today)
    expect(normalized.main[0]).toEqual({ id: 'friend-trend', visible: true })
    expect(normalized.right.find((item) => item.id === 'friend-status')).toEqual({ id: 'friend-status', visible: false })

    const items = defaultDashboardPreferences().today.map((item, index) => ({ ...item, visible: index !== 1 }))
    const reordered = reorderDashboardItems(items, 'today-shipments', 'today-inbox')
    expect(reordered.map((item) => item.id)).toEqual(['today-shipments', 'today-inbox', 'today-photo-review', 'today-bookings'])
    expect(reordered.find((item) => item.id === 'today-photo-review')?.visible).toBe(false)

    const five = [...defaultDashboardPreferences().today, { id: 'scenario-status' as const, visible: false }]
    const toggled = toggleDashboardItem(five, 'scenario-status', 4)
    expect(toggled.filter((item) => item.visible)).toHaveLength(4)
    expect(toggled.at(-1)).toEqual({ id: 'scenario-status', visible: false })
  })
})

describe('今後の予定・運用状況・通知要約の単体契約', () => {
  it('過去と取消済みを除き、開始が近い順にする', () => {
    const now = new Date('2026-08-20T00:00:00.000Z').getTime()
    const result = activeUpcomingBookings([
      booking('later', '2026-08-22T00:00:00.000Z'),
      booking('past', '2026-08-19T00:00:00.000Z'),
      booking('cancelled', '2026-08-20T03:00:00.000Z', 'cancelled'),
      booking('next', '2026-08-20T02:00:00.000Z'),
    ], now)
    expect(result.map((item) => item.id)).toEqual(['next', 'later'])
  })

  it('二段階認証の分母と受信時自動変更の判定が正しい', () => {
    const member = (id: string, twoFactorEnabled: boolean, isActive = true): StaffMember => ({
      id, name: id, email: null, role: 'staff', lineLinked: false, twoFactorEnabled, isActive,
      permissionKeys: [], notificationPreferences: {}, inviteStatus: 'active',
      createdAt: '2026-08-27T00:00:00.000Z', updatedAt: '2026-08-27T00:00:00.000Z',
      assignedLineAccountId: null, canAccessDescendantAccounts: false,
    })
    expect(summarizeTwoFactor([member('enabled', true), member('disabled', false), member('inactive', false, false)])).toEqual({ enabled: 1, total: 2 })
    expect(hasInboundSupportMark([{ autoOnInbound: false }, { autoOnInbound: true }])).toBe(true)
    expect(hasInboundSupportMark([{ autoOnInbound: false }])).toBe(false)
  })

  it('通知件数・データ検証・日本時間表示・既読更新・遷移先判定が正しい', () => {
    const data: NotificationCenterData = {
      items: [
        { id: 'danger', eventType: 'account_health_danger', category: 'error', title: '接続を確認してください', body: '運用状態から確認してください。', metadata: null, isRead: false, createdAt: '2026-08-27T01:30:00.000Z' },
        { id: 'recovered', eventType: 'account_health_recovered', category: 'update', title: '正常に戻りました', body: '接続が正常に戻りました。', metadata: null, isRead: false, createdAt: '2026-08-27T02:30:00.000Z' },
      ],
      counts: { all: 2, error: 1, update: 1, unread: 2 },
      unreadCount: 2,
    }
    expect(dashboardNotificationFilters(data)).toEqual([
      { id: 'all', label: 'すべて', count: 2 },
      { id: 'error', label: 'エラー', count: 1 },
      { id: 'update', label: 'アップデート', count: 1 },
    ])
    expect(dashboardNotificationFilters(null).map((f) => f.count)).toEqual([null, null, null])
    expect(isDashboardNotificationData(data)).toBe(true)
    expect(isDashboardNotificationData({})).toBe(false)
    expect(isDashboardNotificationData({ ...data, counts: undefined })).toBe(false)

    const selected: string[] = []
    const items = dashboardNotificationItems(data.items, (item) => selected.push(item.id))
    expect(items[0]).toMatchObject({ id: 'danger', filterId: 'error', unread: true, meta: '運用状態から確認してください。｜8月27日 10:30' })
    items[0].onSelect?.()
    expect(selected).toEqual(['danger'])

    const once = markDashboardNotificationRead(data, 'danger')
    expect(once.unreadCount).toBe(1)
    expect(markDashboardNotificationRead(once, 'danger')).toBe(once)

    // 運用状態は運営が代理で入っている時だけ開く。店の人はお知らせ一覧へ。
    expect(dashboardNotificationDestination(data.items[0])).toBe('/updates')
    rememberSessionSnapshot({ impersonation: { id: 'imp-1', tenantId: 't-1', mode: 'read' } as never, unfamiliarAt: null, stepUpMethod: 'none' })
    expect(dashboardNotificationDestination(data.items[0])).toBe('/emergency')
    forgetSessionSnapshot()
    expect(dashboardNotificationDestination({ ...data.items[1], eventType: 'broadcast.quota_short' })).toBe('/broadcasts')
    expect(dashboardNotificationDestination({ ...data.items[1], eventType: 'release' })).toBe('/updates')
    expect(dashboardNotificationDestination({ ...data.items[1], eventType: 'unknown' })).toBe('/updates')
  })
})
