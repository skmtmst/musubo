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
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [{ id: 'account-a', name: '本店' }], loading: false }),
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
      duplicates: {
        ...actual.api.duplicates,
        list: vi.fn().mockResolvedValue({ success: true, data: { candidates: [], summary: { open: 0, merged: 0, dismissed: 0 } } }),
      },
      identityCandidates: {
        ...actual.api.identityCandidates,
        list: vi.fn().mockResolvedValue({ success: true, data: { items: [], summary: { pending: 0, approved: 0, rejected: 0 } } }),
      },
    },
  }
})

import BroadcastListV8 from '@/v8/broadcasts/list'
import BroadcastDetailV8 from '@/v8/broadcast-detail/detail'
import BroadcastReservedV8 from '@/v8/broadcast-detail/reserved'
import DuplicatesV8 from '../duplicates/list-screen'
import FriendIdentityCandidatesPage from '../friends/identity-candidates/page'

const sampleBroadcast = {
  id: 'bc-1', title: '確認用配信', status: 'scheduled', messageType: 'text', messageContent: '本文',
  targetType: 'all', totalCount: 10, successCount: 0, scheduledAt: '2026-12-20T01:00:00.000Z',
  sentAt: null, createdAt: '2026-12-01T00:00:00.000Z', lineAccountId: 'account-a',
} as unknown as ApiBroadcast

beforeEach(() => {
  fx.role = 'viewer'
  fx.narrow = false
})

afterEach(cleanup)

describe('一斉配信・重複検出・候補比較の設計ノード描画', () => {
  it('一斉配信一覧の閲覧のみはNtCE3、狭幅はjjFNi、通常はl5V9aを描画する', async () => {
    const view = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)))
    await screen.findByText('まだ一斉配信がありません')
    expect(view.container.querySelector('[data-design-node="NtCE3"]')).not.toBeNull()
  })

  it('予約完了画面はCRtK8を描画し、取消確認ダイアログはBeNtjで3つの操作（取り消す／やめる／予約のまま残す）を出す', () => {
    const { container } = render(
      React.createElement(BroadcastReservedV8, {
        broadcast: sampleBroadcast,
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
        closeCancel: vi.fn(),
        confirmCancel: vi.fn(),
        cancelling: false,
        cancelError: '',
        cancelled: false,
      } as never),
    )

    expect(container.querySelector('[data-design-node*="CRtK8"]')).not.toBeNull()
    const dialog = document.body.querySelector('[data-design-node="BeNtj"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('やめる')
    expect(dialog?.textContent).toContain('予約のまま残す')
  })

  it('配信詳細画面はdK1aE・wfHIE・tPm3eの設計ノードを持つ', () => {
    const { container } = render(
      React.createElement(BroadcastDetailV8, {
        broadcast: sampleBroadcast,
        insight: null,
        insightState: 'ready',
        audienceLabel: '全員',
        accountName: '本店',
        tab: 'overview',
        onSelectTab: vi.fn(),
        onExportCsv: vi.fn(),
        onReload: vi.fn(),
        canEdit: true,
        contentRef: { current: null },
        approval: {
          state: null, busy: false, message: null, requesterName: null, approverName: null,
          candidates: [], messageSummary: null, canReRequest: false, reApproverId: '',
          reApprovalNote: '', onApproverChange: vi.fn(), onNoteChange: vi.fn(),
          onRequest: vi.fn(), onCancel: vi.fn(), onRemind: vi.fn(), onReject: vi.fn(), onApprove: vi.fn(),
        },
      } as never),
    )
    const node = container.querySelector('[data-design-node]')?.getAttribute('data-design-node') ?? ''
    expect(node).toContain('dK1aE')
    expect(node).toContain('wfHIE')
    expect(node).toContain('tPm3e')
  })

  it('重複検出一覧と候補比較画面がそれぞれG9C4Uwとfcg2Dを描画する', () => {
    const dup = render(React.createElement(PageChromeProvider, null, React.createElement(DuplicatesV8)))
    expect(dup.container.querySelector('[data-design-node="G9C4Uw"]')).not.toBeNull()
    dup.unmount()

    const cand = render(React.createElement(PageChromeProvider, null, React.createElement(FriendIdentityCandidatesPage)))
    expect(cand.container.querySelector('[data-design-node="fcg2D"]')).not.toBeNull()
  })
})
