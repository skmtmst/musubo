// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
const staffField = () => {
  const found = [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('button')?.getAttribute('aria-label') === '担当' || el.querySelector('[aria-label="担当"]'))
  if (!found) throw new Error('担当の欄が見つかりません')
  return found
}
const invalid = (el: HTMLElement) => el.querySelector('[aria-invalid="true"]') !== null

describe('代理予約の下書きの担当は、今は選べないと確かめた時だけ欄で知らせる', () => {
  it('一覧を読み終えて居ないと分かった時は、名前を添えて選び直しを求める', async () => {
    seedDraft({ staffName: '山田' })
    api.listMenuStaff.mockResolvedValue({ staff: [staffRow('staff-a', '担当A')] })
    await show()
    expect(document.body.textContent).toContain('下書きの担当（山田）は今は選べません。選び直してください。')
    expect(invalid(staffField())).toBe(true)
  })
  it('名前が分からない下書きでは、名前を作らずに知らせる', async () => {
    seedDraft()
    api.listMenuStaff.mockResolvedValue({ staff: [staffRow('staff-a', '担当A')] })
    await show()
    expect(document.body.textContent).toContain('下書きの担当は今は選べません。選び直してください。')
  })
  it('担当が1人もいないと分かった時も知らせる', async () => {
    seedDraft({ staffName: '山田' })
    api.listMenuStaff.mockResolvedValue({ staff: [] })
    await show()
    expect(document.body.textContent).toContain('下書きの担当（山田）は今は選べません。')
  })
  it('一覧を読み込み中は知らせず、下書きの担当も外さない', async () => {
    seedDraft({ staffName: '山田' })
    let resolve: (value: unknown) => void = () => {}
    api.listMenuStaff.mockReturnValue(new Promise((done) => { resolve = done }))
    await show()
    expect(document.body.textContent).not.toContain('今は選べません')
    await act(async () => { resolve({ staff: [staffRow('staff-x', '山田')] }) })
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
    expect(staffField().textContent).toContain('山田')
  })
  it('一覧を読み込めなかった時は「選べない」と言わない', async () => {
    seedDraft({ staffName: '山田' })
    api.listMenuStaff.mockRejectedValue(new Error('network'))
    await show()
    expect(document.body.textContent).not.toContain('今は選べません')
    expect(JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) ?? '{}').staffId).toBe('staff-x')
  })
  it('知らせている間も下書きには元の担当を残し、選び直すと知らせは消える', async () => {
    seedDraft({ staffName: '山田' })
    api.listMenuStaff.mockResolvedValue({ staff: [staffRow('staff-a', '担当A')] })
    await show()
    expect(JSON.parse(window.sessionStorage.getItem(DRAFT_KEY) ?? '{}').staffId).toBe('staff-x')
    fireEvent.click(staffField().querySelector('button')!)
    const dialog = (await screen.findAllByRole('dialog', { hidden: true })).at(-1)!
    fireEvent.click(within(dialog).getByRole('radio', { name: /担当A/, hidden: true }))
    const confirm = within(dialog).getAllByRole('button', { hidden: true }).find((button) => /選ぶ|決める|選択/.test(button.textContent ?? '') && !(button as HTMLButtonElement).disabled)
    if (confirm) fireEvent.click(confirm)
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
    expect(document.body.textContent).not.toContain('下書きの担当（山田）は今は選べません')
    expect(invalid(staffField())).toBe(false)
  })
  it('カレンダーで選んで来た担当が居ない時も、名前を添えて知らせる', async () => {
    window.history.replaceState(null, '', '/booking/bookings/new?menu=menu-ny&staff=%E4%BD%90%E8%97%A4')
    api.listMenuStaff.mockResolvedValue({ staff: [staffRow('staff-a', '担当A')] })
    await show()
    expect(document.body.textContent).toContain('カレンダーで選んだ担当（佐藤）は今は選べません。選び直してください。')
  })
})
