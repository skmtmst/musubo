// @vitest-environment happy-dom
/*
 * 飲食の「今日の確認」の新着予約：確認済みにする・すべて確認済みにする・未確認に戻す。
 * 確認済みは店の全員で共有する口へ1件ずつ送り、画面が数えた予約だけを対象にする（サーバー側の全件指定は使わない）。
 * 下の server は口の見本で、確認済みにした予約を次の読み込みから外す（店の全員の画面で同じ）。
 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember, StyleBooking, StyleSchedule, StyleSnapshot } from '@line-crm/shared'
import { ApiError } from '@/lib/api/transport/errors'
import { api } from '@/lib/api'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { expectPermissionLocked } from '@/test-utils/permission-locked-control'

const state = vi.hoisted(() => ({ account: 'acc', search: '', role: 'admin' as string | null, summary: vi.fn(), schedule: vi.fn(), get: vi.fn(), ack: vi.fn(), undo: vi.fn(), toast: vi.fn() }))
vi.mock('@/v8/onboarding/public/use-first-run/index', () => ({ useFirstRun: () => ({ status: 'ready', steps: [], firstRun: null, starter: null, error: null, reload: vi.fn(), watchExpired: false, rewatch: vi.fn() }) }))
vi.mock('@/v8/onboarding/public/style-setup-progress/index', () => ({ useStyleSetupProgress: (_id: string, style: string) => ({ progress: { style, steps: {}, notices: undefined }, reload: vi.fn() }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams(state.search) }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: state.account, selectedAccount: { channelId: state.account, basicId: '@sample', displayName: '見本の店' } }) }))
vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffRole: () => state.role }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/v8/restaurant/dashboard/public/use-store-today/index', () => ({ useStoreToday: () => ({}) }))
vi.mock('@/components/shared/preparing-dialog', () => ({ PREPARING_TITLE: 'preparing', PREPARING_WORD: '準備中', usePreparingDialog: () => ({ open: vi.fn(), dialog: null }) }))
vi.mock('@/components/shared/toast', async importOriginal => ({ ...await importOriginal<typeof import('@/components/shared/toast')>(), notifyToast: state.toast }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: {
  summary: state.summary, schedule: state.schedule, get: state.get, saveCards: vi.fn(), resetCards: vi.fn(),
  warnings: vi.fn().mockResolvedValue({ success: true, data: { count: 0, items: [] } }),
  starterItems: vi.fn().mockResolvedValue({ success: true, data: { items: [] } }),
  starterSet: vi.fn().mockResolvedValue({ success: true, data: { definition: { items: [] } } }),
  acknowledgeNewBookings: state.ack, undoNewBookingsAcknowledgement: state.undo,
} }))
vi.mock('@/lib/api', async importOriginal => { const actual = await importOriginal<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, gettingStarted: { ...actual.api.gettingStarted, guide: { get: vi.fn(async () => ({ success: true, data: { phase: 'idle', stepKey: null, procedureIndex: 1 } })), save: vi.fn(async () => ({ success: true })) } }, entryRoutes: { ...actual.api.entryRoutes, list: vi.fn().mockResolvedValue({ success: true, data: [] }) } }, bookingApi: { ...actual.bookingApi, getPaymentConfig: vi.fn().mockResolvedValue({ data: {} }) } } })
vi.mock('@/components/dashboard/qr-dialog', () => ({ default: () => null }))

import StyleDashboard from './style-dashboard'
import { toToday } from './adapter'
import { TodayCheck } from './today-check'
import { firstRunPopupDismissedKey } from '@/v8/dashboard/first-run-popup'

const HOUR = 3_600_000
const metric = (value: number, unit = '件') => ({ value, status: 'available' as const, unit, formula: '選択した期間の実集計' })
const booking = (id: string, minutesAgo: number, storeId = 'store-1'): StyleBooking => ({
  id, version: 1, updatedAt: null, kind: 'restaurant', friendId: null, personKey: id, name: `見本 ${id.toUpperCase()}`,
  startsAt: new Date(Date.now() + 30 * HOUR).toISOString(), endsAt: new Date(Date.now() + 32 * HOUR).toISOString(),
  requestedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), status: 'confirmed', staffId: null, menuId: null, storeId, slotId: null,
  partySize: 2, price: 0, visited: false, attendance: null, held: false, meetingMode: null, meetingUrl: null, location: null, outcome: null,
  source: 'line', entryPoint: null, refCode: null, designation: null, cancelledAt: null, confirmedResponse: null, participationMode: null,
})
const snapshotWith = (newBookings: StyleBooking[], window = { from: new Date(Date.now() - HOUR).toISOString(), to: new Date(Date.now() + HOUR).toISOString() }): StyleSnapshot => ({
  style: 'restaurant', ...window, timeZone: 'Asia/Tokyo', asOf: new Date().toISOString(), dateBasis: 'visit', range: 'today',
  metrics: { bookings: metric(4), newBookings: metric(9) }, previous: {}, items: [], newBookings, unconfirmedNewBookingsCount: newBookings.length, resultId: 'qa',
})
const schedule = (): StyleSchedule => ({ style: 'restaurant', from: new Date(Date.now() - HOUR).toISOString(), to: new Date(Date.now() + HOUR).toISOString(), timeZone: 'Asia/Tokyo', asOf: new Date().toISOString(), range: 'today', display: 'list', calendarView: 'day', entries: [], columns: [], days: [], closures: [], availability: { status: 'available', reason: null, resources: [], slots: [], closedDates: [] } })

/* 口の見本：確認済みは店で1つの状態。自分の操作の取り消しは、自分が確認済みにした分だけを外す。 */
const server = { bookings: [] as StyleBooking[], acked: new Map<string, string>(), ops: new Map<string, string>() }
const ackOk = async (_account: string, body: { storeId: string; operationId: string; bookingId: string | null }) => {
  if (!body.bookingId) throw new Error('全件指定は使わない')
  server.acked.set(body.bookingId, body.operationId)
  server.ops.set(body.operationId, body.bookingId)
  return { success: true, data: { operationId: body.operationId, acknowledgedCount: 1, state: 'active', replayed: false } }
}
const undoOk = async (_account: string, operationId: string) => {
  const id = server.ops.get(operationId)
  const mine = id !== undefined && server.acked.get(id) === operationId
  if (mine) server.acked.delete(id)
  return { success: true, data: { operationId, undoneCount: mine ? 1 : 0, state: 'undone', replayed: false } }
}

