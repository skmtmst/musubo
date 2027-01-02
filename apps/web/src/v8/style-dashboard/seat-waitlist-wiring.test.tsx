// @vitest-environment happy-dom
/* 業種ダッシュボード本体のつなぎ：席のキャンセル待ちは、飲食・書ける人・店が決まった時だけその店を読む。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember, StyleSchedule, StyleSnapshot } from '@line-crm/shared'
import { jstDate } from '@/lib/jst-datetime'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

const state = vi.hoisted(() => ({ account: 'a', role: 'admin' as string | null, get: vi.fn(), summary: vi.fn(), schedule: vi.fn(), warnings: vi.fn(), items: vi.fn(), listSeatWaitlist: vi.fn(), cancelSeatWaitlist: vi.fn() }))
type Store = { id: string; name: string; line_account_id: string }
type Snapshot = { stores: Store[] }
const storeState = vi.hoisted(() => ({ store: null as Store | null, snapshot: null as Snapshot | null, tableDefinition: undefined as { accountId: string; snapshot: Snapshot } | undefined, loading: true, error: null as Error | null, dayReservations: null as unknown, confirmedStoreId: '', dayReservationsFailed: false, settled: undefined as boolean | undefined, reload: async () => {} }))
vi.mock('@/v8/onboarding/public/use-first-run/index', () => ({ useFirstRun: () => ({ status: 'ready', steps: [], firstRun: null, starter: null, error: null, reload: vi.fn(), watchExpired: false, rewatch: vi.fn() }) }))
vi.mock('@/v8/onboarding/public/style-setup-progress/index', () => ({ useStyleSetupProgress: (_id: string, style: string) => ({ progress: { style, steps: {}, notices: undefined }, reload: vi.fn() }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }))
vi.mock('next/link', () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: state.account, selectedAccount: { channelId: state.account, basicId: '@same-store', displayName: '同じ店' } }) }))
vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(), useStaffRole: () => state.role, useStaffIdentity: () => ({ id: 'staff-a' }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/v8/restaurant/dashboard/public/use-store-today/index', () => ({ useStoreToday: () => ({ accountId: state.account, today: null, closeTasks: [], media: [], ...storeState }) }))
vi.mock('@/lib/restaurant-test-api', async importOriginal => { const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>(); return { ...actual, restaurantTestApi: { ...actual.restaurantTestApi, listSeatWaitlist: state.listSeatWaitlist, cancelSeatWaitlist: state.cancelSeatWaitlist } } })
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { summary: state.summary, schedule: state.schedule, get: state.get, saveCards: vi.fn(), resetCards: vi.fn(), warnings: state.warnings, starterItems: state.items, starterSet: vi.fn().mockResolvedValue({ success: true, data: { definition: { items: [] } } }) } }))
vi.mock('@/lib/api', async importOriginal => { const actual = await importOriginal<typeof import('@/lib/api')>(); return { ...actual, api: { ...actual.api, entryRoutes: { ...actual.api.entryRoutes, list: vi.fn().mockResolvedValue({ success: true, data: [] }) } }, bookingApi: { ...actual.bookingApi, getPaymentConfig: vi.fn().mockResolvedValue({ data: {} }) } } })
vi.mock('@/components/dashboard/qr-dialog', () => ({ default: () => null }))
vi.mock('@/v8/restaurant/front-desk/public/phone-drawer/index', () => ({ PhoneReservationDrawer: () => null }))
vi.mock('@/v8/restaurant/front-desk/public/walk-in-dialog/index', () => ({ WalkInDialog: () => null }))

import StyleDashboard from './style-dashboard'
import { firstRunPopupDismissedKey } from '@/v8/dashboard/first-run-popup'

const metric = (value: number, unit = '件') => ({ value, status: 'available' as const, unit, formula: '選択した期間の実集計' })
const snapshotOf = (style: 'restaurant' | 'salon'): StyleSnapshot => ({ style, from: '2026-10-29T15:00:00Z', to: '2026-10-30T15:00:00Z', timeZone: 'Asia/Tokyo', asOf: '2026-10-30T05:00:00Z', dateBasis: 'visit', range: 'today', metrics: { bookings: metric(4) }, previous: {}, items: [], newBookings: [], resultId: 'real' })
const scheduleOf = (style: 'restaurant' | 'salon'): StyleSchedule => ({ style, from: '2026-10-29T15:00:00Z', to: '2026-10-30T15:00:00Z', timeZone: 'Asia/Tokyo', asOf: '2026-10-30T05:00:00Z', range: 'today', display: 'list', calendarView: 'day', entries: [], columns: [], days: [], closures: [], availability: { status: 'available', reason: null, resources: [], slots: [], closedDates: [] } })
const readyStore = () => {
  storeState.store = { id: 'store-a', name: '見本 店', line_account_id: 'linked-a' }
  storeState.snapshot = { stores: [storeState.store] }
  storeState.tableDefinition = { accountId: 'a', snapshot: storeState.snapshot }
  storeState.loading = false
}
const WAITING = { id: 'w1', store_id: 'store-a', starts_at: '2026-10-30T10:00:00Z', guest_count: 2, customer_name: '見本 41', status: 'waiting', hold_minutes: 30, table_id: null, invited_at: null, hold_expires_at: null, notified_at: null, created_at: '2026-10-30T01:00:00Z', confirmation_revision: 1 }

function setStyle(style: 'restaurant' | 'salon') {
  state.get.mockResolvedValue({ success: true, data: { style, styleSelected: true, answers: { image: { mode: 'configured', value: 'simple' } }, cards: [], version: 2, metricIds: ['bookings'] } })
  state.summary.mockResolvedValue({ data: snapshotOf(style) })
  state.schedule.mockResolvedValue({ success: true, data: scheduleOf(style) })
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const id of ['a', 'b']) localStorage.setItem(firstRunPopupDismissedKey(id), '1')
  storeState.store = null; storeState.snapshot = null; storeState.tableDefinition = undefined; storeState.loading = true; storeState.error = null; storeState.dayReservations = null; storeState.dayReservationsFailed = false; storeState.confirmedStoreId = ''; storeState.settled = undefined
  state.role = 'admin'
  state.account = 'a'
  setStyle('restaurant')
  state.warnings.mockResolvedValue({ success: true, data: { count: 0, items: [] } })
  state.items.mockResolvedValue({ success: true, data: { items: [] } })
  state.listSeatWaitlist.mockImplementation((_account: string, params: { status?: string }) => Promise.resolve({ success: true, data: { waitlist: params.status === 'waiting' ? [WAITING] : [] } }))
})
afterEach(() => { cleanup(); localStorage.clear() })

const waitlistItem = () => screen.getByRole('button', { name: '席のキャンセル待ち' }).closest('section') as HTMLElement

it('飲食の書ける人は、店が決まってから、その店のキャンセル待ちだけを読み、人数の札と行を出す', async () => {
  const view = render(<StyleDashboard style="restaurant" />)
  await screen.findByRole('button', { name: '席のキャンセル待ち' })
  expect(state.listSeatWaitlist).not.toHaveBeenCalled()
  readyStore()
  view.rerender(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(within(waitlistItem()).getByText('見本 41さま')).toBeTruthy())
  expect(new Set(state.listSeatWaitlist.mock.calls.map(([account, params]) => `${account}/${params.storeId}`))).toEqual(new Set(['a/store-a']))
  expect(within(waitlistItem()).getByText('1人')).toBeTruthy()
  expect(within(waitlistItem()).getByRole('link', { name: /すべて見る/ }).getAttribute('href')).toBe('/restaurant-test/reservations/waitlist?store=store-a')
})

it('閲覧のみは店が決まっても読まず、項目は「—」のまま', async () => {
  state.role = 'viewer'
  readyStore()
  render(<StyleDashboard style="restaurant" />)
  await screen.findByRole('button', { name: '席のキャンセル待ち' })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(state.listSeatWaitlist).not.toHaveBeenCalled()
  expect(within(waitlistItem()).getByText('—')).toBeTruthy()
})

it('飲食以外の業種では読まない', async () => {
  setStyle('salon')
  readyStore()
  render(<StyleDashboard style="salon" />)
  await waitFor(() => expect(state.summary).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(state.listSeatWaitlist).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '席のキャンセル待ち' })).toBeNull()
})

const careItem = () => screen.getByRole('button', { name: '今日気をつけること' }).closest('section') as HTMLElement
const dayOf = (rows: unknown[]) => ({ accountId: 'a', storeId: 'store-a', day: jstDate(), rows, readAt: new Date(), previous: false })
const ALLERGIC = { id: 'r1', store_id: 'store-a', source: 'line', customer_name: '見本 山田', guest_count: 2, starts_at: new Date().toISOString(), ends_at: new Date().toISOString(), status: 'confirmed', allergies: [{ kind: 'option', value: 'えび' }], allergy_note: 'えび', note: null, course_id: null, course_name: null }

it('「今日気をつけること」は今の店の今日の予約のアレルギーを出し、集計の口が読めない時も残す', async () => {
  readyStore(); storeState.dayReservations = dayOf([ALLERGIC])
  const view = render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(careItem().textContent).toContain('アレルギー 1件（見本 山田さま）'))
  view.unmount()
  state.summary.mockRejectedValue(new Error('summary'))
  ;(storeState as { today?: unknown }).today = []
  render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(careItem().textContent).toContain('アレルギー 1件（見本 山田さま）'))
  delete (storeState as { today?: unknown }).today
})

it('予約を読めない時の「今日気をつけること」は「—」「なし」にしない', async () => {
  readyStore(); storeState.dayReservationsFailed = true
  render(<StyleDashboard style="restaurant" />)
  await screen.findByRole('button', { name: '今日気をつけること' })
  await waitFor(() => expect(careItem().textContent).toContain('確認できません'))
  expect(careItem().textContent).not.toMatch(/—|なし|ありません/)
})

it('右の列ごと閉じている狭い板でも、気をつけることの件数か「確認できません」をタブの段に残す', async () => {
  readyStore(); storeState.dayReservations = dayOf([ALLERGIC])
  const view = render(<StyleDashboard style="restaurant" />)
  const toggle = await screen.findByRole('button', { name: '今日の確認を見る' })
  await waitFor(() => expect(within(toggle.parentElement as HTMLElement).getByText('注意 1')).toBeTruthy())
  expect((toggle.parentElement as HTMLElement).querySelector('[title*="見本 山田さま"]')).toBeTruthy()
  storeState.dayReservations = null; storeState.dayReservationsFailed = true
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(within(toggle.parentElement as HTMLElement).getByText('注意 確認できません')).toBeTruthy()
})

it('前回の数字は、同じ本人・同じ権限の時だけ最新を待つ間に出す', async () => {
  const person = (id: string, role: string) => ({ id, role, permissionKeys: [] }) as unknown as StaffMember
  const number = () => document.body.textContent?.includes('987') ?? false
  storeState.confirmedStoreId = 'store-a'
  // 前の人の控えが残ったまま、次の人がそのまま開いた時を毎回作る。
  const openAfterAdminA = async (next: StaffMember) => {
    rememberStaffIdentity(person('staff-a', 'admin'))
    state.summary.mockResolvedValue({ data: { ...snapshotOf('restaurant'), metrics: { bookings: metric(987) } } })
    const first = render(<StyleDashboard style="restaurant" />)
    await waitFor(() => expect(number()).toBe(true))
    first.unmount()
    state.summary.mockReturnValue(new Promise(() => {}))
    rememberStaffIdentity(next)
    const view = render(<StyleDashboard style="restaurant" />)
    const shown = number()
    await new Promise((resolve) => setTimeout(resolve, 50))
    const later = number()
    view.unmount()
    return [shown, later]
  }
  expect(await openAfterAdminA(person('staff-a', 'admin'))).toEqual([true, true])
  expect(await openAfterAdminA(person('staff-b', 'admin'))).toEqual([false, false])
  expect(await openAfterAdminA(person('staff-a', 'staff'))).toEqual([false, false])
  forgetStaffIdentity()
})

it('前回の数字は、選んでいる店が控えの店と同じと確かめられた時だけ出す', async () => {
  rememberStaffIdentity({ id: 'staff-store', role: 'admin', permissionKeys: [] } as unknown as StaffMember)
  const number = () => document.body.textContent?.includes('987') ?? false
  storeState.confirmedStoreId = 'store-a'
  state.summary.mockResolvedValue({ data: { ...snapshotOf('restaurant'), metrics: { bookings: metric(987) } } })
  const first = render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(number()).toBe(true))
  first.unmount()
  state.summary.mockReturnValue(new Promise(() => {}))
  for (const [confirmed, shown] of [['', false], ['store-b', false], ['store-a', true]] as const) {
    storeState.confirmedStoreId = confirmed
    const view = render(<StyleDashboard style="restaurant" />)
    expect(number()).toBe(shown)
    view.unmount()
  }
  forgetStaffIdentity()
})

const TWO_STORES: Record<string, number> = { 'store-a': 111, 'store-b': 222, '': 333 }
const shows = (value: number) => document.body.textContent?.includes(String(value)) ?? false
const saved = () => Object.entries(localStorage).filter(([key]) => key.includes('dashboard:a|')).map(([, value]) => String(value))
/** 同じアカウントに2つの店がある口。店を指定しないと両方の合計を返す。 */
function twoStores() {
  state.summary.mockImplementation((_account: string, query: { store_id?: string }) => Promise.resolve({ data: { ...snapshotOf('restaurant'), metrics: { bookings: metric(TWO_STORES[query.store_id ?? '']) } } }))
}
const me = (id: string) => rememberStaffIdentity({ id, role: 'admin', permissionKeys: [] } as unknown as StaffMember)

