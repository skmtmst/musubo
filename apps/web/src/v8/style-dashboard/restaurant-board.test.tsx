// @vitest-environment happy-dom
import React from 'react'
import postcss from 'postcss'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StyleSchedule, StyleSnapshot } from '@line-crm/shared'
import type { RestaurantReservation, RestaurantSnapshot } from '@/lib/restaurant-test-api'
import { snapshotOf, store, tables } from '@/v8/restaurant/booking-kit/test-data'
import { firstRunPopupDismissedKey } from '@/v8/dashboard/first-run-popup'
import { buildStepsFromApi } from '@/v8/settings/getting-started/steps'
import { dashboardViewStorageKey } from './use-style-dashboard'
import ToastHost from '@/components/shared/toast'

const state = vi.hoisted(() => ({
  account: 'acc-1',
  role: 'admin' as string | null,
  search: '',
  replace: vi.fn(),
  push: vi.fn(),
}))

const styleCalls = vi.hoisted(() => ({
  get: vi.fn(),
  summary: vi.fn(),
  schedule: vi.fn(),
  warnings: vi.fn(),
  items: vi.fn(),
}))

const restaurantCalls = vi.hoisted(() => ({
  reservationsDay: vi.fn(),
  openingHours: vi.fn(),
  createReservation: vi.fn(),
  updateReservation: vi.fn(),
  attendance: vi.fn(),
  postSeatVisitMark: vi.fn(),
  reservationEntry: vi.fn(),
  customerHistory: vi.fn(),
  sendLineConfirmation: vi.fn(),
  snapshot: vi.fn(),
}))

const storeState = vi.hoisted(() => ({
  snapshot: null as RestaurantSnapshot | null,
  loading: false,
  error: null as Error | null,
  reload: vi.fn(async () => {}),
  /** この端末に残した前回の予約。 */
  previous: null as unknown[] | null,
}))

vi.mock('@/v8/onboarding/public/use-first-run/index', () => ({
  useFirstRun: () => ({
    status: 'ready',
    steps: buildStepsFromApi(
      ['accounts', 'featureSet', 'attributes', 'friendAdd', 'scenario', 'firstMessage'].map((key) => ({
        key,
        state: 'done',
        href: '/getting-started',
        reason: null,
      })) as Parameters<typeof buildStepsFromApi>[0],
    ),
    firstRun: null,
    starter: null,
    error: null,
    reload: vi.fn(),
    watchExpired: false,
    rewatch: vi.fn(),
  }),
}))

vi.mock('@/v8/onboarding/public/style-setup-progress/index', () => ({
  useStyleSetupProgress: (_id: string, style: string) => ({
    status: 'ready',
    progress: { style, steps: {} },
    reload: vi.fn(),
  }),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: state.push, replace: state.replace }),
  usePathname: () => '/restaurant-test/dashboard',
  useSearchParams: () => new URLSearchParams(state.search),
}))

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: state.account,
    selectedAccount: { channelId: state.account, basicId: '@store', displayName: 'THE SHED' },
  }),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => state.role,
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/v8/restaurant/dashboard/public/use-store-today/index', () => ({
  useStoreToday: () => ({
    accountId: state.account,
    today: storeState.previous ?? [],
    showingPrevious: storeState.previous !== null,
    closeTasks: [],
    media: [],
    snapshot: storeState.snapshot,
    store: storeState.snapshot?.stores[0] ?? null,
    tableDefinition: storeState.snapshot ? { accountId: state.account, snapshot: storeState.snapshot } : undefined,
    loading: storeState.loading,
    error: storeState.error,
    reload: storeState.reload,
  }),
}))

vi.mock('@/components/shared/preparing-dialog', () => ({
  PREPARING_TITLE: 'preparing',
  PREPARING_WORD: '準備中',
  usePreparingDialog: () => ({ open: vi.fn(), dialog: null }),
}))

vi.mock('@/lib/api/helpers/styles', () => ({
  styleApi: {
    get: styleCalls.get,
    summary: styleCalls.summary,
    schedule: styleCalls.schedule,
    warnings: styleCalls.warnings,
    starterItems: styleCalls.items,
    starterSet: vi.fn().mockResolvedValue({ success: true, data: { definition: { items: [] } } }),
  },
}))

vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return {
    ...actual,
    restaurantTestApi: {
      ...actual.restaurantTestApi,
      ...restaurantCalls,
    },
  }
})

vi.mock('@/lib/api/helpers/reservation-board', () => ({
  allBoardPages: vi.fn(async () => []),
  reservationBoardApi: {
    floors: vi.fn(async () => ({ data: [] })),
    move: vi.fn(async () => {}),
  },
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      entryRoutes: {
        ...actual.api.entryRoutes,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
      friends: {
        ...actual.api.friends,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
      },
    },
    bookingApi: {
      ...actual.bookingApi,
      getPaymentConfig: vi.fn().mockResolvedValue({ data: {} }),
    },
  }
})

import StyleDashboard from './style-dashboard'
import { ApiError } from '@/lib/api/transport/errors'
import { jstToday } from './date-range'
import { reservationBoardApi } from '@/lib/api/helpers/reservation-board'

const metric = (value: number, unit = '件') => ({
  value,
  status: 'available' as const,
  unit,
  formula: '選択した期間の実集計',
})

function buildStyleSnapshot(todayDate: string): StyleSnapshot {
  return {
    style: 'restaurant',
    from: `${todayDate}T00:00:00+09:00`,
    to: `${todayDate}T23:59:59+09:00`,
    timeZone: 'Asia/Tokyo',
    asOf: `${todayDate}T12:00:00+09:00`,
    dateBasis: 'visit',
    range: 'today',
    metrics: {
      bookings: metric(1),
      guests: metric(2, '人'),
      firstTime: metric(1),
      regular: metric(0),
      unseated: metric(0),
      mediaCloseTasks: metric(0),
      attention: metric(0),
      freeTables: metric(3, '卓'),
      noShowRate: metric(0.02, '%'),
    },
    previous: {},
    items: [],
    newBookings: [],
    resultId: 'real',
  }
}

function buildStyleSchedule(todayDate: string): StyleSchedule {
  return {
    style: 'restaurant',
    from: `${todayDate}T00:00:00+09:00`,
    to: `${todayDate}T23:59:59+09:00`,
    timeZone: 'Asia/Tokyo',
    asOf: `${todayDate}T12:00:00+09:00`,
    range: 'today',
    display: 'list',
    calendarView: 'day',
    entries: [],
    columns: [],
    days: [],
    closures: [],
    availability: { status: 'available', reason: null, resources: [], slots: [], closedDates: [] },
  }
}