/* 読み込みを止めておき、決めた順に返す。返す中身は呼ばれた時のお店の状態（送る前に呼ばれた読み込みは送る前の一覧）。 */
const held: { query: Record<string, unknown>; release: () => void }[] = []
const holdReads = () => state.summary.mockImplementation((_account: string, query: Record<string, unknown>) => {
  const data = snapshotWith(server.bookings.filter((b) => !server.acked.has(b.id)))
  return new Promise((resolve) => { held.push({ query, release: () => resolve({ data }) }) })
})

/* 役割は画面が読む控え（useStaffRole）と、理由の文が読む本人の控えの両方を同じにする。 */
const asRole = (role: StaffMember['role'] | null) => {
  state.role = role
  if (!role) { forgetStaffIdentity(); return }
  rememberStaffIdentity({ id: 'staff-a', name: '見本 担当', email: null, role, lineLinked: false, twoFactorEnabled: false, isActive: true, permissionKeys: [], notificationPreferences: {}, inviteStatus: 'active', createdAt: '', updatedAt: '', assignedLineAccountId: null, canAccessDescendantAccounts: true })
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const fn of [state.summary, state.schedule, state.get, state.ack, state.undo, state.toast]) fn.mockReset()
  for (const id of ['acc', 'acc-2']) localStorage.setItem(firstRunPopupDismissedKey(id), '1')
  state.account = 'acc'
  state.search = ''
  held.length = 0
  asRole('admin')
  server.bookings = [booking('a', 1), booking('b', 2), booking('c', 3), booking('d', 4)]
  server.acked.clear()
  server.ops.clear()
  state.get.mockResolvedValue({ success: true, data: { style: 'restaurant', styleSelected: true, answers: { image: { mode: 'configured', value: 'simple' } }, cards: [], version: 2, metricIds: ['bookings', 'attention', 'freeTables', 'noShowRate', 'newBookings'] } })
  state.summary.mockImplementation(async () => ({ data: snapshotWith(server.bookings.filter((b) => !server.acked.has(b.id))) }))
  state.schedule.mockImplementation(async () => ({ success: true, data: schedule() }))
  state.ack.mockImplementation(ackOk)
  state.undo.mockImplementation(undoOk)
})
afterEach(() => { cleanup(); localStorage.clear(); forgetStaffIdentity(); forgetSessionSnapshot() })

