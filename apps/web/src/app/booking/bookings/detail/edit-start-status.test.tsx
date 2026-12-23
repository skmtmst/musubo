// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ account: 'A', id: 'one', get: vi.fn(), update: vi.fn(), decide: vi.fn(), listMenus: vi.fn(), listMenuStaff: vi.fn(), confirmation: undefined as undefined | (() => void), cancel: undefined as undefined | (() => void) }))

vi.mock('@/components/shared/confirm-dialog', async original => {
  const actual = await original<typeof import('@/components/shared/confirm-dialog')>()
  return { ...actual, default: (props: React.ComponentProps<typeof actual.default>) => {
    if (props.open && typeof props.title === 'string' && props.title.includes('この予約を')) { m.confirmation = props.onConfirm as () => void; m.cancel = props.onCancel }
    return <actual.default {...props} />
  } }
})
vi.mock('@/components/shell/page-chrome', async () => ({ ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(), usePageTitle: vi.fn() }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: m.account }),
}))
vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams({ id: m.id }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { staff: { me: async () => ({ success: true, data: { role: 'owner' } }) } },
  bookingApi: {
    ...(await import('@/test-utils/booking-visit-api-mock')).bookingVisitApiMock(),
    getBooking: m.get,
    decideRequest: m.decide,
    listMenus: m.listMenus,
    listMenuStaff: m.listMenuStaff,
    getAvailability: vi.fn(async () => ({ by_staff: [] })),
    updateBooking: m.update,
    retryCalendarSync: vi.fn(async () => ({ status: 'succeeded' })),
    retryNotification: vi.fn(async () => ({ status: 'succeeded' })),
    getAuditLogs: vi.fn(async () => ({ audit_logs: [] })),
  },
}))

const seen = vi.hoisted(() => [] as Array<{ label: string; value: string; options: number; status?: string }>)
vi.mock('@/components/shared/entity-select', async (original) => {
  const actual = await original<typeof import('@/components/shared/entity-select')>()
  return { ...actual, default: (props: { 'aria-label': string; value: string; options: unknown[]; candidatesStatus?: string }) => {
    seen.push({ label: props['aria-label'], value: props.value, options: props.options.length, status: props.candidatesStatus })
    return null
  } }
})

import Page from './page'

const booking = (name: string, overrides: Record<string, unknown> = {}) => ({
  id: name,
  menuId: `menu-${name}`,
  menuName: `${name}メニュー`,
  staffId: 'staff',
  staffName: '担当',
  status: 'requested',
  price: 0,
  startsAt: '2026-09-20T01:00:00Z',
  endsAt: '2026-09-20T02:00:00Z',
  requestedAt: '2026-09-19T01:00:00Z',
  source: 'liff',
  customer: {
    displayName: `${name}顧客`,
    isLineLinked: true,
    friendId: null,
    phone: null,
    bookingCustomerId: null,
    petName: null,
    tags: [],
    mileageBalance: null,
  },
  previousHandover: null,
  notificationPolicy: { send_line_confirmation: false, day_before: false, hours_before: false },
  history: [],
  operations: [],
  reminders: [],
  auditLogs: [],
  auditLogTotal: 0,
  lockVersion: 1,
  ...overrides,
})


const menu = (id: string, name: string) => ({ id, name, category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 0, sort_order: 0, is_active: 1, auto_tag_id: null })
const staff = (id: string, name: string) => ({ id, display_name: name, role: null, profile_image_url: null, bio: null, is_designation_optional: 0, price: 0, duration_minutes: 60 })


afterEach(cleanup)

it('変更を始めた直後から、候補が届くまでメニューと担当を読み終えた扱いにしない', async () => {
  m.account = 'A'
  m.id = 'one'
  m.get.mockResolvedValue({ booking: booking('one', { status: 'confirmed' }) })
  m.listMenus.mockReturnValue(new Promise(() => {}))
  m.listMenuStaff.mockReturnValue(new Promise(() => {}))
  render(<Page />)
  await screen.findByText('oneメニュー')
  seen.length = 0
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '内容を変更する' })) })
  const picked = seen.filter((entry) => entry.value !== '' && entry.options === 0 && (entry.label === '予約メニュー' || entry.label === '担当'))
  expect(picked.length).toBeGreaterThan(0)
  expect(picked.filter((entry) => entry.status === 'ready')).toEqual([])
})
