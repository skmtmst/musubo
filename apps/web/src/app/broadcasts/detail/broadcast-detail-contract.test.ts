// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PageChromeProvider } from '@/components/shell/page-chrome'

const fx = vi.hoisted(() => ({
  get: vi.fn(),
  getInsight: vi.fn(),
  analyticsBroadcasts: vi.fn(),
  approvalState: vi.fn(),
  role: 'owner' as 'owner' | 'viewer',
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
  useStaffRole: () => fx.role,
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
        getInsight: fx.getInsight,
        recipients: vi.fn().mockResolvedValue({ success: true, data: { items: [], total: 0 } }),
        activity: vi.fn().mockResolvedValue({ success: true, data: [] }),
        approvalConfig: vi.fn().mockResolvedValue({ success: true, data: { enabled: false } }),
        approvalState: fx.approvalState,
        approvalCandidates: vi.fn().mockResolvedValue({ success: true, data: [] }),
        preflight: vi.fn().mockResolvedValue({ success: true, data: { estimatedCount: 10, sampleRecipients: [] } }),
      },
      analytics: { ...actual.api.analytics, broadcasts: fx.analyticsBroadcasts },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { id: 'staff-1', role: 'owner' } }) },
    },
  }
})

import { ApiError } from '@/lib/api'
import BroadcastDetailPage from './page'

function makeBroadcast(over: Record<string, unknown> = {}) {
  return {
    id: 'bc-1',
    title: '初売りセール案内',
    status: 'sent',
    messageType: 'text',
    messageContent: 'セールのご案内',
    targetType: 'all',
    totalCount: 100,
    successCount: 95,
    scheduledAt: null,
    sentAt: '2026-12-01T01:00:00.000Z',
    createdAt: 'not-a-date',
    updatedAt: '2026-12-01T01:00:00.000Z',
    version: 1,
    lineAccountId: 'account-a',
    ...over,
  }
}

beforeEach(() => {
  fx.role = 'owner'
  fx.get.mockReset().mockResolvedValue({ success: true, data: makeBroadcast() })
  fx.getInsight.mockReset().mockResolvedValue({
    success: true,
    data: {
      deliveredCount: 95,
      openCount: 50,
      openRate: 0.526,
      clickCount: 10,
      clickRate: null,
      links: [{ id: 'lnk-1', url: 'https://example.com', clicks: 10, uniqueClicks: 8 }],
    },
  })
  fx.analyticsBroadcasts.mockReset()
  fx.approvalState.mockReset().mockResolvedValue({ success: true, data: null })
})

afterEach(cleanup)

describe('一斉配信詳細の画面振る舞い', () => {
  it('概要・宛先・記録のタブを持ち、保存済みインサイトを読み、壊れた日時をInvalid DateにせずCSV・複製・追送リンクを出す', async () => {
    const createObjectURL = vi.fn(() => 'blob:test')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))

    const { container } = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastDetailPage)))
    await screen.findByText('初売りセール案内')

    expect(screen.getByRole('tab', { name: '概要' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /宛先/ })).toBeTruthy()
    expect(screen.getByRole('tab', { name: /記録/ })).toBeTruthy()
    expect(fx.getInsight).toHaveBeenCalledWith('bc-1')
    expect(fx.analyticsBroadcasts).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Invalid Date')

    // 作り直しリンクと計測リンクあり時の追送リンク
    const links = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '')
    expect(links.some((href) => href.includes('/broadcasts/new?duplicateFrom=bc-1'))).toBe(true)
    expect(container.textContent).toContain('押していない人へ追送')

    // CSV書き出しで URL.revokeObjectURL が呼ばれる
    const csvBtn = screen.getByRole('button', { name: /CSV/ })
    fireEvent.click(csvBtn)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test')
  })

  it('404は配信なし、500は取得失敗＋再読込を表示し、再読込で取り直せる', async () => {
    fx.get.mockRejectedValueOnce(new ApiError(404, 'not found'))
    const nf = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastDetailPage)))
    await waitFor(() => {
      expect(nf.container.querySelector('[data-target-missing="not-found"]')).not.toBeNull()
    })
    nf.unmount()

    fx.get.mockRejectedValueOnce(new ApiError(500, 'boom')).mockResolvedValueOnce({ success: true, data: makeBroadcast() })
    const err = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastDetailPage)))
    const retry = await screen.findByRole('button', { name: /もう一度読み込む/ })
    expect(err.container.querySelector('[data-target-missing="error"]')).not.toBeNull()
    fireEvent.click(retry)
    expect(await screen.findByText('初売りセール案内')).toBeTruthy()
  })

  it('予約中は「に送り始めます」「まだ送っていません」を出し、進捗バーは送信中だけに出す', async () => {
    fx.get.mockResolvedValueOnce({
      success: true,
      data: makeBroadcast({ status: 'scheduled', scheduledAt: '2026-12-20T01:00:00.000Z', sentAt: null, successCount: 0 }),
    })
    const sched = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastDetailPage)))
    await screen.findByText('初売りセール案内')
    expect(sched.container.textContent).toContain('に送り始めます')
    expect(sched.container.textContent).toContain('送る前のため、まだありません')
    expect(sched.container.querySelector('[role="progressbar"]')).toBeNull()
    sched.unmount()

    fx.get.mockResolvedValueOnce({
      success: true,
      data: makeBroadcast({ status: 'draft', scheduledAt: null, sentAt: null, successCount: 0 }),
    })
    const draft = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastDetailPage)))
    await screen.findByText('初売りセール案内')
    expect(draft.container.textContent).toContain('まだ送っていません')
    expect(draft.container.querySelector('[role="progressbar"]')).toBeNull()
    draft.unmount()

    fx.get.mockResolvedValueOnce({
      success: true,
      data: makeBroadcast({ status: 'sending', sentAt: null, totalCount: 100, successCount: 40 }),
    })
    const sending = render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastDetailPage)))
    await screen.findByText('初売りセール案内')
    expect(sending.container.querySelector('[role="progressbar"]')).not.toBeNull()
  })
})
