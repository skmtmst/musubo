// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PageChromeProvider } from '@/components/shell/page-chrome'
import type { ApiBroadcast } from '@/lib/api'

const fx = vi.hoisted(() => ({
  role: 'viewer' as 'owner' | 'viewer',
  narrow: false,
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/broadcasts',
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [{ id: 'account-a', name: '本店' }] }),
  useOptionalAccount: () => ({ selectedAccountId: 'account-a' }),
}))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => fx.narrow }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => fx.role,
}))
vi.mock('@/components/broadcasts/broadcast-form', () => ({ default: () => null }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        list: vi.fn().mockResolvedValue({ success: true, data: [], pagination: { total: 0, limit: 20, cursor: 0, nextCursor: null } }),
        savedViews: { ...actual.api.broadcasts.savedViews, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: vi.fn().mockResolvedValue({ success: true, data: { delivery: { quotaLimit: 100, quotaUsed: 0 } } }) },
    },
  }
})

import BroadcastListV8 from '@/v8/broadcasts/list'
import { CancelReservationDialog } from '@/v8/broadcast-detail/detail'
import BroadcastReservedV8 from '@/v8/broadcast-detail/reserved'

const scheduledBroadcast = {
  id: 'bc-1',
  title: '週末のお知らせ',
  status: 'scheduled',
  messageType: 'text',
  messageContent: '本文',
  targetType: 'all',
  totalCount: 50,
  successCount: 0,
  scheduledAt: '2026-12-20T01:00:00.000Z',
  sentAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  lineAccountId: 'account-a',
} as unknown as ApiBroadcast

beforeEach(() => {
  fx.role = 'viewer'
  fx.narrow = false
})

afterEach(cleanup)

describe('一斉配信の一覧ノードIDと予約取消確認ダイアログ', () => {
  it('一覧は閲覧のみではNtCE3、狭幅ではjjFNi、編集可ではl5V9aのノードIDを描く', async () => {
    fx.role = 'viewer'
    verifiedStaffRole('viewer')
    const viewerView = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)))
    await screen.findByText('まだ一斉配信がありません')
    expect(viewerView.container.querySelector('[data-design-node="NtCE3"]')).not.toBeNull()
    viewerView.unmount()

    fx.role = 'owner'
    verifiedStaffRole('owner')
    fx.narrow = true
    const narrowView = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)))
    await screen.findByText('まだ一斉配信がありません')
    expect(narrowView.container.querySelector('[data-design-node="jjFNi"]')).not.toBeNull()
    narrowView.unmount()

    fx.narrow = false
    const ownerView = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)))
    await screen.findByText('まだ一斉配信がありません')
    expect(ownerView.container.querySelector('[data-design-node="l5V9a"]')).not.toBeNull()
  })

  it('詳細と予約完了の取消確認窓はBeNtjを持ち、「予約のまま残す」を主ボタンにする', async () => {
    verifiedStaffRole('owner')
    const closeDetail = vi.fn()
    const detailView = render(
      React.createElement(CancelReservationDialog, {
        open: true,
        broadcastId: 'bc-1',
        accounts: [{ id: 'account-a', name: '本店' }],
        title: '週末のお知らせ',
        description: '予約を取り消すと下書きに戻ります。',
        busy: false,
        error: '',
        onConfirm: vi.fn(),
        onClose: closeDetail,
      }),
    )

    const detailDialog = document.body.querySelector('[data-design-node="BeNtj"]')
    expect(detailDialog).not.toBeNull()
    const keepBtn = screen.getByRole('button', { name: /予約のまま残す/ })
    expect(keepBtn.getAttribute('data-variant')).toBe('primary')
    fireEvent.click(keepBtn)
    expect(closeDetail).toHaveBeenCalledTimes(1)
    detailView.unmount()

    const closeCancel = vi.fn()
    render(
      React.createElement(BroadcastReservedV8, {
        broadcast: scheduledBroadcast,
        estimate: null,
        audienceLabel: '全員',
        approverName: null,
        accountName: '本店',
        notificationText: '',
        canEdit: true,
        testSend: vi.fn(),
        duplicate: vi.fn(),
        actionBusy: null,
        actionError: '',
        clearActionError: vi.fn(),
        cancelOpen: true,
        openCancel: vi.fn(),
        closeCancel,
        confirmCancel: vi.fn(),
        cancelling: false,
        cancelError: '',
        cancelled: false,
      } as never),
    )

    expect(document.body.querySelector('[data-design-node="BeNtj"]')).not.toBeNull()
    const reservedKeepBtn = screen.getByRole('button', { name: '予約のまま残す' })
    expect(reservedKeepBtn.getAttribute('data-variant')).toBe('primary')
    fireEvent.click(reservedKeepBtn)
    expect(closeCancel).toHaveBeenCalledTimes(1)
  })
})