it('同じアカウントに2つの店がある時、数字と予定は確かめた店を指定して読み、その店の控えに残す', async () => {
  me('two-stores'); twoStores(); storeState.confirmedStoreId = 'store-b'
  const view = render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(shows(222)).toBe(true))
  for (const read of [state.summary, state.schedule]) expect(read.mock.calls.map(([, query]) => query.store_id)).toEqual(['store-b'])
  expect(saved()).toHaveLength(1)
  expect(JSON.parse(saved()[0]!).value).toMatchObject({ storeId: 'store-b', summary: { metrics: { bookings: { value: 222 } } } })
  // 店を切り替えたら、読み終わるまで前の店の数字を出さない。
  let answer!: (value: unknown) => void
  state.summary.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
  storeState.confirmedStoreId = 'store-a'
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(shows(222)).toBe(false)
  await act(async () => answer({ data: { ...snapshotOf('restaurant'), metrics: { bookings: metric(111) } } }))
  expect(shows(111)).toBe(true)
  expect(state.summary.mock.lastCall![1].store_id).toBe('store-a')
  forgetStaffIdentity()
})

it('店が後から決まる時は、決まるまで読まない。決まらずに読んだ数字は控えに残さず、決まったら店を指定して読み直す', async () => {
  me('late-store'); twoStores(); storeState.settled = false
  const view = render(<StyleDashboard style="restaurant" />)
  await act(async () => {})
  expect(state.summary).not.toHaveBeenCalled()
  storeState.settled = true
  view.rerender(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(shows(333)).toBe(true))
  expect(saved()).toEqual([])
  storeState.confirmedStoreId = 'store-b'
  view.rerender(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(shows(222)).toBe(true))
  expect(shows(333)).toBe(false)
  expect(JSON.parse(saved()[0]!).value).toMatchObject({ storeId: 'store-b', summary: { metrics: { bookings: { value: 222 } } } })
  forgetStaffIdentity()
})