const NEW_TITLE = /^新着予約（[^）]+）$/
const newSection = async () => (await screen.findByRole('button', { name: NEW_TITLE })).closest('section') as HTMLElement
const row = (section: HTMLElement, name: string) => within(section).queryByTitle(`${name} 2 名`)
const noUndoToast = () => state.toast.mock.calls.every(([, options]) => !options?.actionLabel && !options?.onAction)
const ackCallsFor = () => state.ack.mock.calls.map(([, body]) => body.bookingId)
const disabled = (button: HTMLElement) => (button as HTMLButtonElement).disabled || button.getAttribute('aria-disabled') === 'true'

describe('新着予約を確認済みにする', () => {
  it('押すとその予約は一覧から消え、カードの中に未確認に戻す操作が出る（知らせには戻す操作を付けない）', async () => {
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    fireEvent.click(within(section).getByRole('button', { name: '見本 Aさまを確認済みにする' }))
    expect(row(section, '見本 Aさま')).toBeNull()
    await waitFor(() => expect(state.ack).toHaveBeenCalledTimes(1))
    const [account, body] = state.ack.mock.calls[0]
    expect(account).toBe('acc')
    expect(body).toEqual({ storeId: 'store-1', bookingId: 'a', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    await waitFor(() => expect(state.summary).toHaveBeenCalledTimes(2))
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    expect(within(section).getByRole('button', { name: '見本 Aさまを未確認に戻す' })).toBeTruthy()
    expect(row(section, '見本 Aさま')).toBeNull()
    expect(row(section, '見本 Dさま')).toBeTruthy()
    expect(noUndoToast()).toBe(true)
  })

  it('すべて確認済みは、画面が数えた予約を1件ずつ送り、表示の外の分も含めて一覧を空にする。項目は開いたまま戻せる', async () => {
    server.bookings = [booking('a', 1), booking('b', 2), booking('c', 3), booking('d', 4), booking('e', 5, 'store-2')]
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    const all = await within(section).findByRole('button', { name: '新着予約 5 件をすべて確認済みにする' })
    fireEvent.click(all)
    await waitFor(() => expect(state.ack).toHaveBeenCalledTimes(5))
    expect(ackCallsFor().sort()).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(state.ack.mock.calls.find(([, body]) => body.bookingId === 'e')?.[1].storeId).toBe('store-2')
    expect(await within(section).findByText('5 件を確認済みにしました')).toBeTruthy()
    expect(within(section).getByText('未確認の新着予約はありません')).toBeTruthy()
    expect(within(section).getByRole('button', { name: NEW_TITLE }).getAttribute('aria-expanded')).toBe('true')
    expect(within(section).getByRole('button', { name: '確認済みにした 5 件を未確認に戻す' })).toBeTruthy()
    expect(noUndoToast()).toBe(true)
  })

  it('未確認に戻すと、自分の操作だけを取り消して予約が一覧に戻る', async () => {
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを未確認に戻す' }))
    await waitFor(() => expect(state.undo).toHaveBeenCalledTimes(1))
    expect(state.undo).toHaveBeenCalledWith('acc', state.ack.mock.calls[0][1].operationId, 'store-1')
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    expect(within(section).queryByRole('button', { name: /未確認に戻す$/ })).toBeNull()
    expect(state.toast).toHaveBeenCalledWith('見本 Aさまを未確認に戻しました')
    expect(noUndoToast()).toBe(true)
  })

  it('未確認に戻すのは、カードに出ている直前に確認済みにした分だけ', async () => {
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Bさまを確認済みにする' }))
    expect(await within(section).findByText('見本 Bさまを確認済みにしました')).toBeTruthy()
    expect(within(section).queryByText('見本 Aさまを確認済みにしました')).toBeNull()
    fireEvent.click(within(section).getByRole('button', { name: '見本 Bさまを未確認に戻す' }))
    await waitFor(() => expect(row(section, '見本 Bさま')).toBeTruthy())
    expect(state.undo).toHaveBeenCalledTimes(1)
    expect(state.undo).toHaveBeenCalledWith('acc', state.ack.mock.calls[1][1].operationId, 'store-1')
    expect(row(section, '見本 Aさま')).toBeNull()
  })

  it('戻す前にほかの担当者が同じ予約を確認済みにしていたら、確認済みのままにしてそのことを知らせる', async () => {
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    const back = await within(section).findByRole('button', { name: '見本 Aさまを未確認に戻す' })
    server.acked.set('a', 'someone-else')
    fireEvent.click(back)
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('1 件はほかの担当者が確認済みにしたため、そのままです。'))
    await waitFor(() => expect(within(section).queryByRole('button', { name: /未確認に戻す$/ })).toBeNull())
    expect(row(section, '見本 Aさま')).toBeNull()
  })

  it('ほかの担当者の確認は読み直しで一覧から外れ、自分が確認済みにした件数には入らない', async () => {
    state.ack.mockImplementationOnce(async (account: string, body: { storeId: string; operationId: string; bookingId: string }) => {
      server.acked.set('b', 'someone-else')
      return ackOk(account, body)
    })
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    await waitFor(() => expect(row(section, '見本 Bさま')).toBeNull())
    expect(row(section, '見本 Cさま')).toBeTruthy()
    fireEvent.click(within(section).getByRole('button', { name: '見本 Aさまを未確認に戻す' }))
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    expect(state.undo).toHaveBeenCalledTimes(1)
    expect(row(section, '見本 Bさま')).toBeNull()
  })

  it('送っている間はほかの確認の操作を押せず、同じ予約を二重に送らない', async () => {
    let release: () => void = () => {}
    state.ack.mockImplementationOnce((account: string, body: { storeId: string; operationId: string; bookingId: string }) => new Promise((resolve) => { release = () => resolve(ackOk(account, body)) }))
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    const all = within(section).getByRole('button', { name: /をすべて確認済みにする$/ })
    expect(disabled(all)).toBe(true)
    fireEvent.click(all)
    fireEvent.click(within(section).getByRole('button', { name: '見本 Bさまを確認済みにする' }))
    expect(state.ack).toHaveBeenCalledTimes(1)
    release()
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    expect(state.ack).toHaveBeenCalledTimes(1)
  })
})

describe('失敗したときは行を戻して理由を出す', () => {
  it('確認済みにできなければ読み直しを待たずに行を戻し、何が起きたかと次にすることを知らせる。戻す操作は出さない', async () => {
    state.ack.mockImplementationOnce(async () => { throw new ApiError(404, 'not found', 'not_found') })
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    let releaseRead: () => void = () => {}
    state.summary.mockImplementationOnce(() => new Promise((resolve) => { releaseRead = () => resolve({ data: snapshotWith(server.bookings.filter((b) => !server.acked.has(b.id))) }) }))
    fireEvent.click(within(section).getByRole('button', { name: '見本 Aさまを確認済みにする' }))
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith(expect.stringMatching(/^見本 Aさまを確認済みにできませんでした。.*読み直して/), { tone: 'error' }))
    expect(row(section, '見本 Aさま')).toBeTruthy()
    expect(within(section).queryByRole('button', { name: /未確認に戻す$/ })).toBeNull()
    releaseRead()
    await waitFor(() => expect(disabled(within(section).getByRole('button', { name: '見本 Aさまを確認済みにする' }))).toBe(false))
  })

  it('権限が無いと断られたら、頼む先を知らせる', async () => {
    state.ack.mockImplementationOnce(async () => { throw new ApiError(403, 'forbidden', 'forbidden') })
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith(expect.stringContaining('オーナーか管理者に頼んでください。'), { tone: 'error' }))
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
  })

  it('すべて確認済みで一部だけ失敗したら、できた分だけ一覧から外し、失敗した分の行を戻す。戻せるのはできた分だけ', async () => {
    server.bookings = [booking('a', 1), booking('b', 2), booking('c', 3)]
    state.ack.mockImplementation(async (account: string, body: { storeId: string; operationId: string; bookingId: string }) => {
      if (body.bookingId === 'b') throw new TypeError('Failed to fetch')
      return ackOk(account, body)
    })
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '新着予約 3 件をすべて確認済みにする' }))
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('1 件を確認済みにできませんでした。通信を確かめて、もう一度お試しください。', { tone: 'error' }))
    expect(await within(section).findByText('2 件を確認済みにしました')).toBeTruthy()
    expect(row(section, '見本 Bさま')).toBeTruthy()
    expect(row(section, '見本 Aさま')).toBeNull()
    expect(row(section, '見本 Cさま')).toBeNull()
    fireEvent.click(within(section).getByRole('button', { name: '確認済みにした 2 件を未確認に戻す' }))
    await waitFor(() => expect(state.undo).toHaveBeenCalledTimes(2))
  })

  it('未確認に戻せなければ理由を知らせ、もう一度押せるように操作を残す', async () => {
    state.undo.mockImplementationOnce(async () => { throw new TypeError('Failed to fetch') })
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを未確認に戻す' }))
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('見本 Aさまを未確認に戻せませんでした。通信を確かめて、もう一度お試しください。', { tone: 'error' }))
    const again = await within(section).findByRole('button', { name: '見本 Aさまを未確認に戻す' })
    await waitFor(() => expect(disabled(again)).toBe(false))
    expect(row(section, '見本 Aさま')).toBeNull()
    fireEvent.click(again)
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    expect(state.undo).toHaveBeenCalledTimes(2)
  })
})

