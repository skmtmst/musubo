import { api } from '@/lib/api'
// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* 飲食店から標準へ変えた店が、スタイルの門を通って本物の予約台帳を開いた時の操作。 */
const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(), reservationsDay: vi.fn(), updateReservation: vi.fn(), createReservation: vi.fn(), holdReservation: vi.fn(),
  importReservation: vi.fn(), openingHours: vi.fn(), customerSearch: vi.fn(), customerHistory: vi.fn(), attendance: vi.fn(),
  listStores: vi.fn(), floors: vi.fn(),
}))
const style = vi.hoisted(() => ({ value: 'standard' }))

vi.mock('@/lib/api/helpers/reservation-board', async importOriginal => { const original = await importOriginal<typeof import('@/lib/api/helpers/reservation-board')>(); return { ...original, reservationBoardApi: { ...original.reservationBoardApi, floors: fixture.floors } } })
vi.mock('next/navigation', () => ({ useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), usePathname: () => '/restaurant-test/reservations', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [{ id: 'account-1' }], loading: false }) }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ status: 'ready', data: { style: style.value, styleSelected: true }, stale: false, error: null, reload: vi.fn() }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(),
  useStaffIdentity: () => ({ id: 'staff-1' }), useStaffRole: () => 'owner', canManageRole: (r: string | null) => r === 'owner' || r === 'admin',
  useStaffIdentityLoad: () => ({ identity: { accountScope: 'all' }, failed: false, retry: vi.fn() }),
}))

import StyleGate from '@/components/shared/style-gate'
import ReservationsPage from './reservations'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { at, reservation, snapshotOf } from '../booking-kit/test-data'

const rows = () => [
  reservation('r1', { customer_name: '見本 114', source: 'line', starts_at: at(0, 18), ends_at: at(0, 20), table_id: 't1' }),
]

beforeEach(() => {
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({success:true,data:{options:['卵','乳'],version:1}})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  verifiedStaffRole('owner')
  style.value = 'standard'
  const today = rows()
  fixture.floors.mockResolvedValue({ success: true, data: [] })
  fixture.listStores.mockResolvedValue({ success: true, data: { organization: null, stores: [{ id: 'store-1', line_account_id: 'account-1' }] } })
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: today, reservationTotal: 1 }) })
  fixture.reservationsDay.mockResolvedValue({ data: { date: '', reservations: today } })
  fixture.openingHours.mockResolvedValue({ data: { storeId: 'store-1', hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '23:00' }] })), version: 1, updatedBy: null, updatedAt: null } })
  fixture.updateReservation.mockResolvedValue({ success: true })
  fixture.attendance.mockResolvedValue({ success: true, data: { stamp: { status: 'pending_or_unavailable', count: 0 } } })
  fixture.customerSearch.mockResolvedValue({ data: [] })
  fixture.customerHistory.mockResolvedValue({ data: { visitCount: 0, visits: [] } })
})
afterEach(() => { cleanup(); verifiedStaffRole(null); forgetSessionSnapshot(); vi.useRealTimers(); vi.clearAllMocks() })

const page = () => render(<StyleGate><ReservationsPage /></StyleGate>)
const locked = (button: HTMLElement) => button.getAttribute('aria-disabled') === 'true' && button.hasAttribute('data-permission-locked')

it('飲食店→標準の店：前の予約は見られ、新しい予約の入口は灰色で押せず、空き枠からも入れられない', async () => {
  page()
  await screen.findByText('見本 114')
  expect(screen.getByText(/飲食店だったころの予約を確かめるために開いています/)).toBeTruthy()
  const createBtn = screen.getByRole('button', { name: '予約を入れる' })
  expect(locked(createBtn)).toBe(true)
  fireEvent.click(createBtn)
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
  const holdItem = screen.getByRole('menuitem', { name: '枠を押さえる' })
  expect(locked(holdItem)).toBe(true)
  fireEvent.click(holdItem)
  expect(screen.queryByText('何を入れますか', { selector: 'h2' })).toBeNull()
  expect(screen.queryAllByRole('button', { name: /に予約を入れる$/ })).toHaveLength(0)
  expect(fixture.createReservation).not.toHaveBeenCalled()
  expect(fixture.holdReservation).not.toHaveBeenCalled()
})

