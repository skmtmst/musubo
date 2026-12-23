// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'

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
beforeEach(() => {
  vi.clearAllMocks()
  m.account = 'A'
  m.id = 'one'
  m.get.mockResolvedValue({ booking: booking('one', { status: 'confirmed' }) })
})

async function openEdit() {
  render(<Page />)
  await screen.findByText('oneメニュー')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '内容を変更する' })) })
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
}
const field = (label: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector(`[aria-label="${label}"]`) || el.querySelector('button')?.getAttribute('aria-label')?.includes(label))
  if (!found) throw new Error(`${label}の欄が見つかりません`)
  return found
}
const invalid = (el: HTMLElement) => el.querySelector('[aria-invalid="true"]') !== null

describe('予約の内容を変える時のメニュー・担当の欄は、候補の読み込みの状態を分けて出す', () => {
  it('メニューを読み込めなかった時はそう出し、赤くしない', async () => {
    m.listMenus.mockRejectedValue(new Error('network'))
    m.listMenuStaff.mockReturnValue(new Promise(() => {}))
    await openEdit()
    expect(field('予約メニュー').textContent).toContain('予約メニューを読み込めませんでした')
    expect(invalid(field('予約メニュー'))).toBe(false)
  })
  it('メニューが読み込んだ候補（0件）に無い時は、選び直しを求める', async () => {
    m.listMenus.mockResolvedValue({ menus: [] })
    m.listMenuStaff.mockReturnValue(new Promise(() => {}))
    await openEdit()
    expect(field('予約メニュー').textContent).toContain('予約メニューは今は選べません')
    expect(invalid(field('予約メニュー'))).toBe(true)
  })
  it('担当を読み込み中は、赤くせず読み込み中と出す', async () => {
    m.listMenus.mockResolvedValue({ menus: [menu('menu-one', 'oneメニュー')] })
    m.listMenuStaff.mockReturnValue(new Promise(() => {}))
    await openEdit()
    expect(field('担当').textContent).toContain('読み込み中')
    expect(invalid(field('担当'))).toBe(false)
  })
  it('担当を読み込めなかった時はそう出し、赤くしない', async () => {
    m.listMenus.mockResolvedValue({ menus: [menu('menu-one', 'oneメニュー')] })
    m.listMenuStaff.mockRejectedValue(new Error('network'))
    await openEdit()
    expect(field('担当').textContent).toContain('担当を読み込めませんでした')
    expect(invalid(field('担当'))).toBe(false)
  })
  it('担当が読み込んだ候補に無い時は、選び直しを求める', async () => {
    m.listMenus.mockResolvedValue({ menus: [menu('menu-one', 'oneメニュー')] })
    m.listMenuStaff.mockResolvedValue({ staff: [] })
    await openEdit()
    expect(field('担当').textContent).toContain('担当は今は選べません')
    expect(invalid(field('担当'))).toBe(true)
  })
  it('候補にあれば名前を出す', async () => {
    m.listMenus.mockResolvedValue({ menus: [menu('menu-one', 'oneメニュー')] })
    m.listMenuStaff.mockResolvedValue({ staff: [staff('staff', '担当A')] })
    await openEdit()
    expect(field('担当').textContent).toContain('担当A')
    expect(invalid(field('担当'))).toBe(false)
  })
})

describe('予約の内容を変える時にメニューを変えたら、前のメニューの担当を候補に残さない', () => {
  for (const state of ['loading', 'error'] as const) {
    it(`新しいメニューの担当を${state === 'loading' ? '読み込み中' : '読み込めなかった時'}は、前のメニューの担当を選べない`, async () => {
      m.listMenus.mockResolvedValue({ menus: [menu('menu-one', 'oneメニュー'), menu('menu-two', 'twoメニュー')] })
      m.listMenuStaff.mockImplementation(async (_account: string, menuId: string) => {
        if (menuId === 'menu-one') return { staff: [staff('staff', '前のメニューの担当')] }
        if (state === 'loading') return new Promise(() => {})
        throw new Error('network')
      })
      await openEdit()
      expect(field('担当').textContent).toContain('前のメニューの担当')
      await pickEntity('予約メニュー', 'twoメニュー')
      for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
      fireEvent.click(field('担当').querySelector('button')!)
      expect(screen.queryAllByText('前のメニューの担当').filter((el) => el.closest('[role="dialog"]'))).toHaveLength(0)
    })
  }
})