describe('切り替えと読み直し', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30))

  it('アカウントを切り替えて戻っても、切り替える前に送った確認の結果は使わず、新しい操作を受け付ける', async () => {
    let release: () => void = () => {}
    state.ack.mockImplementationOnce((account: string, body: { storeId: string; operationId: string; bookingId: string }) => new Promise((resolve) => { release = () => resolve(ackOk(account, body)) }))
    const view = render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await within(await newSection()).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    state.account = 'acc-2'
    view.rerender(<StyleDashboard style="restaurant" />)
    await waitFor(() => expect(state.summary).toHaveBeenCalledWith('acc-2', expect.anything()))
    state.account = 'acc'
    view.rerender(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Bさまを確認済みにする' }))
    expect(await within(section).findByText('見本 Bさまを確認済みにしました')).toBeTruthy()
    expect(state.ack).toHaveBeenCalledTimes(2)
    const reads = state.summary.mock.calls.length
    release()
    await settle()
    expect(state.summary.mock.calls.length).toBe(reads)
    expect(within(section).queryByText('見本 Aさまを確認済みにしました')).toBeNull()
    expect(within(section).getByText('見本 Bさまを確認済みにしました')).toBeTruthy()
    expect(row(section, '見本 Aさま')).toBeTruthy()
  })

  it('権限が外れて戻っても、外れる前の確認済みの表示と戻す操作を出さない', async () => {
    const view = render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    act(() => { asRole('viewer') })
    view.rerender(<StyleDashboard style="restaurant" />)
    await waitFor(() => expect(within(screen.getByRole('region', { name: '今日の確認' })).getByRole('button', { name: '見本 Bさまを確認済みにする' }).hasAttribute('data-permission-locked')).toBe(true))
    act(() => { asRole('admin') })
    view.rerender(<StyleDashboard style="restaurant" />)
    const again = await newSection()
    await waitFor(() => expect(within(again).getByRole('button', { name: '見本 Bさまを確認済みにする' }).hasAttribute('data-permission-locked')).toBe(false))
    expect(within(again).queryByText('見本 Aさまを確認済みにしました')).toBeNull()
    expect(within(again).queryByRole('button', { name: /未確認に戻す$/ })).toBeNull()
  })

  it('まとめて送っている途中でアカウントを切り替えたら、残りの予約は送らない', async () => {
    server.bookings = [booking('a', 1), booking('b', 2), booking('c', 3), booking('d', 4), booking('e', 5)]
    const releases: Array<() => void> = []
    state.ack.mockImplementation((account: string, body: { storeId: string; operationId: string; bookingId: string }) => new Promise((resolve) => { releases.push(() => resolve(ackOk(account, body))) }))
    const view = render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await within(await newSection()).findByRole('button', { name: '新着予約 5 件をすべて確認済みにする' }))
    await waitFor(() => expect(state.ack).toHaveBeenCalledTimes(4))
    state.account = 'acc-2'
    view.rerender(<StyleDashboard style="restaurant" />)
    await waitFor(() => expect(state.summary).toHaveBeenCalledWith('acc-2', expect.anything()))
    for (const release of releases.splice(0)) release()
    await settle()
    expect(state.ack).toHaveBeenCalledTimes(4)
  })

  it('読み直しの一覧を正とし、確認済みにしたあとでも、ほかの担当者の操作で未確認になった予約は一覧に出す', async () => {
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    fireEvent.click(await within(section).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    server.acked.delete('a')
    fireEvent.click(within(section).getByRole('button', { name: '見本 Bさまを確認済みにする' }))
    expect(await within(section).findByText('見本 Bさまを確認済みにしました')).toBeTruthy()
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    expect(row(section, '見本 Bさま')).toBeNull()
  })

  it('未確認の総数が読み込んだ予約より多い時は「すべて」と言わず、送る件数を示してその分だけ送る', async () => {
    state.summary.mockImplementation(async () => ({ data: { ...snapshotWith(server.bookings.filter((b) => !server.acked.has(b.id))), unconfirmedNewBookingsCount: 1200 } }))
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    expect(within(section).queryByRole('button', { name: /すべて確認済みにする$/ })).toBeNull()
    const some = within(section).getByRole('button', { name: '新着予約のうち 4 件を確認済みにする' })
    expect(some.textContent).toContain('4 件を確認済みにする')
    fireEvent.click(some)
    await waitFor(() => expect(state.ack).toHaveBeenCalledTimes(4))
    expect(await within(section).findByText('4 件を確認済みにしました')).toBeTruthy()
  })
})

