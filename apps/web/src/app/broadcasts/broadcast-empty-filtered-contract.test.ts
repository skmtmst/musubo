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
  fx.tags.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.scenarios.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.list.mockReset().mockImplementation(async (params?: { displayStatus?: string }) => {
    if (params?.displayStatus === 'scheduled') {
      return { success: true, data: [], pagination: { total: 0, limit: 20, offset: 0 }, summary: { total: 1, sent: 0, scheduled: 0, draft: 1, failed: 0 } }
    }
    return {
      success: true,
      data: [{
        id: 'bc-1', title: '春のお知らせ下書き', status: 'draft', displayStatus: 'draft',
        targetType: 'all', recipientCount: 10, sentCount: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      }],
      pagination: { total: 1, limit: 20, offset: 0 },
      summary: { total: 1, sent: 0, scheduled: 0, draft: 1, failed: 0 },
    }
  })
})

afterEach(cleanup)

describe('一斉配信の絞り込み0件表示', () => {
  it('絞り込み結果が0件のときは条件に合うものがありませんと条件を外すを出し、新規作成誘導を出さない', async () => {
    const { container } = render(
      React.createElement(PageChromeProvider, null, React.createElement(BroadcastListV8)),
    )
    await screen.findByText('春のお知らせ下書き')

    const scheduledBtn = Array.from(favoriteFiltersMenu().querySelectorAll('[role="menuitem"]')).find((b) => b.textContent?.includes('予約中')) as HTMLButtonElement
    fireEvent.click(scheduledBtn)

    await screen.findByText('条件に合うものがありません')
    expect(screen.getByRole('button', { name: '条件を外す' })).toBeTruthy()
    expect(container.textContent).not.toContain('条件に該当する配信はありません')
    expect(container.textContent).not.toContain('絞り込みを変えるか、新しく作成してください。')
  })
})
