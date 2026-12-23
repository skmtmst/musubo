// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  listMenus: vi.fn(), listMenuStaff: vi.fn(), getAvailability: vi.fn(), getCustomerContext: vi.fn(),
  previewReminders: vi.fn(), createProxyBooking: vi.fn(), getAlternatives: vi.fn(), createCustomer: vi.fn(),
}))
const friendsList = vi.hoisted(() => vi.fn())
const staffMe = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, bookingApi: api, api: { ...actual.api, friends: { ...actual.api.friends, list: friendsList }, staff: { ...actual.api.staff, me: staffMe } } }
})
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-ny', accounts: [{ id: 'account-ny', name: 'NY店' }] }) }))

import NewProxyBookingPage from './page'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'

const menu = (id: string, name: string) => ({ id, name, category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 8000, sort_order: 0, is_active: 1, auto_tag_id: null })

const staffRow = (id: string, name: string) => ({ id, display_name: name, role: null, profile_image_url: null, bio: null, is_designation_optional: 0, price: 8000, duration_minutes: 60 })
const DRAFT_KEY = 'booking:new-draft:account-ny'
function seedDraft(extra: Record<string, unknown> = {}) {
  window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
    phoneCustomer: true, customerName: '見本 143', customerPhone: '09000005678', petName: '', friend: null, customer: null,
    menuId: 'menu-ny', staffId: 'staff-x', date: '', time: '', customerNote: '',
    notification: { send_line_confirmation: true, day_before: false, hours_before: true }, ...extra,
  }))
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/booking/bookings/new')
  staffMe.mockResolvedValue({ success: true, data: { role: 'admin', permissionKeys: [] } })
  api.listMenus.mockResolvedValue({ menus: [menu('menu-ny', '相談')] })
  api.getAvailability.mockResolvedValue({ by_staff: [] })
  api.getCustomerContext.mockResolvedValue({ customer: null })
  api.previewReminders.mockResolvedValue({ reminders: [] })
  friendsList.mockResolvedValue({ success: true, data: { items: [] } })
})
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/') })

async function show() {
  render(<NewProxyBookingPage />)
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() })
}
const staffField = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('button[aria-label^="担当"]'))!

describe('代理予約でメニューを変えた時、前のメニューの担当を候補に残さない', () => {
  for (const state of ['loading', 'error'] as const) {
    it(`新しいメニューの担当を${state === 'loading' ? '読み込み中' : '読み込めなかった時'}は、前のメニューの担当を選べない`, async () => {
      api.listMenus.mockResolvedValue({ menus: [menu('menu-a', 'カット'), menu('menu-b', 'カラー')] })
      api.listMenuStaff.mockImplementation(async (_account: string, menuId: string) => {
        if (menuId === 'menu-a') return { staff: [staffRow('staff-a', '前のメニューの担当')] }
        if (state === 'loading') return new Promise(() => {})
        throw new Error('network')
      })
      seedDraft({ menuId: 'menu-a', staffId: '' })
      await show()
      fireEvent.click(staffField().querySelector('button')!)
      expect(await screen.findByText('前のメニューの担当')).toBeTruthy()
      fireEvent.click(screen.getAllByRole('button', { name: 'キャンセル' }).at(-1)!)
      await pickEntity('予約メニュー', 'カラー')
      for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
      fireEvent.click(staffField().querySelector('button')!)
      expect(screen.queryByText('前のメニューの担当')).toBeNull()
    })
  }
})
