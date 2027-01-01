// @vitest-environment happy-dom
/* 飲食店のタブ内で、既存の一覧・店舗の読み込み状態を保つ。 */
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}))

const noop = () => {}
const scope = vi.hoisted(() => ({ tab: 'bookings', role: 'owner' as string | null, loading: false, settled: true, error: null as unknown, today: true, store: null as null | { id: string; name: string } }))

vi.mock('./use-style-dashboard', () => ({
  useStyleDashboard: () => ({
    cfg: {
      title: 'サロン', tabs: { main: '台帳', bookings: '予約', people: 'お客さま', analytics: '分析' },
      staffNoun: '担当', search: '名前・電話で探す', primary: '予約を入れる',
      views: [{ value: 'board', label: '盤' }], defaultView: 'board',
      links: { bookings: '/booking/bookings', people: '/friends' },
    },
    router: { push: () => {} },
    tab: scope.tab, subTab: null, view: 'board', range: 'today', days: '30',
    accountId: 'account-a', role: scope.role, canWrite: true,
    date: '2026-10-30', setDate: noop, staff: 'all', setStaff: noop,
    compare: 'last_week', setCompare: noop, search: '', setSearch: noop,
    failed: false, analytics: null, analyticsFailed: false, layout: null,
    applyPresentation: () => true, metricSelectionFallback: false, reloadPresentation: noop,
    defaultMetrics: [], viewOpen: false, setViewOpen: noop,
    closureOpen: false, setClosureOpen: noop, phoneOpen: false, setPhoneOpen: noop,
    walkInOpen: false, setWalkInOpen: noop, busy: '', setBusy: noop,
    rosterId: null, setRosterId: noop, asideOpen: false, setAsideOpen: noop,
    floor: null, loadedAt: '2026-10-30T01:02:00+09:00', store: { accountId: 'account-a', store: scope.store, loading: scope.loading, settled: scope.settled, error: scope.error, reload: noop }, tables: [],
    setParam: noop, load: noop, loadAnalytics: noop, setCardDefaults: noop,
    roster: null, rosterRow: null, today: scope.today ? { kpis: [], rows: [], side: [] } : null,
    preparing: { dialog: null, open: noop }, openPayment: noop, reload: noop,
    subtitle: '', openRow: noop, markVisit: noop, markNoShow: noop, approve: noop,
    undoVisit: noop, cancelRow: null, setCancelRow: noop, refundRow: null, setRefundRow: noop,
    resultRow: null, setResultRow: noop, classRow: null, setClassRow: noop,
    menuFor: () => [], confirmCancel: noop, saveResult: noop, testMode: false,
    alertAction: noop, attend: noop, KIND: {}, saveClosure: noop, addNew: noop,
  }),
}))

vi.mock('@/v8/restaurant/reservations/index', () => ({ ReservationsPage: (props: { embedded?: boolean; storeId?: string }) => <div data-testid="bookings-list">{props.embedded ? `予約一覧：${props.storeId}` : '別画面'}</div> }))
vi.mock('./upcoming-customers', () => ({ UpcomingCustomers: (props: { storeId: string }) => <div data-testid="people-list">{`予約済みのお客さま：${props.storeId}`}</div> }))
import StyleDashboard from './style-dashboard'

beforeEach(() => { scope.role = 'owner'; scope.loading = false; scope.settled = true; scope.error = null; scope.today = true; vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }))) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })


it('予約タブの中に選択した店舗の既存の一覧を出す', async () => {
  scope.tab = 'bookings'
  scope.store = { id: 'store-1', name: '本店' }
  render(<StyleDashboard style="restaurant" />)
  expect((await screen.findByTestId('bookings-list')).textContent).toBe('予約一覧：store-1')
  expect(screen.queryByText(/一覧は専用の画面にあります/)).toBeNull()
})
it('お客さまタブの中に、選択した店舗の予約済みのお客さまを出す', async () => {
  scope.tab = 'people'
  scope.store = { id: 'store-1', name: '本店' }
  render(<StyleDashboard style="restaurant" />)
  expect((await screen.findByTestId('people-list')).textContent).toBe('予約済みのお客さま：store-1')
  expect(screen.queryByText(/一覧は専用の画面にあります/)).toBeNull()
})

it('店舗を読み直す間も予約一覧を残し、効かない日付の絞り込みは出さない', async () => {
  scope.tab = 'bookings'
  scope.store = { id: 'store-1', name: '本店' }
  scope.loading = true
  const view = render(<StyleDashboard style="restaurant" />)
  const list = await screen.findByTestId('bookings-list')
  expect(screen.queryByRole('group', { name: '期間' })).toBeNull()
  scope.loading = false
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(screen.getByTestId('bookings-list')).toBe(list)
})
it('店舗が未登録なら通信エラーと区別する', () => {
  scope.tab = 'bookings'
  scope.store = null
  render(<StyleDashboard style="restaurant" />)
  expect(screen.getByText('店舗がまだ登録されていません')).toBeTruthy()
  expect(screen.queryByText('店舗情報を読み込めませんでした')).toBeNull()
})
it('ダッシュボードの集計が無くてもお客さま一覧は表示する', async () => {
  scope.tab = 'people'
  scope.store = { id: 'store-1', name: '本店' }
  scope.today = false
  render(<StyleDashboard style="restaurant" />)
  expect(await screen.findByTestId('people-list')).toBeTruthy()
})

it('予約を見られない担当者にはお客さまのタブも一覧も出さず、役割の確認中は決めつけない', async () => {
  scope.tab = 'people'
  scope.store = { id: 'store-1', name: '本店' }
  scope.role = 'staff'
  const view = render(<StyleDashboard style="restaurant" />)
  expect(screen.getByText('予約を見る権限がありません')).toBeTruthy()
  expect(screen.queryByTestId('people-list')).toBeNull()
  expect(screen.queryByRole('tab', { name: 'お客さま', hidden: true })).toBeNull()
  expect(screen.getByRole('tab', { name: '予約', hidden: true })).toBeTruthy()
  scope.role = null
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(screen.queryByText('予約を見る権限がありません')).toBeNull()
  expect(screen.queryByTestId('people-list')).toBeNull()
})

it('未確定でloading=falseでも未登録を出さず、確定後だけ空状態かエラーへ移る', () => {
  scope.tab = 'bookings'; scope.store = null; scope.loading = false; scope.settled = false
  const view = render(<StyleDashboard style="restaurant" />)
  expect(screen.queryByText('店舗がまだ登録されていません')).toBeNull()
  expect(screen.queryByText('店舗情報を読み込めませんでした')).toBeNull()
  scope.settled = true
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(screen.getByText('店舗がまだ登録されていません')).toBeTruthy()
  scope.error = new Error('network')
  view.rerender(<StyleDashboard style="restaurant" />)
  expect(screen.getByText('店舗情報を読み込めませんでした')).toBeTruthy()
  expect(screen.queryByText('店舗がまだ登録されていません')).toBeNull()
})