it.each(['summary', 'schedule'] as const)('最新を読めた後に %s の読み直しが失敗したら、入場時の控えへ戻さず、直前の数字を時刻と失敗の表示つきで残す', async (name) => {
  me(`keep-latest-${name}`); storeState.confirmedStoreId = 'store-b'
  const answer = (value: number) => ({ data: { ...snapshotOf('restaurant'), metrics: { bookings: metric(value) } } })
  state.summary.mockResolvedValue(answer(987))
  const first = render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(shows(987)).toBe(true))
  first.unmount()
  state.summary.mockResolvedValue(answer(654))
  const view = render(<StyleDashboard style="restaurant" />)
  expect(shows(987)).toBe(true)
  await waitFor(() => expect(shows(654)).toBe(true))
  // 店の確かめ直しに失敗している間も、読む店と表示は変えない。
  storeState.confirmedStoreId = ''; storeState.error = new Error('offline')
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(shows(654)).toBe(true)
  state[name].mockRejectedValue(new Error('offline'))
  fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
  await waitFor(() => expect(document.querySelector('[data-dashboard-previous="failed"]')?.textContent ?? '').toMatch(/^前回 \d{1,2}:\d{2} の表示（読み直せませんでした）$/))
  expect(shows(654)).toBe(true)
  expect(shows(987)).toBe(false)
  expect(state[name].mock.lastCall![1].store_id).toBe('store-b')
  forgetStaffIdentity()
})

