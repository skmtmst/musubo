// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(), reservationsDay: vi.fn(), monthPages: vi.fn(), floors: vi.fn(), openingHours: vi.fn(),
  mediaLinks: vi.fn(), previewClosure: vi.fn(), createClosure: vi.fn(),
}))
const google = vi.hoisted(() => ({ profile: vi.fn(), proposeClosureHours: vi.fn() }))
const account = vi.hoisted(() => ({ id: 'account-1' }))
const role = vi.hoisted(() => ({ value: 'owner' as string | null, inventory: true }))
const newLock = vi.hoisted(() => ({ reason: null as string | null }))

vi.mock('@/lib/api/helpers/reservation-board', async original => ({ ...await original<typeof import('@/lib/api/helpers/reservation-board')>(), allBoardPages: fixture.monthPages }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => '/restaurant-test/reservations', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: account.id, accounts: [] }) }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: 'restaurant' }, stale: false }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/restaurant-google-api', () => ({ restaurantGoogleApi: google }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffIdentity: () => ({ id: 'staff-1' }), useStaffRole: () => role.value, canManageRole: (value: string | null) => value === 'owner' || value === 'admin' }))
vi.mock('@/lib/staff-capability', async original => {
  const actual = await original<typeof import('@/lib/staff-capability')>()
  return { ...actual, canEditFeature: (href: string, value: string | null) => href === '/restaurant-test/inventory' ? role.inventory && value !== null : actual.canEditFeature(href, value as never) }
})
vi.mock('@/components/shared/style-gate', async original => ({ ...await original<typeof import('@/components/shared/style-gate')>(), useNewBookingLockReason: () => newLock.reason }))

import ReservationsPage from './reservations'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { snapshotOf } from '../booking-kit/test-data'

const saved = { id: 'closure-1', storeId: 'store-1', startDate: '2026-10-12', endDate: '2026-10-12', allDay: true, startTime: null, endTime: null, kind: 'temporary_closed', memo: null, tableIds: [], createdBy: null, createdByName: null, createdAt: '', updatedAt: '', version: 1 }
let closures: Array<typeof saved>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  account.id = 'account-1'; role.inventory = true; newLock.reason = null; closures = []
  role.value = verifiedStaffRole('owner')
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: [], reservationTotal: 0 }) })
  fixture.monthPages.mockResolvedValue([])
  fixture.floors.mockResolvedValue({ success: true, data: [] })
  fixture.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })), version: 1, updatedBy: null, updatedAt: null } })
  fixture.reservationsDay.mockImplementation(async () => ({ data: { date: '', reservations: [], closures } }))
  fixture.mediaLinks.mockResolvedValue({ data: [] })
  fixture.previewClosure.mockResolvedValue({ data: { reservations: [], waitlistCount: 0, conflicts: [], confirmationSnapshot: 'preview-token' } })
  fixture.createClosure.mockImplementation(async () => { closures = [saved]; return { data: { closure: saved, reservations: [{}, {}], waitlistCount: 0 } } })
  google.profile.mockRejectedValue(new Error('offline'))
})
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/restaurant-test/reservations'); clearToastsForTest(); verifiedStaffRole(null); forgetSessionSnapshot(); vi.useRealTimers(); vi.clearAllMocks() })

const LABEL = '休業日・貸切を登録する'
const openMenu = async () => {
  const more = await screen.findByRole('button', { name: /予約台帳.*操作/ })
  await waitFor(() => expect((screen.getAllByRole('button', { name: '予約を入れる' })[0] as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(more)
  return screen.findByRole('menuitem', { name: new RegExp(LABEL) })
}
const openWindow = async () => { fireEvent.click(await openMenu()); return screen.findByRole('dialog', { name: '臨時休業・貸切を足す' }) }

it('台帳で開いている日を入れて、休業日・貸切の窓を開く。主ボタンは「予約を入れる」の1つのまま', async () => {
  window.history.replaceState(null, '', '/restaurant-test/reservations?date=2026-10-12')
  render(<ReservationsPage />)
  const dialog = await openWindow()
  expect(within(dialog).getByRole('button', { name: 'はじめの日' }).textContent).toContain('10月12日')
  expect(within(dialog).getByRole('button', { name: 'おわりの日' }).textContent).toContain('10月12日')
  await waitFor(() => expect(fixture.previewClosure).toHaveBeenCalledWith('account-1', expect.objectContaining({ storeId: 'store-1', startDate: '2026-10-12', endDate: '2026-10-12' })))
  expect(screen.getByRole('button', { name: '予約を入れる', hidden: true }).getAttribute('data-variant')).toBe('primary')
})

it('過ぎた日を開いている時は、今日を入れて開く', async () => {
  window.history.replaceState(null, '', '/restaurant-test/reservations?date=2026-10-08')
  render(<ReservationsPage />)
  const dialog = await openWindow()
  expect(within(dialog).getByRole('button', { name: 'はじめの日' }).textContent).toContain('10月10日')
})

it.each(['', '&view=week', '&view=month', '&view=list'])('保存すると窓を閉じ、開き直さなくても帯と予約を読み直す（%s）', async (view) => {
  window.history.replaceState(null, '', `/restaurant-test/reservations?date=2026-10-12${view}`)
  render(<><ToastHost /><ReservationsPage /></>)
  const dialog = await openWindow()
  expect(document.querySelector('[data-closure-day]')).toBeNull()
  const snapshots = fixture.snapshot.mock.calls.length
  const save = within(dialog).getByRole('button', { name: 'この日を閉じる' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  await act(async () => { fireEvent.click(save) })
  expect(fixture.createClosure).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '臨時休業・貸切を足す' })).toBeNull())
  await waitFor(() => expect(document.querySelector('[data-closure-day]')?.textContent).toContain('臨時休業（終日・全卓）'))
  // 窓の材料とは別に、台帳の予約も読み直す。
  await waitFor(() => expect(fixture.snapshot.mock.calls.length).toBeGreaterThan(snapshots))
  expect(document.body.textContent).toContain('重なる予約 2 件は取り消していません。1件ずつ連絡してください。')
})

it('予約枠・在庫を変えられない人は、理由を出して窓を開かない', async () => {
  role.value = verifiedStaffRole('staff')
  role.inventory = false
  render(<ReservationsPage />)
  const item = await openMenu()
  expect(item.getAttribute('aria-disabled')).toBe('true')
  fireEvent.pointerEnter(item, { pointerType: 'mouse' })
  expect(document.body.textContent).toContain(PERMISSION_LOCK_REASON.feature)
  fireEvent.click(item)
  expect(screen.queryByRole('dialog', { name: '臨時休業・貸切を足す' })).toBeNull()
})

it('前に飲食店だった店では、新しい休業日も登録できない', async () => {
  newLock.reason = '前のスタイルの予約です'
  render(<ReservationsPage />)
  fireEvent.click(await screen.findByRole('button', { name: /予約台帳.*操作/ }))
  const item = await screen.findByRole('menuitem', { name: new RegExp(LABEL) })
  expect(item.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(item)
  expect(screen.queryByRole('dialog', { name: '臨時休業・貸切を足す' })).toBeNull()
})

it('アカウントを切り替えたら、前の店の窓を残さない', async () => {
  const view = render(<ReservationsPage />)
  await openWindow()
  account.id = 'account-2'
  view.rerender(<ReservationsPage />)
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '臨時休業・貸切を足す' })).toBeNull())
  expect(fixture.createClosure).not.toHaveBeenCalled()
})