function sampleReservation(todayDate: string, overrides: Partial<RestaurantReservation> = {}): RestaurantReservation {
  return {
    id: 'res-1',
    store_id: store.id,
    store_name: store.name,
    source: 'phone',
    external_id: null,
    customer_name: '山田 太郎',
    customer_phone: '09012345678',
    line_uid: null,
    guest_count: 2,
    starts_at: new Date(`${todayDate}T18:00:00+09:00`).toISOString(),
    ends_at: new Date(`${todayDate}T20:00:00+09:00`).toISOString(),
    table_id: 't1',
    table_label: 'T1',
    course_id: null,
    course_name: '季節のコース',
    status: 'confirmed',
    allergy_note: '海老',
    note: null,
    sync_direction: 'inbound_only',
    customer_version: 1,
    ...overrides,
  }
}

describe('飲食店ダッシュボードの「盤（時間×卓）」', () => {
  let todayDate: string

  beforeEach(() => {
    vi.clearAllMocks()
    state.replace.mockReset()
    state.push.mockReset()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 })))
    localStorage.clear()
    state.account = 'acc-1'
    state.role = 'admin'
    state.search = ''
    localStorage.setItem(firstRunPopupDismissedKey(state.account), '1')

    // 夜のCIでも19時の予約が過去にならないよう、予約受付前の朝に固定する。
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-08T01:00:00Z'))
    todayDate = jstToday()
    const activeTables = tables.filter((t) => t.is_active)
    storeState.snapshot = snapshotOf({ stores: [store], tables: activeTables }) as RestaurantSnapshot
    storeState.loading = false
    storeState.error = null

    styleCalls.get.mockResolvedValue({
      success: true,
      data: {
        style: 'restaurant',
        styleSelected: true,
        answers: {},
        cards: [],
        version: 1,
        metricIds: ['bookings', 'attention', 'freeTables', 'noShowRate', 'newBookings'],
      },
    })
    styleCalls.warnings.mockResolvedValue({ success: true, data: { count: 0, items: [] } })
    styleCalls.items.mockResolvedValue({ success: true, data: { items: [] } })
    styleCalls.summary.mockResolvedValue({ data: buildStyleSnapshot(todayDate) })
    styleCalls.schedule.mockResolvedValue({ success: true, data: buildStyleSchedule(todayDate) })

    restaurantCalls.reservationsDay.mockResolvedValue({
      data: { reservations: [sampleReservation(todayDate)] },
    })
    restaurantCalls.openingHours.mockResolvedValue({
      data: {
        hours: Array.from({ length: 7 }, (_, weekday) => ({
          weekday,
          periods: [{ opensAt: '17:00', closesAt: '23:00' }],
        })),
      },
    })
    restaurantCalls.customerHistory.mockResolvedValue({
      data: { visitCount: 2, visits: [] },
    })
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('開いた直後（URL に表示の指定がなく、端末に覚えた表示も無い）は「盤（時間×卓）」を出し、URL も端末の記憶も変えない', async () => {
    const key = dashboardViewStorageKey(state.account, 'restaurant')
    expect(localStorage.getItem(key)).toBeNull()
    render(<StyleDashboard style="restaurant" />)

    const viewSwitch = await screen.findByRole('group', { name: '表示' })
    expect(within(viewSwitch).getByRole('button', { name: '盤（時間×卓）' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => {
      expect(document.querySelector('[data-reservation-board][data-axis="resource"]')).not.toBeNull()
    })
    expect(await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })).toBeTruthy()
    expect(restaurantCalls.reservationsDay).toHaveBeenCalledWith(state.account, store.id, todayDate)
    // 数と予定の読み込みも、最初から盤（卓の軸）の形で頼む。
    expect(styleCalls.schedule).toHaveBeenCalledWith(state.account, expect.objectContaining({ display: 'board', axis: 'table' }))
    expect(styleCalls.schedule).not.toHaveBeenCalledWith(state.account, expect.objectContaining({ display: 'list' }))
    // 開いただけでは URL に表示の指定を足さず、端末にも覚えない（自分で選んだ時だけ覚える）。
    expect(state.replace.mock.calls.some(([url]) => String(url).includes('view='))).toBe(false)
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('一覧を選ぶと URL に ?view=list を付け、初期の盤に戻すと外す。どちらも端末には覚えない', async () => {
    const key = dashboardViewStorageKey(state.account, 'restaurant')
    render(<StyleDashboard style="restaurant" />)
    const viewSwitch = await screen.findByRole('group', { name: '表示' })

    fireEvent.click(within(viewSwitch).getByRole('button', { name: '一覧' }))
    expect(state.replace).toHaveBeenLastCalledWith('/restaurant-test/dashboard?view=list', { scroll: false })
    await waitFor(() => expect(document.querySelector('[data-reservation-board]')).toBeNull())
    expect(within(viewSwitch).getByRole('button', { name: '一覧' }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(within(viewSwitch).getByRole('button', { name: '盤（時間×卓）' }))
    expect(state.replace).toHaveBeenLastCalledWith('/restaurant-test/dashboard', { scroll: false })
    await waitFor(() => expect(document.querySelector('[data-reservation-board][data-axis="resource"]')).not.toBeNull())
    expect(localStorage.getItem(key)).toBeNull()
  })

  it.each(['floor', 'list', 'calendar'])('端末に前の表示「%s」が残っていても、URL に指定が無ければ盤で開く', async (stored) => {
    localStorage.setItem(dashboardViewStorageKey(state.account, 'restaurant'), stored)
    render(<StyleDashboard style="restaurant" />)
    const viewSwitch = await screen.findByRole('group', { name: '表示' })
    expect(within(viewSwitch).getByRole('button', { name: '盤（時間×卓）' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => expect(document.querySelector('[data-reservation-board][data-axis="resource"]')).not.toBeNull())
  })

  it('座席表を見たあと URL の指定が外れたら、選んだ表示を引きずらず盤へ戻る', async () => {
    let rerenderHarness: (() => void) | null = null
    state.replace.mockImplementation((href: string) => {
      const queryIndex = href.indexOf('?')
      state.search = queryIndex >= 0 ? href.slice(queryIndex + 1) : ''
      rerenderHarness?.()
    })
    function NavigationHarness() {
      const [, setRevision] = React.useState(0)
      rerenderHarness = () => setRevision((n) => n + 1)
      return <StyleDashboard style="restaurant" />
    }
    render(<NavigationHarness />)
    const pressed = (name: string) => within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name }).getAttribute('aria-pressed')
    fireEvent.click(within(await screen.findByRole('group', { name: '表示' })).getByRole('button', { name: '座席表' }))
    await waitFor(() => expect(pressed('座席表')).toBe('true'))
    expect(state.search).toBe('view=floor')
    React.act(() => { state.search = ''; rerenderHarness?.() })
    await waitFor(() => expect(pressed('盤（時間×卓）')).toBe('true'))
  })

  it('座席表は1枚目の階から開き、階を選ぶとその階の卓に替わる', async () => {
    const floorOf = (id: string, name: string, tableId: string) => ({ id, name, storeId: 'store-1', width: 600, height: 400, version: 1, outline: [], fixtures: [], tables: [{ id: tableId, x: 80, y: 80, width: 90, height: 80, rotation: 0, shape: 'rectangle' }] })
    vi.mocked(reservationBoardApi.floors).mockResolvedValue({ data: [floorOf('f1', '1階', 'first'), floorOf('f2', '2階', 'second')] } as never)
    state.search = 'view=floor'
    render(<StyleDashboard style="restaurant" />)
    const floors = await screen.findByRole('group', { name: '階・エリア' })
    const drawn = (id: string) => within(screen.getByRole('region', { name: '座席表の表示範囲' })).queryAllByRole('button', { name: new RegExp(id) }).length > 0
    expect([drawn('first'), drawn('second')]).toEqual([true, false])
    fireEvent.click(within(floors).getByRole('button', { name: '2階' }))
    expect([drawn('first'), drawn('second')]).toEqual([false, true])
  })

  it('URL の ?view=list は端末に覚えた盤より優先し、ほかの表示の指定（?view=board）も覚えた一覧より優先する', async () => {
    const key = dashboardViewStorageKey(state.account, 'restaurant')
    localStorage.setItem(key, 'board')
    state.search = 'view=list'
    const first = render(<StyleDashboard style="restaurant" />)
    const viewSwitch = await screen.findByRole('group', { name: '表示' })
    expect(within(viewSwitch).getByRole('button', { name: '一覧' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[data-reservation-board]')).toBeNull()
    first.unmount()

    localStorage.setItem(key, 'list')
    state.search = 'view=board'
    render(<StyleDashboard style="restaurant" />)
    const secondSwitch = await screen.findByRole('group', { name: '表示' })
    expect(within(secondSwitch).getByRole('button', { name: '盤（時間×卓）' }).getAttribute('aria-pressed')).toBe('true')
    await waitFor(() => {
      expect(document.querySelector('[data-reservation-board][data-axis="resource"]')).not.toBeNull()
    })
  })

  it('ほかの業種は、選んだ表示を端末に覚えて次もその表示で開く', async () => {
    const key = dashboardViewStorageKey(state.account, 'salon')
    const first = render(<StyleDashboard style="salon" />)
    fireEvent.click(within(await screen.findByRole('group', { name: '表示' })).getByRole('button', { name: '一覧' }))
    expect(localStorage.getItem(key)).toBe('list')
    first.unmount()
    render(<StyleDashboard style="salon" />)
    expect(within(await screen.findByRole('group', { name: '表示' })).getByRole('button', { name: '一覧' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('ほかの業種では、端末への保存が失敗しても画面内の表示選択は巻き戻らず、アカウントを切り替えたときは別アカウントの記憶と分離される', async () => {
    const acc1Key = dashboardViewStorageKey('acc-1', 'salon')
    const acc2Key = dashboardViewStorageKey('acc-2', 'salon')
    localStorage.setItem(acc1Key, 'calendar')
    localStorage.setItem(acc2Key, 'list')
    state.account = 'acc-1'
    state.search = 'view=list'

    const setItemSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    let rerenderHarness: (() => void) | null = null
    state.replace.mockImplementation((href: string) => {
      const queryIndex = href.indexOf('?')
      state.search = queryIndex >= 0 ? href.slice(queryIndex + 1) : ''
      rerenderHarness?.()
    })

    function NavigationHarness() {
      const [, setRevision] = React.useState(0)
      rerenderHarness = () => setRevision((n) => n + 1)
      return <StyleDashboard style="salon" />
    }

    try {
      render(<NavigationHarness />)
      const viewSwitch = await screen.findByRole('group', { name: '表示' })
      expect(within(viewSwitch).getByRole('button', { name: '一覧' }).getAttribute('aria-pressed')).toBe('true')

      fireEvent.click(within(viewSwitch).getByRole('button', { name: '盤（時間×担当）' }))

      expect(state.search).toBe('')
      expect(localStorage.getItem(acc1Key)).toBe('calendar')
      await waitFor(() => {
        expect(within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name: '盤（時間×担当）' }).getAttribute('aria-pressed')).toBe('true')
      })

      // 別アカウント（acc-2）へ切り替えると、acc-1 の画面内選択を引き継がず acc-2 の記憶（一覧）を出す
      state.account = 'acc-2'
      rerenderHarness?.()
      await waitFor(() => {
        expect(within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name: '一覧' }).getAttribute('aria-pressed')).toBe('true')
      })

      // URL に view が無い初期状態から保存失敗中に切り替えたあと、別の URL 条件が変わっても巻き戻らない
      state.account = 'acc-2'
      rerenderHarness?.()
      await waitFor(() => {
        expect(within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name: '一覧' }).getAttribute('aria-pressed')).toBe('true')
      })
      fireEvent.click(within(await screen.findByRole('group', { name: '表示' })).getByRole('button', { name: '盤（時間×担当）' }))
      state.search = 'range=week'
      rerenderHarness?.()
      await waitFor(() => {
        expect(within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name: '盤（時間×担当）' }).getAttribute('aria-pressed')).toBe('true')
      })

      // 元のアカウント（acc-1）へ戻すと、この画面内で選んだ盤を維持する
      state.search = ''
      state.account = 'acc-1'
      rerenderHarness?.()
      await waitFor(() => {
        expect(within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name: '盤（時間×担当）' }).getAttribute('aria-pressed')).toBe('true')
      })

      // acc-1 でカレンダーを選んだあと、記憶が空の acc-3 へ切り替えても acc-1 の選択が漏れない
      fireEvent.click(within(await screen.findByRole('group', { name: '表示' })).getByRole('button', { name: 'カレンダー' }))
      await waitFor(() => {
        expect(within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name: 'カレンダー' }).getAttribute('aria-pressed')).toBe('true')
      })
      state.search = ''
      state.account = 'acc-3'
      rerenderHarness?.()
      await waitFor(() => {
        expect(within(screen.getByRole('group', { name: '表示' })).getByRole('button', { name: '盤（時間×担当）' }).getAttribute('aria-pressed')).toBe('true')
      })
    } finally {
      setItemSpy.mockRestore()
    }
  })

  it('開いたまま予約の権限が無くなったら、盤に出していた予約も消す。通信の失敗では残す', async () => {
    const shown = () => screen.queryAllByText(new RegExp(sampleReservation(todayDate).customer_name)).length > 0
    render(<StyleDashboard style="restaurant" />)
    await waitFor(() => expect(shown()).toBe(true))
    const readAgain = async (error: Error) => {
      const before = restaurantCalls.reservationsDay.mock.calls.length
      restaurantCalls.reservationsDay.mockRejectedValue(error)
      fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
      await waitFor(() => expect(restaurantCalls.reservationsDay.mock.calls.length).toBeGreaterThan(before))
      await act(async () => {})
    }
    await readAgain(new Error('offline'))
    expect(shown()).toBe(true)
    await readAgain(new ApiError(403, '権限がありません'))
    expect(shown()).toBe(false)
  })

  it('前回の予約を押しても、アレルギーの無い詳細は開かず、最新を読み終えてから開く', async () => {
    state.search = 'view=board'
    const full = sampleReservation(todayDate)
    storeState.previous = [{ ...full, allergy_note: null, allergies: undefined, allergyState: undefined, customer_phone: null }]
    let answer!: (value: unknown) => void
    restaurantCalls.reservationsDay.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    try {
      render(<StyleDashboard style="restaurant" />)
      fireEvent.click(await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ }))
      await act(async () => {})
      expect(screen.queryByRole('dialog')).toBeNull()
      await act(async () => answer({ data: { reservations: [full], closures: [] } }))
      const detail = await screen.findByRole('dialog', { name: /山田 太郎.*2名/ })
      expect(detail.querySelector('[data-allergy-notice="detail"]')?.textContent).toContain('えび')
    } finally { storeState.previous = null }
  })

  it('停止中の卓は盤に出さず、番号だけでなく「卓」と分かる言葉で知らせる', async () => {
    // 有効な卓に加えて、止めている「個室B」も店の卓として持つ。
    storeState.snapshot = snapshotOf({ stores: [store], tables }) as RestaurantSnapshot
    expect(tables.some((table) => table.code === '個室B' && !table.is_active)).toBe(true)
    render(<StyleDashboard style="restaurant" />)
    const viewSwitch = await screen.findByRole('group', { name: '表示' })
    fireEvent.click(within(viewSwitch).getByRole('button', { name: '盤（時間×卓）' }))
    await waitFor(() => {
      expect(document.querySelector('[data-reservation-board][data-axis="resource"]')).not.toBeNull()
    })
    const notice = await screen.findByText('卓「個室B」は停止中のため出していません')
    expect(notice.closest('[data-design-part="notice"]')).not.toBeNull()
    expect(screen.queryByText('個室B は停止中のため出していません')).toBeNull()
  })

  it('停止中の卓は卓番ではなく座席・卓管理の表示名で知らせ、同じ表示名の卓があるときは卓番で見分ける', async () => {
    // 卓番 7 の卓の表示名は「2」。止めている「個室B」は、動いている「個室A」と同じ表示名「個室」。
    const tableSeven = { ...tables[0], id: 't7', code: '7', label: '2', is_active: 0 }
    storeState.snapshot = snapshotOf({ stores: [store], tables: [...tables, tableSeven] }) as RestaurantSnapshot
    state.search = 'view=board'
    render(<StyleDashboard style="restaurant" />)
    await waitFor(() => {
      expect(document.querySelector('[data-reservation-board][data-axis="resource"]')).not.toBeNull()
    })
    const notice = await screen.findByText('卓「個室B」「2」は停止中のため出していません')
    expect(notice.closest('[data-design-part="notice"]')).not.toBeNull()
    expect(screen.queryByText(/卓「7」|「7」は停止中/)).toBeNull()
  })

  it('盤の予約帯を押すと予約の詳細が開き、［内容を変更する］から予約台帳の編集へ進む', async () => {
    state.search = 'view=board'
    render(<StyleDashboard style="restaurant" />)

    const band = await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })
    fireEvent.click(band)

    const detail = await screen.findByRole('dialog', { name: /山田 太郎.*2名/ })
    expect(within(detail).getByText(/季節のコース/)).toBeTruthy()
    const allergy = detail.querySelector('[data-allergy-notice="detail"]')
    expect(allergy?.getAttribute('data-kind')).toBe('danger')
    expect(allergy?.textContent).toBe('アレルギー：えび予約で答えた えび')

    fireEvent.click(within(detail).getByRole('button', { name: '内容を変更する' }))
    expect(state.push).toHaveBeenCalledWith(
      `/restaurant-test/reservations?date=${encodeURIComponent(todayDate)}&id=res-1`,
    )
  })

  it.each([0, 8600])('盤の詳細から退店すると会計金額%s円と予約の版を送る', async (amount) => {
    state.search = 'view=board'
    restaurantCalls.reservationsDay.mockResolvedValue({
      data: { reservations: [sampleReservation(todayDate, { status: 'visited', customer_version: 7 })] },
    })
    restaurantCalls.attendance.mockResolvedValue({ data: { stamp: { status: 'recorded', count: 1 } } })
    render(<StyleDashboard style="restaurant" />)
    fireEvent.click(await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ }))
    const detail = await screen.findByRole('dialog', { name: /山田 太郎.*2名/ })
    fireEvent.click(within(detail).getByRole('button', { name: '退店にする' }))
    const checkout = await screen.findByRole('dialog', { name: '退店にしますか？' })
    expect(restaurantCalls.attendance).not.toHaveBeenCalled()
    fireEvent.change(within(checkout).getByRole('textbox'), { target: { value: String(amount) } })
    fireEvent.click(within(checkout).getByRole('button', { name: '退店にする' }))
    await waitFor(() => expect(restaurantCalls.attendance).toHaveBeenCalledWith(state.account, 'res-1', {
      action: 'depart', expectedVersion: 7, requestId: expect.any(String), checkoutAmount: amount,
    }))
  })

  describe('先の日付の予約を来店にする前の確かめ', () => {
    const futureDay = () => new Date(Date.parse(`${todayDate}T00:00:00+09:00`) + 7 * 86400000).toISOString().slice(0, 10)
    const warningFor = (day: string) => ({ code: 'future_reservation' as const, requiresConfirmation: true as const, reservationDate: day, today: todayDate, timezone: 'Asia/Tokyo', startsAt: `${day}T09:00:00.000Z` })
    const confirmName = '先の日付の予約を来店にしますか？'
    const entryFor = (id: string, name: string, day: string) => {
      const startsAt = `${day}T18:00:00+09:00`
      return { id, kind: 'restaurant' as const, columnIds: [], tableNames: ['T1'], startsAt, endsAt: `${day}T20:00:00+09:00`, title: name, booking: { id, version: 4, updatedAt: null, kind: 'restaurant' as const, friendId: null, personKey: id, name, startsAt, endsAt: `${day}T20:00:00+09:00`, requestedAt: startsAt, status: 'confirmed', staffId: null, menuId: null, storeId: store.id, slotId: null, partySize: 2, price: 0, visited: false, attendance: null, held: false, meetingMode: null, meetingUrl: null, location: null, outcome: null, source: 'phone', entryPoint: null, refCode: null, designation: null, cancelledAt: null, confirmedResponse: null, participationMode: null } }
    }
    const listWith = (day: string, extra: Array<[string, string]> = []) => {
      state.search = 'view=list'
      styleCalls.schedule.mockResolvedValue({ success: true, data: { ...buildStyleSchedule(todayDate), entries: [entryFor('res-1', '山田 太郎', day), ...extra.map(([id, name]) => entryFor(id, name, day))] } })
    }
    const entry = (day: string, over: Record<string, unknown> = {}) => ({ success: true, data: { reservation: { customerName: '山田 太郎', startsAt: `${day}T09:00:00.000Z`, version: 4, scopeId: store.id, attendanceWarning: null, ...over } } })

    it('盤の詳細：窓でやめたら送らず、来店にするを選んだら1回だけ送る', async () => {
      state.search = 'view=board'
      restaurantCalls.reservationsDay.mockResolvedValue({ data: { reservations: [sampleReservation(todayDate, { attendanceWarning: warningFor(futureDay()) })] } })
      restaurantCalls.attendance.mockResolvedValue({ data: { stamp: { status: 'recorded', count: 1 } } })
      render(<StyleDashboard style="restaurant" />)
      fireEvent.click(await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ }))
      const detail = await screen.findByRole('dialog', { name: /山田 太郎.*2名/ })
      fireEvent.click(within(detail).getByRole('button', { name: '来店にする', exact: true }))
      let confirm = await screen.findByRole('dialog', { name: confirmName })
      expect(within(detail).queryByText('予約を反映しています。完了するまでお待ちください。')).toBeNull()
      fireEvent.click(within(confirm).getByRole('button', { name: 'キャンセル' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: confirmName })).toBeNull())
      expect(restaurantCalls.attendance).not.toHaveBeenCalled()
      fireEvent.click(within(detail).getByRole('button', { name: '来店にする', exact: true }))
      confirm = await screen.findByRole('dialog', { name: confirmName })
      fireEvent.click(within(confirm).getByRole('button', { name: '来店にする' }))
      await waitFor(() => expect(restaurantCalls.attendance).toHaveBeenCalledOnce())
      expect(restaurantCalls.attendance.mock.calls[0][2]).toMatchObject({ action: 'visited', expectedVersion: 1 })
    })

    it('一覧の［来店］：今日の表に無い予約は1件を読み、先の日付なら窓で確かめてから送る', async () => {
      const day = futureDay()
      listWith(day)
      restaurantCalls.reservationEntry.mockResolvedValue(entry(day, { attendanceWarning: warningFor(day) }))
      restaurantCalls.postSeatVisitMark.mockResolvedValue({ success: true })
      render(<StyleDashboard style="restaurant" />)
      fireEvent.click(await screen.findByRole('button', { name: /を来店にする/ }))
      let confirm = await screen.findByRole('dialog', { name: confirmName })
      expect(restaurantCalls.reservationEntry).toHaveBeenCalledWith(state.account, 'res-1')
      fireEvent.click(within(confirm).getByRole('button', { name: 'キャンセル' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: confirmName })).toBeNull())
      expect(restaurantCalls.postSeatVisitMark).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: /を来店にする/ }))
      confirm = await screen.findByRole('dialog', { name: confirmName })
      fireEvent.click(within(confirm).getByRole('button', { name: '来店にする' }))
      await waitFor(() => expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledOnce())
      expect(restaurantCalls.postSeatVisitMark.mock.calls[0][2]).toMatchObject({ kind: 'visited', expectedVersion: 4 })
    })

    it('一覧の［来店］：確かめ情報が無ければ窓を出さずに送り、1件を読めなければ送らない', async () => {
      listWith(todayDate)
      restaurantCalls.reservationEntry.mockResolvedValueOnce(entry(todayDate))
      restaurantCalls.postSeatVisitMark.mockResolvedValue({ success: true })
      render(<StyleDashboard style="restaurant" />)
      fireEvent.click(await screen.findByRole('button', { name: /を来店にする/ }))
      await waitFor(() => expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledOnce())
      expect(screen.queryByRole('dialog', { name: confirmName })).toBeNull()
      restaurantCalls.reservationEntry.mockRejectedValueOnce(new Error('offline'))
      fireEvent.click(await screen.findByRole('button', { name: /を来店にする/ }))
      await waitFor(() => expect(restaurantCalls.reservationEntry).toHaveBeenCalledTimes(2))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledOnce()
    })
  })

  describe('一覧の［来店］で予約1件を読んだときの守り', () => {
    const day = () => new Date(Date.parse(`${todayDate}T00:00:00+09:00`) + 7 * 86400000).toISOString().slice(0, 10)
    const confirmName = '先の日付の予約を来店にしますか？'
    const entryFor = (id: string, name: string, d: string) => {
      const startsAt = `${d}T18:00:00+09:00`
      return { id, kind: 'restaurant' as const, columnIds: [], tableNames: ['T1'], startsAt, endsAt: `${d}T20:00:00+09:00`, title: name, booking: { id, version: 4, updatedAt: null, kind: 'restaurant' as const, friendId: null, personKey: id, name, startsAt, endsAt: `${d}T20:00:00+09:00`, requestedAt: startsAt, status: 'confirmed', staffId: null, menuId: null, storeId: store.id, slotId: null, partySize: 2, price: 0, visited: false, attendance: null, held: false, meetingMode: null, meetingUrl: null, location: null, outcome: null, source: 'phone', entryPoint: null, refCode: null, designation: null, cancelledAt: null, confirmedResponse: null, participationMode: null } }
    }
    const listOf = (...rows: Array<[string, string]>) => {
      state.search = 'view=list'
      styleCalls.schedule.mockResolvedValue({ success: true, data: { ...buildStyleSchedule(todayDate), entries: rows.map(([id, name]) => entryFor(id, name, day())) } })
    }
    const entry = (over: Record<string, unknown> = {}) => ({ success: true, data: { reservation: { customerName: '山田 太郎', startsAt: `${day()}T09:00:00.000Z`, version: 4, scopeId: store.id, attendanceWarning: null, ...over } } })

    it.each([
      ['別の店の予約', { scopeId: 'other-store' }, 'この店の予約か確かめられませんでした。一覧を読み直しました。'],
      ['行を出した後に版が変わった予約', { version: 5 }, '予約の内容が変わりました。一覧を読み直しました。もう一度選んでください。'],
    ])('%sは窓を出さずに送らず、一覧を読み直して知らせる', async (_name, over, message) => {
      listOf(['res-1', '山田 太郎'])
      restaurantCalls.reservationEntry.mockResolvedValue(entry({ ...over, attendanceWarning: { code: 'future_reservation', requiresConfirmation: true, reservationDate: day(), today: todayDate, timezone: 'Asia/Tokyo', startsAt: `${day()}T09:00:00.000Z` } }))
      render(<><StyleDashboard style="restaurant" /><ToastHost /></>)
      fireEvent.click(await screen.findByRole('button', { name: /を来店にする/ }))
      expect(await screen.findByText(message)).toBeTruthy()
      const reads = styleCalls.schedule.mock.calls.length
      await waitFor(() => expect(styleCalls.schedule.mock.calls.length).toBeGreaterThanOrEqual(reads))
      expect(screen.queryByRole('dialog', { name: confirmName })).toBeNull()
      expect(restaurantCalls.postSeatVisitMark).not.toHaveBeenCalled()
      expect(styleCalls.schedule.mock.calls.length).toBeGreaterThan(1)
    })

    it('送信と読み直しが終わるまでは、同じ行の連打も別の行も送らず、終われば次を受ける', async () => {
      listOf(['res-1', '山田 太郎'], ['res-2', '佐藤 花子'])
      restaurantCalls.reservationEntry.mockImplementation(async (_account: string, id: string) => entry({ customerName: id === 'res-1' ? '山田 太郎' : '佐藤 花子' }))
      let release: () => void = () => {}
      restaurantCalls.postSeatVisitMark.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ success: true }) }))
      restaurantCalls.postSeatVisitMark.mockResolvedValue({ success: true })
      render(<StyleDashboard style="restaurant" />)
      const first = await screen.findByRole('button', { name: '山田 太郎さんを来店にする' })
      fireEvent.click(first)
      fireEvent.click(first)
      await waitFor(() => expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledOnce())
      fireEvent.click(screen.getByRole('button', { name: '佐藤 花子さんを来店にする' }))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(restaurantCalls.reservationEntry).toHaveBeenCalledOnce()
      expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledOnce()
      release()
      await waitFor(() => expect(screen.getByRole('button', { name: '佐藤 花子さんを来店にする' }).hasAttribute('disabled')).toBe(false))
      await new Promise((resolve) => setTimeout(resolve, 0))
      fireEvent.click(screen.getByRole('button', { name: '佐藤 花子さんを来店にする' }))
      await waitFor(() => expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledTimes(2))
      expect(restaurantCalls.postSeatVisitMark.mock.calls[1][1]).toBe('res-2')
    })

    it('窓でやめた時・送信に失敗した時は守りを解き、もう一度押せる', async () => {
      listOf(['res-1', '山田 太郎'])
      restaurantCalls.reservationEntry.mockResolvedValue(entry({ attendanceWarning: { code: 'future_reservation', requiresConfirmation: true, reservationDate: day(), today: todayDate, timezone: 'Asia/Tokyo', startsAt: `${day()}T09:00:00.000Z` } }))
      restaurantCalls.postSeatVisitMark.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ success: true })
      render(<StyleDashboard style="restaurant" />)
      fireEvent.click(await screen.findByRole('button', { name: /を来店にする/ }))
      fireEvent.click(within(await screen.findByRole('dialog', { name: confirmName })).getByRole('button', { name: 'キャンセル' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: confirmName })).toBeNull())
      fireEvent.click(screen.getByRole('button', { name: /を来店にする/ }))
      fireEvent.click(within(await screen.findByRole('dialog', { name: confirmName })).getByRole('button', { name: '来店にする' }))
      await waitFor(() => expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledOnce())
      await waitFor(() => expect(screen.getByRole('button', { name: /を来店にする/ }).hasAttribute('disabled')).toBe(false))
      fireEvent.click(screen.getByRole('button', { name: /を来店にする/ }))
      fireEvent.click(within(await screen.findByRole('dialog', { name: confirmName })).getByRole('button', { name: '来店にする' }))
      await waitFor(() => expect(restaurantCalls.postSeatVisitMark).toHaveBeenCalledTimes(2))
    })
  })

  it('盤の空いたマスを押すと日時と卓が入った「予約を入れる」窓が開き、保存すると盤を再取得する', async () => {
    state.search = 'view=board'
    const rows: RestaurantReservation[] = [sampleReservation(todayDate)]
    restaurantCalls.reservationsDay.mockImplementation(async () => ({
      data: { reservations: [...rows] },
    }))
    restaurantCalls.createReservation.mockImplementation(async (_accountId: string, payload: Record<string, unknown>) => {
      const created = sampleReservation(todayDate, {
        id: 'res-2',
        customer_name: String(payload.customerName),
        customer_phone: String(payload.customerPhone ?? ''),
        guest_count: Number(payload.guestCount ?? 2),
        starts_at: String(payload.startsAt),
        ends_at: String(payload.endsAt),
        table_id: String(payload.tableId),
        table_label: 'T2',
      })
      rows.push(created)
      return { data: created }
    })

    render(<StyleDashboard style="restaurant" />)

    const emptySlot = await screen.findByRole('button', { name: 'T2 2名 19:00に予約を入れる' })
    fireEvent.click(emptySlot)

    const dialog = await screen.findByRole('dialog', { name: '予約を入れる' })
    expect((within(dialog).getByLabelText(/時間/) as HTMLInputElement).value).toBe('19 : 00')
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: '卓' }).parentElement?.querySelector('[data-choice-value]')?.textContent).toContain('T2')
    })

    fireEvent.change(within(dialog).getByLabelText(/お名前/), { target: { value: '鈴木 花子' } })
    fireEvent.change(within(dialog).getByLabelText(/電話番号/), { target: { value: '08099998888' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '予約を入れる' }))

    await waitFor(() => {
      expect(restaurantCalls.createReservation).toHaveBeenCalledTimes(1)
    })
    expect(restaurantCalls.createReservation).toHaveBeenCalledWith(
      state.account,
      expect.objectContaining({
        storeId: store.id,
        tableId: 't2',
        customerName: '鈴木 花子',
        startsAt: new Date(`${todayDate}T19:00:00+09:00`).toISOString(),
      }),
    )

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '予約を入れる' })).toBeNull()
    })
    expect(await screen.findByRole('button', { name: /鈴木 花子 2名 19:00/ })).toBeTruthy()
  })

  it('閲覧のみでは空いたマスの追加ボタンを出さず、予約帯からは閲覧用の詳細だけを開ける', async () => {
    state.role = 'viewer'
    state.search = 'view=board'
    render(<StyleDashboard style="restaurant" />)

    const band = await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })
    expect(screen.queryByRole('button', { name: /に予約を入れる$/ })).toBeNull()

    fireEvent.click(band)
    const detail = await screen.findByRole('dialog', { name: /山田 太郎.*2名/ })
    const editBtn = within(detail).getByRole('button', { name: '内容を変更する' })
    expect(editBtn.getAttribute('aria-disabled') === 'true' || (editBtn as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(editBtn)
    expect(state.push).not.toHaveBeenCalled()
    expect(restaurantCalls.createReservation).not.toHaveBeenCalled()
  })

  it('予約取得に失敗したときは空の盤に見せかけずエラーを出し、再試行で復帰する', async () => {
    state.search = 'view=board'
    restaurantCalls.reservationsDay
      .mockRejectedValueOnce(new Error('通信エラー'))
      .mockResolvedValueOnce({ data: { reservations: [sampleReservation(todayDate)] } })

    render(<StyleDashboard style="restaurant" />)

    const errorHeading = await screen.findByText('予約を読み込めませんでした')
    // 日にちの道具は残すが、卓の行も「0組」も出さず、空の盤に見せかけない
    expect(document.querySelector('[data-resource-id]')).toBeNull()
    expect(screen.queryByRole('group', { name: '時間の目盛り' })).toBeNull()
    expect(screen.getByText('—', { selector: 'strong' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '次の日' })).toBeTruthy()

    const errorRegion = errorHeading.closest('[role="alert"], [data-list-state], section, div')?.parentElement ?? document.body
    const retryButton = within(errorRegion as HTMLElement).getByRole('button', { name: /再読み込み|もう一度|再試行/ })
    fireEvent.click(retryButton)

    expect(await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })).toBeTruthy()
    expect(document.querySelector('[data-reservation-board][data-axis="resource"]')).not.toBeNull()
  })

  it('表示日が今日で現在時刻が盤の時間範囲内のときだけ現在時刻の縦線を出し、別の日や範囲外では出さない', async () => {
    state.search = 'view=board'
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-10T19:15:00+09:00'))

    const fixedToday = '2026-10-10'
    styleCalls.summary.mockResolvedValue({ data: buildStyleSnapshot(fixedToday) })
    styleCalls.schedule.mockResolvedValue({ success: true, data: buildStyleSchedule(fixedToday) })
    restaurantCalls.reservationsDay.mockImplementation(async (_acc: string, _storeId: string, reqDate: string) => ({
      data: { reservations: [sampleReservation(reqDate)] },
    }))

    const first = render(<StyleDashboard style="restaurant" />)
    await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })

    const nowLine = document.querySelector('[data-booking-now]') as HTMLElement | null
    expect(nowLine).not.toBeNull()
    expect(nowLine?.getAttribute('aria-label')).toBe('今 19:15')
    expect(nowLine?.getAttribute('data-direction')).toBe('vertical')
    expect(nowLine?.getAttribute('data-label-position')).toBe('above')
    expect(nowLine?.style.left).toBe('37.5%')

    // 実際のCSSで赤の変数（--color-danger）を使い、予約帯より奥（小さい z-index）にあることを確かめる
    const unwrapped: HTMLStyleElement[] = []
    for (const suffix of ['/booking-state.module.css', '/reservation-board.module.css']) {
      const injected = document.querySelector(`style[data-vite-dev-id$="${suffix}"]`)
      expect(injected?.textContent).toBeTruthy()
      const parsed = postcss.parse(injected!.textContent!)
      parsed.walkAtRules('layer', (rule) => {
        if (rule.nodes) rule.replaceWith(...rule.nodes)
        else rule.remove()
      })
      const sheet = document.createElement('style')
      sheet.textContent = parsed.toString()
      document.head.append(sheet)
      unwrapped.push(sheet)
    }
    try {
      document.documentElement.style.setProperty('--color-danger', '#b91c1c')
      document.documentElement.style.setProperty('--color-canvas', '#ffffff')
      const bandButton = screen.getByRole('button', { name: /山田 太郎 2名 18:00/ })
      const bandWrap = bandButton.parentElement as HTMLElement
      const pill = nowLine!.querySelector('span') as HTMLElement
      expect(window.getComputedStyle(nowLine!).color).toBe('#b91c1c')
      expect(window.getComputedStyle(pill).backgroundColor).toBe('#b91c1c')
      expect(Number(window.getComputedStyle(nowLine!).zIndex)).toBeLessThan(
        Number(window.getComputedStyle(bandWrap).zIndex),
      )
      expect(window.getComputedStyle(bandButton).backgroundColor).toBe('#ffffff')
    } finally {
      for (const sheet of unwrapped) sheet.remove()
      document.documentElement.style.removeProperty('--color-danger')
      document.documentElement.style.removeProperty('--color-canvas')
    }

    // 別の日（翌日 10月11日）に切り替えると縦線は出ない
    fireEvent.click(screen.getByRole('button', { name: /10月10日/ }))
    const dateDialog = await screen.findByRole('dialog', { name: '日付を選ぶ' })
    fireEvent.click(within(dateDialog).getByRole('button', { name: /10月11日/ }))
    fireEvent.click(within(dateDialog).getByRole('button', { name: '確定' }))

    await waitFor(() => {
      expect(restaurantCalls.reservationsDay).toHaveBeenCalledWith(state.account, store.id, '2026-10-11')
    })
    await waitFor(() => {
      expect(document.querySelector('[data-booking-now]')).toBeNull()
    })
    first.unmount()

    // 今日でも盤の時間範囲外（14:00）では縦線は出ない
    vi.setSystemTime(new Date('2026-10-10T14:00:00+09:00'))
    render(<StyleDashboard style="restaurant" />)
    await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })
    expect(document.querySelector('[data-booking-now]')).toBeNull()
  })

  describe('盤だけの日にちと、夜通しの続き', () => {
    const fixedToday = '2026-10-10'
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-10-10T19:15:00+09:00'))
      styleCalls.summary.mockResolvedValue({ data: buildStyleSnapshot(fixedToday) })
      styleCalls.schedule.mockResolvedValue({ success: true, data: buildStyleSchedule(fixedToday) })
      restaurantCalls.reservationsDay.mockImplementation(async (_account: string, _store: string, date: string) => ({
        data: { reservations: date === fixedToday ? [sampleReservation(fixedToday)] : [sampleReservation(date, { id: 'dawn', customer_name: '佐藤 花子', guest_count: 3, table_id: 't2',
          starts_at: `${date}T00:30:00+09:00`, ends_at: `${date}T02:00:00+09:00` })] },
      }))
    })

    it('［次の日］は盤だけを動かし、組数もその日に替わる。上の数は今日のまま読み直さない', async () => {
      render(<StyleDashboard style="restaurant" />)
      await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })
      expect(screen.getByText('1組・2名').parentElement?.textContent).toContain('今日')
      const todayButton = screen.getByRole('button', { name: '今日へ' })
      expect(todayButton.getAttribute('aria-disabled')).toBe('true')
      fireEvent.focus(todayButton)
      expect((await screen.findAllByText('今日を表示しています')).length).toBeGreaterThan(0)
      const before = styleCalls.summary.mock.calls.length
      fireEvent.click(screen.getByRole('button', { name: '次の日' }))
      expect(await screen.findByText('1組・3名')).toBeTruthy()
      expect(screen.getByText('1組・3名').parentElement?.textContent).toContain('この日')
      expect(restaurantCalls.reservationsDay).toHaveBeenCalledWith(state.account, store.id, '2026-10-11')
      expect(styleCalls.summary.mock.calls.length).toBe(before)
      fireEvent.click(screen.getByRole('button', { name: '今日へ' }))
      expect(await screen.findByText('1組・2名')).toBeTruthy()
    })

    it('閉店が0時までの店では、翌日の予約を読まない', async () => {
      render(<StyleDashboard style="restaurant" />)
      await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })
      await waitFor(() => expect(restaurantCalls.openingHours).toHaveBeenCalled())
      expect(restaurantCalls.reservationsDay).not.toHaveBeenCalledWith(state.account, store.id, '2026-10-11')
    })

    it('夜通し営業の日は翌日の明け方を続け、組数には足さず、押すと詳細が開く', async () => {
      restaurantCalls.openingHours.mockResolvedValue({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '05:00' }] })) } })
      render(<StyleDashboard style="restaurant" />)
      const dawn = await screen.findByRole('button', { name: /佐藤 花子 3名 翌0:30/ })
      expect(screen.getByText('1組・2名')).toBeTruthy()
      fireEvent.click(dawn)
      expect((await screen.findByRole('dialog')).textContent).toContain('佐藤 花子')
    })

    const overnight = () => restaurantCalls.openingHours.mockResolvedValue({ data: { hours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, periods: [{ opensAt: '17:00', closesAt: '05:00' }] })) } })

    it('翌日の予約だけが検索に当たる時も、その予約を盤に残す', async () => {
      overnight()
      render(<StyleDashboard style="restaurant" />)
      await screen.findByRole('button', { name: /佐藤 花子 3名 翌0:30/ })
      const box = within(screen.getByRole('region', { name: /の時間×卓$/ })).getByRole('searchbox')
      fireEvent.change(box, { target: { value: '佐藤' } })
      await waitFor(() => expect(screen.queryByRole('button', { name: /山田 太郎/ })).toBeNull())
      expect(screen.getByRole('button', { name: /佐藤 花子 3名 翌0:30/ })).toBeTruthy()
      fireEvent.change(box, { target: { value: 'いない人' } })
      expect(await screen.findByText('条件に合うものがありません')).toBeTruthy()
    })

    it('翌日の予約が停止中の卓にあっても、その卓の行を出す', async () => {
      overnight()
      const target = storeState.snapshot!
      storeState.snapshot = { ...target, tables: target.tables.map((table) => (table.id === 't2' ? { ...table, is_active: 0 } : table)) }
      render(<StyleDashboard style="restaurant" />)
      expect(await screen.findByRole('button', { name: /佐藤 花子 3名 翌0:30/ })).toBeTruthy()
    })

    it('翌日の予約が読めない時は、当日の盤を残したまま知らせて読み直せる', async () => {
      overnight()
      let down = true
      restaurantCalls.reservationsDay.mockImplementation(async (_account: string, _store: string, date: string) => {
        if (date !== fixedToday && down) throw new Error('通信エラー')
        return { data: { reservations: [sampleReservation(date, date === fixedToday ? {} : { id: 'dawn', customer_name: '佐藤 花子', starts_at: `${date}T00:30:00+09:00`, ends_at: `${date}T02:00:00+09:00` })] } }
      })
      render(<StyleDashboard style="restaurant" />)
      expect(await screen.findByText('最新の予約を読み込めませんでした。')).toBeTruthy()
      expect(screen.getByRole('button', { name: /山田 太郎 2名 18:00/ })).toBeTruthy()
      down = false
      fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
      expect(await screen.findByRole('button', { name: /佐藤 花子/ })).toBeTruthy()
      await waitFor(() => expect(screen.queryByText('最新の予約を読み込めませんでした。')).toBeNull())
    })

    it('盤の日付の窓で日を押しても、読み込みの間に窓が閉じず［確定］まで進める', async () => {
      render(<StyleDashboard style="restaurant" />)
      await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })
      let answer = () => {}
      const held = new Promise<void>((resolve) => { answer = resolve })
      restaurantCalls.reservationsDay.mockImplementation(async (_account: string, _store: string, date: string) => {
        await held
        return { data: { reservations: [sampleReservation(date)] } }
      })
      const board = within(screen.getByRole('region', { name: /の時間×卓$/ }))
      const box = board.getByRole('searchbox')
      fireEvent.click(board.getByTitle(/10月10日/))
      const picker = await screen.findByRole('dialog', { name: '日付を選ぶ' })
      fireEvent.click(within(picker).getByRole('button', { name: /10月15日/ }))
      const confirm = within(await screen.findByRole('dialog', { name: '日付を選ぶ' })).getByRole('button', { name: '確定' })
      expect(board.getByRole('searchbox')).toBe(box)
      fireEvent.click(confirm)
      expect(screen.queryByRole('dialog', { name: '日付を選ぶ' })).toBeNull()
      answer()
      expect(await board.findByRole('button', { name: /山田 太郎/ })).toBeTruthy()
    })

    it('別の日の盤を見て頭の［予約を入れる］を押すと、その日の日付で窓が開く', async () => {
      render(<StyleDashboard style="restaurant" />)
      await screen.findByRole('button', { name: /山田 太郎 2名 18:00/ })
      fireEvent.click(screen.getByRole('button', { name: '次の日' }))
      await screen.findByText('1組・3名')
      fireEvent.click(screen.getAllByRole('button', { name: '予約を入れる' })[0])
      expect((await screen.findByRole('dialog')).textContent).toContain('10月11日')
    })
  })
})