it('飲食店→標準の店：一覧の手動予約は押せず、既存の予約の変更は押せて保存できる', async () => {
  page()
  await screen.findByText('見本 114')
  fireEvent.click(screen.getByRole('button', { name: '一覧' }))
  const row = (await screen.findByRole('button', { name: '見本 114' })).closest('tr')!
  expect(screen.queryByRole('button', { name: '手動で予約を作る' })).toBeNull()
  expect(locked(screen.getByRole('button', { name: '予約を入れる' }))).toBe(true)
  fireEvent.click(within(row).getByRole('button', { name: '見本 114のその他操作' }))
  const change = screen.getByRole('menuitem', { name: '変更', exact: true })
  expect(change.getAttribute('aria-disabled')).not.toBe('true')
  fireEvent.click(change)
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('お客様名'), { target: { value: '見本 116' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存する' }))
  await waitFor(() => expect(fixture.updateReservation).toHaveBeenCalledWith('account-1', 'r1', expect.objectContaining({ customerName: '見本 116' })))
})

it('いまの飲食店は、新しい予約の入口も空き枠もそのまま押せる（対照）', async () => {
  style.value = 'restaurant'
  page()
  await screen.findByText('見本 114')
  expect(screen.queryByText(/飲食店だったころ/)).toBeNull()
  expect(locked(screen.getByRole('button', { name: '予約を入れる' }))).toBe(false)
  expect(screen.queryAllByRole('button', { name: /に予約を入れる$/ }).length).toBeGreaterThan(0)
  fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
  expect(locked(screen.getByRole('menuitem', { name: '枠を押さえる' }))).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '予約を入れる' }))
  expect(await screen.findByRole('dialog', { name: '予約を入れる' })).toBeTruthy()
})

it('飲食店→標準の店：一覧の［受信データを試す］は灰色で押せず、取り込みの窓も開かず送られない', async () => {
  page()
  await screen.findByText('見本 114')
  fireEvent.click(screen.getByRole('button', { name: '一覧' }))
  await screen.findByRole('button', { name: '見本 114' })
  const trial = screen.getByRole('button', { name: /受信データを試す/ })
  expect(locked(trial)).toBe(true)
  fireEvent.click(trial)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fixture.importReservation).not.toHaveBeenCalled()
})

it('飲食店→標準の店：既存の予約の取消は押せて、取消が送られる', async () => {
  page()
  await screen.findByText('見本 114')
  fireEvent.click(screen.getByRole('button', { name: '一覧' }))
  const row = (await screen.findByRole('button', { name: '見本 114' })).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: '見本 114のその他操作' }))
  const cancel = screen.getByRole('menuitem', { name: '取消' })
  expect(cancel.getAttribute('aria-disabled')).not.toBe('true')
  fireEvent.click(cancel)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取り消す' }))
  await waitFor(() => expect(fixture.updateReservation).toHaveBeenCalledWith('account-1', 'r1', { status: 'cancelled', expectedVersion: 1 }))
})

it('飲食店→標準の店：取消済みの予約の復活は押せて、復活が送られる', async () => {
  const cancelled = rows().map(row => ({ ...row, status: 'cancelled' as const }))
  fixture.snapshot.mockResolvedValue({ success: true, data: snapshotOf({ reservations: cancelled, reservationTotal: 1 }) })
  fixture.reservationsDay.mockResolvedValue({ data: { date: '', reservations: cancelled } })
  page()
  // 取消済みの予約は「今日」の表に出ないので、一覧へ切り替えてから探す。
  fireEvent.click(await screen.findByRole('button', { name: '一覧' }))
  const row = (await screen.findByRole('button', { name: '見本 114' })).closest('tr')!
  fireEvent.click(within(row).getByRole('button', { name: '見本 114のその他操作' }))
  const restore = screen.getByRole('menuitem', { name: '予約を有効に戻す' })
  expect(restore.getAttribute('aria-disabled')).not.toBe('true')
  fireEvent.click(restore)
  await waitFor(() => expect(fixture.updateReservation).toHaveBeenCalledWith('account-1', 'r1', { status: 'confirmed', expectedVersion: 1 }))
})

it('いまの飲食店は、［受信データを試す］から取り込みの窓を開ける（対照）', async () => {
  style.value = 'restaurant'
  page()
  await screen.findByText('見本 114')
  fireEvent.click(screen.getByRole('button', { name: '一覧' }))
  await screen.findByRole('button', { name: '見本 114' })
  const trial = screen.getByRole('button', { name: /受信データを試す/ })
  expect(locked(trial)).toBe(false)
  fireEvent.click(trial)
  expect(await screen.findByRole('dialog')).toBeTruthy()
})
