import { favoriteFiltersMenu } from '@/test-utils/favorite-filters'
// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  tags: vi.fn(),
  scenarios: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/broadcasts',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => ({ allowed: true, loading: false, reason: null }),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: { ...actual.api.broadcasts, list: fx.list },
      tags: { ...actual.api.tags, list: fx.tags },
      scenarios: { ...actual.api.scenarios, list: fx.scenarios },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 1 }) },
      savedViews: { ...actual.api.savedViews, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import { PageChromeProvider } from '@/components/shell/page-chrome'
import BroadcastListV8 from '@/v8/broadcasts/list'

beforeEach(() => {
  verifiedStaffRole('owner')
  window.history.replaceState({}, '', '/broadcasts')
  fx.tags.mockReset().mockResolvedValue({ success: true, data: [{ id: 't1', name: 'VIP' }] })
  fx.scenarios.mockReset().mockResolvedValue({ success: true, data: [{ id: 's1', name: '初回案内' }] })
  fx.list.mockReset().mockResolvedValue({
    success: true,
    data: [{
      id: 'bc-1', title: '週末セール案内', status: 'draft', displayStatus: 'draft',
      targetType: 'all', recipientCount: 10, sentCount: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    }],
    pagination: { total: 1, limit: 20, offset: 0 },
    summary: { total: 1, sent: 0, scheduled: 0, draft: 1, failed: 0 },
  })
})

afterEach(cleanup)

describe('一斉配信の条件変更時の再取得範囲', () => {
  it('状態フィルタを切り替えても配信一覧だけを再取得し、タグとシナリオは取り直さない', async () => {
    const { container } = render(
      React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)),
    )
    await screen.findByText('週末セール案内')
    const initialListCalls = fx.list.mock.calls.length
    const initialTagCalls = fx.tags.mock.calls.length
    const initialScenarioCalls = fx.scenarios.mock.calls.length

    const draftBtn = Array.from(favoriteFiltersMenu().querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('下書き')) as HTMLButtonElement
    fireEvent.click(draftBtn)

    await waitFor(() => {
      expect(fx.list.mock.calls.length).toBeGreaterThan(initialListCalls)
    })
    expect(fx.tags.mock.calls.length).toBe(initialTagCalls)
    expect(fx.scenarios.mock.calls.length).toBe(initialScenarioCalls)
  })
})
