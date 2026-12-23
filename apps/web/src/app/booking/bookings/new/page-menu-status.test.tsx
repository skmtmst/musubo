// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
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

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/booking/bookings/new?menu=menu-ny')
  staffMe.mockResolvedValue({ success: true, data: { role: 'admin', permissionKeys: [] } })
  api.listMenuStaff.mockReturnValue(new Promise(() => {}))
  api.getCustomerContext.mockResolvedValue({ customer: null })
  api.previewReminders.mockResolvedValue({ reminders: [] })
  friendsList.mockResolvedValue({ success: true, data: { items: [] } })
})
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/') })

async function show() {
  render(<NewProxyBookingPage />)
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve() })
}
const menuField = () => {
  const found = [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('[aria-label="予約メニュー"]') || el.getAttribute('aria-label') === '予約メニュー' || el.querySelector('button')?.getAttribute('aria-label')?.includes('予約メニュー'))
  if (!found) throw new Error('予約メニューの欄が見つかりません')
  return found
}
const invalid = (el: HTMLElement) => el.querySelector('[aria-invalid="true"]') !== null

describe('代理予約の予約メニューの欄は、候補の読み込みの状態を分けて出す', () => {
  it('URLで渡したメニューは、候補を読み込み中なら赤くせず読み込み中と出す', async () => {
    api.listMenus.mockReturnValue(new Promise(() => {}))
    await show()
    expect(menuField().textContent).toContain('読み込み中')
    expect(invalid(menuField())).toBe(false)
  })
  it('候補を読み込めなかった時はそう出し、赤くしない', async () => {
    api.listMenus.mockRejectedValue(new Error('network'))
    await show()
    expect(menuField().textContent).toContain('予約メニューを読み込めませんでした')
    expect(invalid(menuField())).toBe(false)
  })
  it('読み込んだ候補に無い時は、選び直しを求める', async () => {
    api.listMenus.mockResolvedValue({ menus: [menu('menu-other', '別のメニュー')] })
    await show()
    expect(menuField().textContent).toContain('予約メニューは今は選べません')
    expect(invalid(menuField())).toBe(true)
  })
  it('読み込んだ候補にあれば名前を出す', async () => {
    api.listMenus.mockResolvedValue({ menus: [menu('menu-ny', '相談')] })
    await show()
    expect(menuField().textContent).toContain('相談')
    expect(invalid(menuField())).toBe(false)
  })
})