describe('確認の操作を出す人', () => {
  const controls = (section: HTMLElement) => [
    within(section).getByRole('button', { name: '見本 Aさまを確認済みにする' }),
    within(section).getByRole('button', { name: '新着予約 4 件をすべて確認済みにする' }),
    within(section).getByRole('button', { name: '確認済みにした予約を未確認に戻す' }),
  ]

  it.each([
    ['閲覧のみ', 'viewer', PERMISSION_LOCK_REASON.viewer],
    ['予約を編集できないスタッフ', 'staff', PERMISSION_LOCK_REASON.feature],
  ] as const)('%sにも確認の操作を灰色で出し、焦点と乗せた時に理由を見せ、押しても送らない', async (_label, role, reason) => {
    asRole(role)
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    for (const control of controls(section)) {
      await expectPermissionLocked(control)
      fireEvent.focus(control)
      expect(screen.getByRole('tooltip').textContent).toBe(reason)
      fireEvent.blur(control)
      fireEvent.pointerEnter(control, { pointerType: 'mouse' })
      expect(screen.getByRole('tooltip').textContent).toBe(reason)
      fireEvent.pointerLeave(control, { pointerType: 'mouse' })
      fireEvent.keyDown(control, { key: ' ' })
      fireEvent.keyDown(control, { key: 'Enter' })
      fireEvent.click(control)
    }
    expect(state.ack).not.toHaveBeenCalled()
    expect(state.undo).not.toHaveBeenCalled()
    expect(row(section, '見本 Aさま')).toBeTruthy()
    expect(within(section).queryByText(/を確認済みにしました$/)).toBeNull()
    expect(within(section).getByRole('link', { name: '一覧' })).toBeTruthy()
  })

  it('管理者でも閲覧の代理ログイン中は、代理ログインの理由で灰色にして送らない', async () => {
    rememberSessionSnapshot({ impersonation: { id: 'imp-1', tenantId: 't-1', mode: 'read', piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
    render(<StyleDashboard style="restaurant" />)
    const section = await newSection()
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    for (const control of controls(section)) {
      expect(control.getAttribute('aria-disabled')).toBe('true')
      fireEvent.focus(control)
      expect(screen.getByRole('tooltip').textContent).toBe(PERMISSION_LOCK_REASON.impersonation)
      fireEvent.blur(control)
      fireEvent.click(control)
    }
    expect(state.ack).not.toHaveBeenCalled()
    expect(state.undo).not.toHaveBeenCalled()
  })

  it('役割の確認中は確認の操作を理由なしの押せない形で出し、送らない', async () => {
    // 本人確認の通信も保留し、画面と権限理由の両方を確認中のまま検証する。
    const pendingIdentityRequest = vi.spyOn(api.staff, 'me').mockReturnValue(new Promise(() => {}))
    try {
      asRole(null)
      render(<StyleDashboard style="restaurant" />)
      const section = await newSection()
      await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
      for (const control of controls(section)) {
        expect((control as HTMLButtonElement).disabled).toBe(true)
        expect(control.hasAttribute('data-permission-locked')).toBe(false)
        fireEvent.click(control)
      }
      expect(screen.queryByRole('tooltip')).toBeNull()
      expect(state.ack).not.toHaveBeenCalled()
      expect(state.undo).not.toHaveBeenCalled()
    } finally { pendingIdentityRequest.mockRestore() }
  })
})

describe('送っている間の条件の切り替え', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30))
  const deferAck = () => {
    let release: () => void = () => {}
    state.ack.mockImplementationOnce((account: string, body: { storeId: string; operationId: string; bookingId: string }) => new Promise((resolve) => { release = () => resolve(ackOk(account, body)) }))
    return () => release()
  }
  const deferUndo = () => {
    let release: () => void = () => {}
    state.undo.mockImplementationOnce((account: string, operationId: string) => new Promise((resolve) => { release = () => resolve(undoOk(account, operationId)) }))
    return () => release()
  }
  const switchTo = (view: ReturnType<typeof render>, search: string) => { state.search = search; view.rerender(<StyleDashboard style="restaurant" />) }

  it('確認済みを送っている間に期間を変え、新しい読み込みが先に終わっても、送った後は今の期間で読み直して行を出さない', async () => {
    const releaseAck = deferAck()
    const view = render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await within(await newSection()).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    switchTo(view, 'range=week')
    await waitFor(() => expect(state.summary).toHaveBeenCalledWith('acc', expect.objectContaining({ range: 'week' })))
    await newSection()
    const reads = state.summary.mock.calls.length
    releaseAck()
    const section = await newSection()
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    await waitFor(() => expect(state.summary.mock.calls.length).toBeGreaterThan(reads))
    await settle()
    expect(state.summary.mock.calls.slice(reads).map(([, query]) => query.range)).toEqual(state.summary.mock.calls.slice(reads).map(() => 'week'))
    expect(row(await newSection(), '見本 Aさま')).toBeNull()
    expect(row(await newSection(), '見本 Bさま')).toBeTruthy()
  })

  it('確認済みを送っている間に表示を変え、新しい読み込みが送った後に終わっても、読み込み中のまま止めず行を出さない', async () => {
    const releaseAck = deferAck()
    const view = render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await within(await newSection()).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    holdReads()
    switchTo(view, 'view=floor')
    await waitFor(() => expect(held.length).toBe(1))
    releaseAck()
    await waitFor(() => expect(held.length).toBe(2))
    for (const read of held.splice(0)) read.release()
    const section = await newSection()
    expect(state.schedule).toHaveBeenLastCalledWith('acc', expect.objectContaining({ display: 'board' }))
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    expect(row(section, '見本 Aさま')).toBeNull()
    expect(row(section, '見本 Bさま')).toBeTruthy()
  })

  it('未確認に戻している間に期間を変え、新しい読み込みが先に終わっても、戻した後は今の期間で読み直して行を出す', async () => {
    const view = render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await within(await newSection()).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    const back = await within(await newSection()).findByRole('button', { name: '見本 Aさまを未確認に戻す' })
    await waitFor(() => expect(back.hasAttribute('disabled')).toBe(false))
    const releaseUndo = deferUndo()
    fireEvent.click(back)
    switchTo(view, 'range=week')
    await waitFor(() => expect(state.summary).toHaveBeenCalledWith('acc', expect.objectContaining({ range: 'week' })))
    expect(row(await newSection(), '見本 Aさま')).toBeNull()
    const reads = state.summary.mock.calls.length
    releaseUndo()
    await waitFor(() => expect(state.summary.mock.calls.length).toBeGreaterThan(reads))
    await settle()
    expect(state.summary.mock.calls.slice(reads).map(([, query]) => query.range)).toEqual(state.summary.mock.calls.slice(reads).map(() => 'week'))
    await waitFor(async () => expect(row(await newSection(), '見本 Aさま')).toBeTruthy())
    expect(within(await newSection()).queryByRole('button', { name: /未確認に戻す$/ })).toBeNull()
  })

  it('未確認に戻している間に表示を変え、新しい読み込みが戻した後に終わっても、読み込み中のまま止めず行を出す', async () => {
    const view = render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await within(await newSection()).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    const back = await within(await newSection()).findByRole('button', { name: '見本 Aさまを未確認に戻す' })
    await waitFor(() => expect(back.hasAttribute('disabled')).toBe(false))
    const releaseUndo = deferUndo()
    fireEvent.click(back)
    holdReads()
    switchTo(view, 'view=floor')
    await waitFor(() => expect(held.length).toBe(1))
    releaseUndo()
    await waitFor(() => expect(held.length).toBe(2))
    for (const read of held.splice(0)) read.release()
    const section = await newSection()
    expect(state.schedule).toHaveBeenLastCalledWith('acc', expect.objectContaining({ display: 'board' }))
    await waitFor(() => expect(row(section, '見本 Aさま')).toBeTruthy())
    expect(within(section).queryByRole('button', { name: /未確認に戻す$/ })).toBeNull()
  })

  it('送った後の読み直しの途中でさらに期間を変えても、新しい期間の読み込みを古い結果で潰さない', async () => {
    const releaseAck = deferAck()
    const view = render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await within(await newSection()).findByRole('button', { name: '見本 Aさまを確認済みにする' }))
    holdReads()
    releaseAck()
    await waitFor(() => expect(held.length).toBe(1))
    switchTo(view, 'range=week')
    await waitFor(() => expect(held.length).toBe(2))
    expect(held.map((read) => read.query.range)).toEqual(['today', 'week'])
    held[0].release()
    await settle()
    held[1].release()
    held.splice(0)
    const section = await newSection()
    expect(await within(section).findByText('見本 Aさまを確認済みにしました')).toBeTruthy()
    expect(row(section, '見本 Aさま')).toBeNull()
    expect(row(section, '見本 Bさま')).toBeTruthy()
  })
})

