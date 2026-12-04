// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PageChromeProvider } from '@/components/shell/page-chrome'
// @ts-expect-error 画面確認用の見本データは素のJSで型定義を持たない。
import { BROADCAST_PREFLIGHT, BROADCAST_SAVED_VIEWS } from '../../../../../scripts/visual-qa/fixtures.mjs'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  savedViewsList: vi.fn(),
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
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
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
        list: fx.list,
        savedViews: { ...actual.api.broadcasts.savedViews, list: fx.savedViewsList },
      },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: vi.fn().mockResolvedValue({ success: true, data: { delivery: { quotaLimit: 100, quotaUsed: 0 } } }) },
    },
  }
})

import BroadcastListV8 from '@/v8/broadcasts/list'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.list.mockReset().mockResolvedValue({
    success: true,
    data: [],
    pagination: { total: 0, limit: 20, cursor: 0, nextCursor: null },
  })
  fx.savedViewsList.mockReset().mockResolvedValue({
    success: true,
    data: [
      { id: 'sv-legacy', name: '旧形式の予約中ビュー', filters: { statuses: ['scheduled'] } },
    ],
  })
})

afterEach(cleanup)

describe('一斉配信の保存検索と対象プレビュー見本', () => {
  it('旧形式の保存検索（statuses）を選ぶと新形式のscheduled絞り込みとして一覧を取り直す', async () => {
    render(React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)))
    await screen.findByText('まだ一斉配信がありません')

    const trigger = screen.getByRole('button', { name: /保存した検索/ })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole('menuitem', { name: '旧形式の予約中ビュー' }))

    await waitFor(() => {
      expect(fx.list).toHaveBeenLastCalledWith(expect.objectContaining({ displayStatus: 'scheduled' }))
    })
  })

  it('見本データの保存検索は新形式で定義され、代表者行はpictureUrlとsummaryを持つ', () => {
    const views = BROADCAST_SAVED_VIEWS as Array<{ name: string; filters: Record<string, unknown> }>
    const scheduledView = views.find((v) => v.filters.statusFilter === 'scheduled')
    expect(scheduledView?.filters).toEqual({
      titleQuery: '',
      statusFilter: 'scheduled',
      dateFrom: '',
      dateTo: '',
      folderFilter: '',
    })
    for (const view of views) {
      expect(view.filters).not.toEqual({ statuses: ['scheduled'] })
    }

    const preflight = BROADCAST_PREFLIGHT as {
      audience?: { representatives?: Array<{ pictureUrl: unknown; summary: unknown }> }
    }
    const samples = preflight.audience?.representatives ?? []
    expect(samples.length).toBeGreaterThan(0)
    expect(samples[0]).toMatchObject({ pictureUrl: null, summary: expect.any(String) })
  })
})