it('数字の控えに、アレルギーの品目や面談の URL などの使わない項目を残さない', async () => {
  me('slim'); storeState.confirmedStoreId = 'store-a'
  const booking = { id: 'b1', version: 1, updatedAt: null, kind: 'restaurant', friendId: null, personKey: 'phone:09000000000', name: '見本 山田', startsAt: '2026-10-30T10:00:00Z', endsAt: '2026-10-30T11:00:00Z', requestedAt: '2026-10-30T01:00:00Z', status: 'confirmed', staffId: null, menuId: null, storeId: 'store-a', slotId: null, partySize: 2, price: 0, visited: false, attendance: null, held: false, meetingMode: null, meetingUrl: 'https://example.invalid/meet', location: null, outcome: null, source: 'line', entryPoint: null, refCode: null, designation: null, cancelledAt: null, confirmedResponse: null, participationMode: null }
  state.summary.mockResolvedValue({ data: { ...snapshotOf('restaurant'), items: [booking], newBookings: [booking], sidebar: { today: jstDate(), attention: [{ id: 'b1', name: '見本 山田', friendId: null, startsAt: booking.startsAt, allergy: 'えび', allergenOverlap: ['かに'], anniversary: false, noShowHistory: true }], waitlist: [], noNextBooking: [] } } })
  state.schedule.mockResolvedValue({ data: { ...scheduleOf('restaurant'), entries: [{ id: 'restaurant:b1', kind: 'restaurant', columnIds: [], startsAt: booking.startsAt, endsAt: booking.endsAt, title: '席のみ', booking }] } })
  render(<StyleDashboard style="restaurant" />)
  await waitFor(() => expect(saved()).toHaveLength(1))
  expect(saved()[0]).toContain('見本 山田')
  for (const secret of ['えび', 'かに', '09000000000', 'example.invalid']) expect(saved()[0]).not.toContain(secret)
  forgetStaffIdentity()
})

