// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  fetchApi: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/events',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A', role: 'owner' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
      staff: { ...actual.api.staff, me: async () => ({ success: true, data: { id: 'me', role: 'owner', isActive: true } }) },
    },
  }
})

import EventsListV8 from '@/v8/events/list'

beforeEach(() => {
  const inThreeDays = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString()
  fx.fetchApi.mockReset().mockImplementation(async (url: string) => {
    if (url.includes('filter=pending')) return { items: [], total: 0 }
    return {
      items: [
        {
          id: 'ev-low',
          name: '春の体験会',
          is_published: 1,
          lifecycle_status: 'published',
          next_slot_starts_at: inThreeDays,
          total_capacity: 20,
          total_active: 1,
          active_seats: 1,
          slot_count: 1,
          pending_count: 0,
          waitlist_count: 0,
          upcoming_bookings: 1,
        },
      ],
      total: 1,
      kpi: {
        published_count: 1,
        upcoming_bookings: 1,
        pending_approval: 0,
        low_fill_count: 1,
        nearest_low_starts_at: inThreeDays,
      },
    }
  })
})

afterEach(cleanup)

describe('イベント予約の件数状態とキャンセル待ち案内', () => {
  it('次に声をかける回の残日数を案内へ出し、重複集計や終わった回を出さず、キャンセル待ち自動案内を表示する', async () => {
    const { container } = render(React.createElement(EventsListV8))
    expect(await screen.findByText('春の体験会')).toBeTruthy()
    expect(container.textContent).not.toContain('一覧の集計（表示のみ）')
    expect(container.textContent).not.toContain('終わった回')

    const helpBtn = screen.getByRole('button', { name: 'この画面の説明' })
    fireEvent.click(helpBtn)
    expect(await screen.findByText(/申し込みが少ないのは/)).toBeTruthy()
    expect(screen.getByText(/あと\d+日です/)).toBeTruthy()
    expect(screen.getByText(/キャンセルが出たら、キャンセル待ちの人に自動で順番が回ります。/)).toBeTruthy()
  })
})