describe('飲食の新着予約が数える範囲', () => {
  const past = { from: new Date(Date.now() - 50 * HOUR).toISOString(), to: new Date(Date.now() - 26 * HOUR).toISOString() }

  it('店の今日の未確認を数えるので、ほかの日を選んでも見出しは「今日入った」', () => {
    const side = toToday('restaurant', snapshotWith([booking('a', 1)], past), schedule(), '2026-01-05', 'today').side
    expect(side.find((card) => card.id === 'new')?.title).toBe('新着予約（今日入った）')
  })

  it('件数は口が返した未確認の総数を使い、返ってきた行の数で数えない', () => {
    const side = toToday('restaurant', { ...snapshotWith([booking('a', 1), booking('b', 2)]), unconfirmedNewBookingsCount: 1200 }, schedule(), '2026-01-05', 'today').side
    const fresh = side.find((card) => card.id === 'new')
    expect(fresh?.count).toBe(1200)
    expect(fresh?.summary?.text).toMatch(/^1,200 件・最新 /)
  })

  it('未確認の新着予約が無い時は、その旨を出す', () => {
    const cards = toToday('restaurant', snapshotWith([]), schedule(), '2026-01-05', 'today').side
    render(<TodayCheck cards={cards} accountId="acc" style="restaurant" canWrite onAction={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: NEW_TITLE }))
    expect(screen.getByText('未確認の新着予約はありません')).toBeTruthy()
  })
})

// APIの個別モックに加え、予期しない直接通信も権限の試験で監視する。
let directFetchSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => { directFetchSpy = vi.spyOn(globalThis, 'fetch') })
afterEach(() => { directFetchSpy.mockRestore() })
