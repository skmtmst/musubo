// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiBroadcast } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PageChromeProvider } from '@/components/shell/page-chrome'

const fx = vi.hoisted(() => ({
  get: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('id=bc-1'),
  usePathname: () => '/broadcasts/detail',
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, accounts: [{ id: 'account-a', name: '本店' }], loading: false }),
  useOptionalAccount: () => ({ selectedAccountId: 'account-a' }),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        get: fx.get,
        getInsight: vi.fn().mockResolvedValue({ success: false, error: 'none' }),
        recipients: vi.fn().mockResolvedValue({ success: true, data: { items: [], total: 0 } }),
        activity: vi.fn().mockResolvedValue({ success: true, data: [] }),
        approvalConfig: vi.fn().mockResolvedValue({ success: true, data: { enabled: false } }),
        approvalState: vi.fn().mockResolvedValue({ success: true, data: null }),
        approvalCandidates: vi.fn().mockResolvedValue({ success: true, data: [] }),
        preflight: vi.fn().mockResolvedValue({ success: true, data: { estimatedCount: 10, sampleRecipients: [] } }),
        notificationSettings: vi.fn().mockResolvedValue({ success: true, data: { notifyOnFailure: false } }),
      },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
      templates: { ...actual.api.templates, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      segments: { ...actual.api.segments, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { id: 'staff-1', role: 'owner' } }) },
    },
  }
})

import BroadcastForm from '@/components/broadcasts/broadcast-form'
import BroadcastDetailV8 from '@/v8/broadcast-detail/detail'
import BroadcastDetailPage from './detail/page'

const baseBroadcast = {
  id: 'bc-1',
  title: '週末セール告知',
  status: 'draft',
  messageType: 'text',
  messageContent: '本文',
  targetType: 'all',
  totalCount: 18,
  successCount: 0,
  scheduledAt: null,
  sentAt: null,
  version: 1,
  updatedAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  lineAccountId: 'account-a',
} as unknown as ApiBroadcast

beforeEach(() => {
  fx.get.mockReset().mockResolvedValue({ success: true, data: baseBroadcast })
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('一斉配信の作成画面ノードと詳細の更新競合帯', () => {
  it('作成画面はテーマ属性に依存せずFU2aUを描画する', () => {
    document.documentElement.dataset.theme = 'v7'
    const { container } = render(
      React.createElement(PageChromeProvider, null,
        React.createElement(BroadcastForm, {
          tags: [],
          scenarios: [],
          onCancel: vi.fn(),
          onSuccess: vi.fn(),
        } as never),
      ),
    )
    expect(container.querySelector('[data-design-node="FU2aU"]')).not.toBeNull()
  })

  it('詳細画面の競合帯は競合時のみQ28Gbと案内・読み直すボタンを出し、通常時は出さない', () => {
    const onReload = vi.fn()
    const props = {
      broadcast: baseBroadcast,
      insight: null,
      insightState: 'ready' as const,
      audienceLabel: '条件なし',
      accountName: '本店',
      tab: 'overview' as const,
      onSelectTab: vi.fn(),
      onExportCsv: vi.fn(),
      onReload,
      canEdit: true,
      contentRef: { current: null },
      approval: {
        state: null, busy: false, message: null, requesterName: null, approverName: null,
        candidates: [], messageSummary: null, canReRequest: false, reApproverId: '',
        reApprovalNote: '', onApproverChange: vi.fn(), onNoteChange: vi.fn(),
        onRequest: vi.fn(), onCancel: vi.fn(), onRemind: vi.fn(), onReject: vi.fn(), onApprove: vi.fn(),
      },
    }

    const normal = render(React.createElement(BroadcastDetailV8, { ...props, conflict: false } as never))
    expect(normal.container.querySelector('[data-design-node="Q28Gb"]')).toBeNull()
    normal.unmount()

    const conflicted = render(React.createElement(BroadcastDetailV8, { ...props, conflict: true, onConflictReload: onReload } as never))
    const band = conflicted.container.querySelector('[data-design-node="Q28Gb"]')
    expect(band).not.toBeNull()
    expect(band?.textContent).toContain('ほかの人が配信')
    expect(band?.textContent).toContain('この画面では書き換えません')
    fireEvent.click(screen.getByRole('button', { name: /最新を読み込んで続ける|読み直す/ }))
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('詳細ページで画面へ戻ったときに版が上がっていれば競合帯を表示する', async () => {
    fx.get
      .mockResolvedValueOnce({ success: true, data: { ...baseBroadcast, version: 1, updatedAt: '2026-12-01T00:00:00.000Z' } })
      .mockResolvedValueOnce({ success: true, data: { ...baseBroadcast, version: 2, updatedAt: '2026-12-01T01:00:00.000Z' } })

    const { container } = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastDetailPage)))
    await screen.findByText('週末セール告知')
    expect(container.querySelector('[data-design-node="Q28Gb"]')).toBeNull()

    window.dispatchEvent(new Event('focus'))
    await waitFor(() => {
      expect(container.querySelector('[data-design-node="Q28Gb"]')).not.toBeNull()
    })
  })
})
