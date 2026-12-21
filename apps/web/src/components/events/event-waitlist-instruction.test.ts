// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventDetail } from '@/lib/api'

const mocks = vi.hoisted(() => ({
  getEvent: vi.fn(),
  listSlots: vi.fn(),
  listEvents: vi.fn(),
  listOccurrenceSelector: vi.fn(),
  getOccurrenceApplicants: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams('id=ev-1'),
  usePathname: () => '/events',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    accounts: [{ id: 'acc-1', name: 'テスト店' }],
    selectedAccount: { id: 'acc-1', name: 'テスト店' },
    selectedAccountId: 'acc-1',
    loading: false,
  }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { list: async () => ({ success: true, data: [] }) },
      folders: { list: async () => ({ success: true, data: [] }) },
      featureSettings: { visibility: async () => ({ success: true, data: { features: { events: true } } }) },
    },
    eventsApi: {
      ...actual.eventsApi,
      getEvent: mocks.getEvent,
      listSlots: mocks.listSlots,
      listEvents: mocks.listEvents,
      listOccurrenceSelector: mocks.listOccurrenceSelector,
      getOccurrenceApplicants: mocks.getOccurrenceApplicants,
    },
  }
})

import EventForm from '@/v8/events/edit-form'
import EventsListV8 from '@/v8/events/list'
import EventBookingsV8 from '@/v8/events/bookings'

const eventDetail: EventDetail = {
  id: 'ev-1',
  name: '体験会',
  venue_name: null,
  venue_url: null,
  image_url: null,
  description: null,
  description_centered: 0,
  max_bookings_per_friend: null,
  requires_approval: 0,
  approval_deadline_hours: 24,
  cancel_deadline_hours_before: null,
  reminder_day_before_enabled: 1,
  reminder_hours_before: null,
  is_published: 1,
  sort_order: 0,
  confirmation_message_extra: null,
  reminder_message_extra: null,
  og_title: null,
  og_description: null,
  og_image_url: null,
  allow_waitlist: 1,
  waitlist_offer_hours: 12,
  version: 1,
} as unknown as EventDetail

beforeEach(() => {
  mocks.getEvent.mockResolvedValue(eventDetail)
  mocks.listSlots.mockResolvedValue({ items: [] })
  mocks.listEvents.mockResolvedValue({ items: [], total: 0 })
  mocks.listOccurrenceSelector.mockResolvedValue({
    items: [
      {
        id: 'occ-1',
        starts_at: '2026-12-10T10:00:00Z',
        ends_at: '2026-12-10T11:00:00Z',
        capacity: 10,
        booked_count: 10,
        waitlist_count: 1,
        status: 'open',
      },
    ],
  })
  mocks.getOccurrenceApplicants.mockResolvedValue({
    occurrence: {
      id: 'occ-1',
      event_id: 'ev-1',
      starts_at: '2026-12-10T10:00:00Z',
      ends_at: '2026-12-10T11:00:00Z',
      capacity: 10,
      booked_count: 10,
      waitlist_count: 1,
      status: 'open',
      version: 1,
    },
    snapshotId: 'snap-1',
    applicants: [],
    waitlist: [],
    counts: { confirmed: 10, pending: 0, waitlist: 1, cancelled: 0 },
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('キャンセル待ちの案内は自動繰上げの説明にそろえる', () => {
  it('公開設定フォームでは自動案内と本人承諾・手動案内を説明し、手動のみの説明を出さない', async () => {
    const { container } = render(React.createElement(EventForm, { eventId: 'ev-1' }))
    const publishTab = await screen.findByRole('tab', { name: /公開/ })
    publishTab.click()
    expect(await screen.findByText(/自動で案内が送られ/)).toBeTruthy()
    expect(container.textContent).toContain('本人が期限内に承諾すると確定します')
    expect(container.textContent).toContain('手動で次の方へ案内することもできます')
    expect(container.textContent).not.toContain('自動では繰り上げず')
  })

  it('イベント一覧の説明と申込者一覧のキャンセル待ち欄も自動案内として表示する', async () => {
    render(React.createElement(EventsListV8))
    const helpBtn = await screen.findByRole('button', { name: 'この画面の説明' })
    helpBtn.click()
    expect(await screen.findByText(/キャンセルが出たら、キャンセル待ちの人に自動で順番が回ります。/)).toBeTruthy()
    cleanup()

    const { container } = render(React.createElement(EventBookingsV8))
    expect(await screen.findByText(/空きが出たら先頭の方へ期限つきの案内を送ります/)).toBeTruthy()
    expect(container.textContent).not.toContain('自動では繰り上げず')
  })
})