/* 1152＝右の列が盤の下へ回り、タブの段の押し口で開け閉めする幅。1440＝右の列が横に並び、細い帯へ畳む幅。 */
describe.each([['1152', 1000], ['1440', 1288]] as const)('幅 %s の「今日気をつけること」', (name, width) => {
  const wide = name === '1440'
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    const computed = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => new Proxy(computed(element, pseudo), { get: (target, key) => key === 'containerName' ? (element.hasAttribute('data-page') ? 'v8-page' : '') : Reflect.get(target, key) }))
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    readyStore()
    // 細い帯の件数は項目の合計なので、待っている人を空にして注意だけを数える。
    state.listSeatWaitlist.mockResolvedValue({ success: true, data: { waitlist: [] } })
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const page = () => <div data-page><StyleDashboard style="restaurant" /></div>
  const outside = () => screen.getByRole('button', { name: /今日の確認を見る|右の列を畳む/ }).parentElement as HTMLElement
  const region = () => screen.getByRole('region', { name: '今日の確認' })
  /** 閉じた時に外から見える物。1152はタブの段の札、1440は細い帯の札と印。 */
  const closedText = () => wide
    ? [...region().querySelectorAll('[aria-label]')].map((node) => node.getAttribute('aria-label')).join(' ')
    : outside().textContent ?? ''
  const close = () => { if (wide) fireEvent.click(within(region()).getByRole('button', { name: '今日の確認を畳む' })) }
  const open = () => fireEvent.click(wide ? within(region()).getByRole('button', { name: '今日の確認を開く' }) : screen.getByRole('button', { name: '今日の確認を見る' }))

  it('最新を待つ間は閉じていても「確認中」、失敗したら「確認できません」が見え、開くと同じ事が読める', async () => {
    storeState.dayReservations = { ...dayOf([ALLERGIC]), previous: true }
    const view = render(page())
    await screen.findByRole('button', { name: '今日気をつけること' })
    close()
    expect(closedText()).toContain('確認中')
    expect(closedText()).not.toMatch(/注意 \d/)
    open()
    expect(careItem().textContent).toContain('アレルギーの最新を確認しています')
    if (wide) close(); else fireEvent.click(screen.getByRole('button', { name: '右の列を畳む' }))
    storeState.dayReservationsFailed = true
    view.rerender(page())
    expect(closedText()).toContain('確認できません')
    open()
    expect(careItem().textContent).toContain('アレルギーの最新を確認できません')
  })

  it('見えていた注意は、読み直しの失敗でも消さず、件数と「確認できません」を一緒に出す', async () => {
    storeState.dayReservations = dayOf([ALLERGIC])
    const view = render(page())
    await screen.findByRole('button', { name: '今日気をつけること' })
    close()
    expect(closedText()).toMatch(wide ? /確認が要るもの 1件/ : /注意 1/)
    expect(closedText()).not.toMatch(/確認中|確認できません/)
    for (const fail of [() => { storeState.dayReservationsFailed = true }, () => { storeState.store = null; storeState.error = new Error('offline') }]) {
      fail()
      view.rerender(page())
      expect(closedText()).toMatch(wide ? /確認が要るもの 1件/ : /注意 1・確認できません/)
      expect(closedText()).toContain('確認できません')
    }
    open()
    expect(careItem().textContent).toContain('見本 山田さま')
  })
})
