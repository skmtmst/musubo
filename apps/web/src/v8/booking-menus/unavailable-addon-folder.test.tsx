// @vitest-environment happy-dom
import React, { useEffect } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BookingMenu } from '@/lib/api'
import { CustomerBookingCard, useMenuCustomerBooking } from './customer-booking'

vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: vi.fn(async () => ({ success: true, data: [{ id: 'regular', name: '定番', color: '#2563eb' }] })) } } }
})
const menu: BookingMenu = { id: 'current', name: '通常メニュー', folder_id: null, category_label: null, description: null, duration_minutes: 30, base_price: 1000, buffer_after_minutes: 0, price_mode: 'fixed', is_active: 1, sort_order: 0, auto_tag_id: null }
function Fixture() {
  const state = useMenuCustomerBooking(true)
  const { load } = state
  useEffect(() => { load({ ...menu, addon_menu_ids_json: '["unavailable"]' } as BookingMenu) }, [load])
  return <CustomerBookingCard accountId="a" state={state} menus={[menu]} selfId={null} readOnly={false} />
}
afterEach(cleanup)

it('使えなくなった追加メニューも未分類へ数え、選び直しは拒否する', async () => {
  render(<Fixture />)
  fireEvent.click(await screen.findByRole('button', { name: '追加メニュー：変更する' }))
  const dialog = screen.getByRole('dialog', { name: '追加メニューを選ぶ' })
  const unfiled = await within(dialog).findByRole('button', { name: /^未分類/ })
  expect(unfiled.textContent).toContain('2')
  fireEvent.click(unfiled)
  const unavailable = within(dialog).getByRole('checkbox', { name: /使えなくなったメニュー/ }) as HTMLInputElement
  expect(unavailable.checked).toBe(true)
  fireEvent.click(unavailable)
  expect(unavailable.checked).toBe(false)
  expect(unavailable.disabled).toBe(true)
  fireEvent.click(unavailable)
  expect(unavailable.checked).toBe(false)
  expect(within(dialog).getByRole('checkbox', { name: /通常メニュー/ })).toBeTruthy()
})
