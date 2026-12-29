// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
// 受付の停止・再開が配達サービスにも届いたかの表示・読み直し・［確かめました］。
import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RestaurantStore } from '@/lib/restaurant-test-api'
import type {
  DeliveryMenuItem,
  DeliveryOrderDetailData,
  DeliveryOrderSummary,
  DeliveryOrdersData,
  DeliveryService,
  DeliveryServiceState,
} from '@/lib/restaurant-delivery-api'

const fixture = vi.hoisted(() => ({
  orders: vi.fn(),
  order: vi.fn(),
  accept: vi.fn(),
  ready: vi.fn(),
  handOver: vi.fn(),
  reject: vi.fn(),
  cancel: vi.fn(),
  history: vi.fn(),
  historyCsv: vi.fn(),
  menuItems: vi.fn(),
  bulkSoldOut: vi.fn(),
  stopIntake: vi.fn(),
  stopSubmit: null as (() => void) | null,
  resumeIntake: vi.fn(),
  confirmIntakeChecked: vi.fn(),
  snapshot: vi.fn(),
  ubereatsConnection: vi.fn(),
  role: { value: 'owner' as string | null },
  roleFailed: { value: false },
  accountId: { value: 'account-1' as string | null },
  accountLoading: { value: false },
  board: null as React.ComponentProps<typeof import('./orders').default> | null,
  stopDialog: null as import('./bulk').IntakeStopDialogProps | null,
}))

vi.mock('@/lib/restaurant-delivery-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-delivery-api')>()
  return {
    ...actual,
    restaurantDeliveryApi: {
      ubereatsConnection: fixture.ubereatsConnection,
      orders: fixture.orders,
      order: fixture.order,
      accept: fixture.accept,
      ready: fixture.ready,
      handOver: fixture.handOver,
      reject: fixture.reject,
      cancel: fixture.cancel,
      history: fixture.history,
      historyCsv: fixture.historyCsv,
      menuItems: fixture.menuItems,
      bulkSoldOut: fixture.bulkSoldOut,
      stopIntake: fixture.stopIntake,
      resumeIntake: fixture.resumeIntake,
      confirmIntakeChecked: fixture.confirmIntakeChecked,
    },
  }
})

vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return { ...actual, restaurantTestApi: { snapshot: fixture.snapshot } }
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fixture.accountId.value,
    setSelectedAccountId: vi.fn(),
    accounts: [],
    loading: fixture.accountLoading.value,
  }),
}))

vi.mock('./orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./orders')>()
  return { ...actual, default: (props: React.ComponentProps<typeof actual.default>) => {
    fixture.board = props
    return <actual.default {...props} />
  } }
})

vi.mock('./bulk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./bulk')>()
  return { ...actual, IntakeStopDialog: (props: import('./bulk').IntakeStopDialogProps) => {
    fixture.stopSubmit = props.onSubmit
    fixture.stopDialog = props
    return <actual.IntakeStopDialog {...props} />
  } }
})

vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fixture.role.value,
  useStaffIdentityLoad: () => ({ failed: fixture.roleFailed.value }),
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
}))

/*
 * 絞り込みは URL から読む。移動は `useSamePageUrl` がルーターを通さず
 * `window.history` を直に書く（読み直しが起きないようにするため）。本物の Next は
 * その書き換えを拾って `useSearchParams` を新しくするので、試験でも同じように
 * 履歴の書き換えを見張って読み直す形にする。
 */
vi.mock('next/navigation', async () => {
  const react = await import('react')
  const listeners = new Set<() => void>()
  for (const key of ['pushState', 'replaceState'] as const) {
    const original = window.history[key].bind(window.history)
    window.history[key] = ((...args: Parameters<History['pushState']>) => {
      original(...args)
      for (const listener of [...listeners]) listener()
    }) as History['pushState']
  }
  return {
    useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
    usePathname: () => '/restaurant-test/delivery',
    useSearchParams: () => {
      const search = react.useSyncExternalStore(
        (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify) } },
        () => window.location.search,
        () => '',
      )
      return new URLSearchParams(search)
    },
  }
})

import { ApiError } from '@/lib/api'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import DeliveryPage from './delivery'
import { SYNC_POLL_LIMIT, SYNC_POLL_MS } from './use-intake-sync'

function serviceState(
  service: DeliveryService,
  label: string,
  patch: Partial<DeliveryServiceState> = {},
): DeliveryServiceState {
  return {
    service,
    label,
    connectionStatus: 'connected',
    version: 1,
    target: `target-${service}`,
    intakeStatus: 'open',
    stopUntil: null,
    todayCount: 4,
    todayAmount: 12000,
    ...patch,
  }
}

function order(
  id: string,
  orderNumber: string,
  patch: Partial<DeliveryOrderSummary> = {},
): DeliveryOrderSummary {
  return {
    id,
    service: 'ubereats',
    serviceLabel: 'Uber Eats',
    orderNumber,
    status: 'new',
    statusLabel: '新着',
    totalAmount: 3480,
    itemCount: 2,
    itemSummary: '唐揚げ弁当×1・味噌汁×1',
    urgency: 'urgent',
    urgencyReason: '受け取り希望まで10分を切っています',
    receivedAt: '2026-10-09T03:02:00.000Z',
    wantedAt: '2026-10-09T03:15:00.000Z',
    ...patch,
  }
}

function ordersData(
  orders: DeliveryOrderSummary[],
  uberOrderActionsEnabled?: boolean,
): DeliveryOrdersData {
  return {
    success: true,
    store: { id: 'store-1', name: '然-NEN- 本店' },
    services: [
      serviceState('ubereats', 'Uber Eats', uberOrderActionsEnabled === undefined
        ? {}
        : { orderActionsEnabled: uberOrderActionsEnabled }),
      serviceState('demaecan', '出前館'),
      serviceState('rocketnow', 'ロケットナウ', {
        intakeStatus: 'stopped',
        stopUntil: '2026-10-09T04:00:00.000Z',
      }),
    ],
    kpis: {
      todayCount: 12,
      todayCountDelta: 2,
      handedOverCount: 8,
      todaySales: 41_200,
      todaySalesDeltaPercent: 12,
      averageAmount: 3433,
      urgentCount: 1,
      averagePrepMinutes: 14,
      averagePrepMinutesDelta: -1,
    },
    tab: 'new',
    tabCounts: { all: 12, new: orders.length, cooking: 2, handed_over: 8 },
    orders,
  }
}

function store(): RestaurantStore {
  return {
    id: 'store-1',
    organization_id: 'org-1',
    name: '然-NEN- 本店',
    code: 'NEN01',
    area: null,
    capacity: 20,
    timezone: 'Asia/Tokyo',
    status: 'active',
    line_status: 'connected',
    google_status: 'connected',
    line_account_id: 'account-1',
    line_account_name: '然-NEN-',
  }
}

function menuItem(id: string, name: string, soldOut = false): DeliveryMenuItem {
  return {
    id,
    name,
    category: '弁当',
    price: 980,
    soldOut,
    soldOutAt: soldOut ? '2026-10-09T03:00:00.000Z' : null,
    services: [{ service: 'ubereats', label: 'Uber Eats' }],
  }
}

function at(url: string) {
  window.history.replaceState(null, '', url)
}

beforeEach(() => {
  fixture.stopSubmit = null
  fixture.stopDialog = null
  fixture.role.value = verifiedStaffRole('owner')
  fixture.roleFailed.value = false
  fixture.accountId.value = 'account-1'
  fixture.accountLoading.value = false
  fixture.ubereatsConnection.mockResolvedValue({ connection: { status: 'connected', lastError: null } })
  fixture.snapshot.mockResolvedValue({ success: true, data: { stores: [store()] } })
  fixture.orders.mockResolvedValue(ordersData([
    order('o1', 'UE-1001'),
    order('o2', 'DM-2002', {
      service: 'demaecan',
      serviceLabel: '出前館',
      status: 'cooking',
      statusLabel: '調理中',
      urgency: 'normal',
      urgencyReason: '余裕があります',
    }),
  ]))
  fixture.accept.mockResolvedValue({
    success: true,
    order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null },
  })
  fixture.handOver.mockResolvedValue({
    success: true,
    order: { id: 'o1', status: 'handed_over', statusLabel: '受け渡し済み', updatedAt: null },
  })
  fixture.order.mockResolvedValue({
    success: true,
    order: {
      id: 'o1',
      service: 'ubereats',
      serviceLabel: 'Uber Eats',
      orderNumber: 'UE-1001',
      status: 'new',
      statusLabel: '新着',
      totalAmount: 3480,
      currency: 'JPY',
      itemCount: 2,
      urgency: 'urgent',
      urgencyReason: '受け取り希望まで10分を切っています',
      pickupMethod: '配達員が受け取り',
      wantedAt: '2026-10-09T03:15:00.000Z',
      customerNote: null,
      cancelReasonCode: null,
      canceledBy: null,
      receivedAt: '2026-10-09T03:02:00.000Z',
      acceptedAt: null,
      readyAt: null,
      handedOverAt: null,
      canceledAt: null,
    },
    items: [{ name: '唐揚げ弁当', note: null, quantity: 1, amount: 980 }],
  })
  fixture.history.mockResolvedValue({
    success: true,
    range: { from: '2026-10-09', to: '2026-10-09' },
    filter: { service: null, status: null },
    totals: { count: 12, amount: 41_200, canceledCount: 1, byService: [] },
    orders: [],
  })
  fixture.menuItems.mockResolvedValue({
    success: true,
    store: { id: 'store-1', name: '然-NEN- 本店' },
    items: [menuItem('m1', '唐揚げ弁当'), menuItem('m2', '味噌汁', true)],
  })
  at('/restaurant-test/delivery?tab=new')
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  at('/')
})


/** 出前館とロケットナウだけの一覧。 */
function listed(patch: Partial<Record<'demaecan' | 'rocketnow', Partial<DeliveryServiceState>>> = {}, storeId = 'store-1'): DeliveryOrdersData {
  return {
    ...ordersData([]),
    store: { id: storeId, name: storeId },
    services: [serviceState('ubereats', 'Uber Eats'), serviceState('demaecan', '出前館', patch.demaecan), serviceState('rocketnow', 'ロケットナウ', patch.rocketnow)],
  }
}
const STOPPED = { intakeStatus: 'stopped' as const, stopUntil: '2099-01-01T00:00:00.000Z' }
const card = (name: string) => within(screen.getByRole('region', { name }))
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const checkButton = () => screen.getByRole('button', { name: '出前館の受付を確かめました' })

async function open(data: DeliveryOrdersData) {
  fixture.orders.mockResolvedValue(data)
  const view = render(<DeliveryPage />)
  await flush()
  return view
}
async function stopDemaecan() {
  fireEvent.click(screen.getByRole('button', { name: '出前館の受付を止める' }))
  const dialog = within(screen.getByRole('alertdialog'))
  fireEvent.click(dialog.getByRole('button', { name: '60分', exact: true }))
  fireEvent.click(dialog.getByRole('button', { name: '止める' }))
  await flush()
}
async function resumeDemaecan() {
  fireEvent.click(screen.getByRole('button', { name: '出前館の受付を再開' }))
  await flush()
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('サービスごとの表示', () => {
  it.each([
    ['停止', STOPPED, '停止を送りました。確認中です', '受付が止まっているか'],
    ['再開', {}, '再開を送りました。確認中です', '受付が始まっているか'],
    ['時間が過ぎた停止', { ...STOPPED, stopUntil: '2020-01-01T00:00:00.000Z' }, '再開を送りました。確認中です', '受付が始まっているか'],
  ])('%s：確認中・要確認・確認済みを出し分ける', async (name, state, sending, asking) => {
    const view = await open(listed({ demaecan: { ...state, sync: 'sending' } }))
    expect(card('出前館').getByText(sending)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /確かめました/ })).toBeNull()
    view.unmount()

    const second = await open(listed({ demaecan: { ...state, sync: 'needs_check' } }))
    expect(card('出前館').getByText('配達サービスの画面で要確認')).toBeTruthy()
    expect(screen.getByText(new RegExp(`出前館の画面でも、${asking}確かめてください。`))).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: /確かめました/ })).toHaveLength(name === '時間が過ぎた停止' ? 0 : 1)
    second.unmount()

    await open(listed({ demaecan: { ...state, sync: 'confirmed' } }))
    expect(card('出前館').getByText('確認済み')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /確かめました/ })).toBeNull()
  })

  it('そろい具合が届かないサーバーでは何も言わない', async () => {
    await open(listed({ demaecan: STOPPED }))
    expect(screen.queryByText(/確認済み|確認中です|要確認/)).toBeNull()
  })

  it('未接続のサービスを確認済みとは言わない', async () => {
    await open(listed({ demaecan: { connectionStatus: 'disconnected', sync: 'confirmed' } }))
    expect(card('出前館').queryByText('確認済み')).toBeNull()
  })
})

describe('停止・再開を送った後', () => {
  it.each(['stop', 'resume'] as const)('%s：結果が分からない間は失敗とも済みとも言わず、そろったら知らせを置き換える', async (kind) => {
    const word = kind === 'stop' ? '停止' : '再開'
    const before = kind === 'stop' ? {} : STOPPED
    const after = kind === 'stop' ? STOPPED : {}
    await open(listed({ demaecan: { ...before, sync: 'confirmed' } }))
    const reply = { success: true, failed: [], sync: { demaecan: 'sending' } }
    fixture.stopIntake.mockResolvedValue({ ...reply, stopped: ['demaecan'] })
    fixture.resumeIntake.mockResolvedValue({ ...reply, resumed: ['demaecan'] })
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...after, version: 2, sync: 'sending' } }))
    await (kind === 'stop' ? stopDemaecan() : resumeDemaecan())
    expect(screen.getByText(`出前館へ${word}を送りました。確認中です。`)).toBeTruthy()
    expect(screen.queryByText(/できませんでした|停止しました|再開しました/)).toBeNull()

    fixture.orders.mockResolvedValue(listed({ demaecan: { ...after, version: 2, sync: 'confirmed' } }))
    await pass(SYNC_POLL_MS)
    expect(screen.getByText(`出前館の受付の${word}を確認しました。`)).toBeTruthy()
    expect(screen.queryByText(/確認中です/)).toBeNull()
  })

  it('読み直せなくても、返事のそろい具合で確認中と伝える', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' } }))
    fixture.stopIntake.mockResolvedValue({ success: true, stopped: ['demaecan'], failed: [], sync: { demaecan: 'sending' } })
    fixture.orders.mockRejectedValue(new Error('network'))
    await stopDemaecan()
    expect(screen.getByText('出前館へ停止を送りました。確認中です。')).toBeTruthy()
  })

  it('確認中が要確認に変わったら、確認中の知らせを消して案内だけにする', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' } }))
    fixture.stopIntake.mockResolvedValue({ success: true, stopped: ['demaecan'], failed: [], sync: { demaecan: 'sending' } })
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...STOPPED, version: 2, sync: 'sending' } }))
    await stopDemaecan()
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...STOPPED, version: 2, sync: 'needs_check' } }))
    await pass(SYNC_POLL_MS)
    expect(screen.queryByText(/確認中です/)).toBeNull()
    expect(checkButton()).toBeTruthy()
  })

  it('届いた分と送れなかった分を分けて伝える', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' }, rocketnow: { sync: 'confirmed' } }))
    fixture.stopIntake.mockResolvedValue({ success: true, stopped: ['demaecan'], failed: [{ service: 'rocketnow', code: 'x', retryable: true }], sync: { demaecan: 'confirmed', rocketnow: 'confirmed' } })
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...STOPPED, sync: 'confirmed' }, rocketnow: { sync: 'confirmed' } }))
    await stopDemaecan()
    expect(screen.getByText('出前館の受付を停止しました。ロケットナウの受付は停止できませんでした。もう一度お試しください。')).toBeTruthy()
  })

  it.each(['stop', 'resume'] as const)('%s：先に状態が変わっていたら（409）、いまの状態を読んで伝える', async (kind) => {
    const before = kind === 'stop' ? {} : STOPPED
    const after = kind === 'stop' ? STOPPED : {}
    await open(listed({ demaecan: { ...before, sync: 'confirmed' } }))
    fixture.stopIntake.mockRejectedValue(new ApiError(409, 'x', 'STALE_INTAKE'))
    fixture.resumeIntake.mockRejectedValue(new ApiError(409, 'x', 'STALE_INTAKE'))
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...after, version: 3, sync: 'sending' } }))
    await (kind === 'stop' ? stopDemaecan() : resumeDemaecan())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByText(new RegExp(`いま、出前館は${kind === 'stop' ? '停止中' : '受付中'}（確認中）です。`))).toBeTruthy()
  })

  it('409の後に読み直せない時は、今の状態を作らない', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' } }))
    fixture.stopIntake.mockRejectedValue(new ApiError(409, 'x', 'STALE_INTAKE'))
    fixture.orders.mockRejectedValue(new Error('network'))
    await stopDemaecan()
    expect(screen.getByText(/今の状態を読み込めなかったので、画面を読み直して/)).toBeTruthy()
    expect(screen.queryByText(/いま、出前館は/)).toBeNull()
  })
})

describe('自動の読み直し', () => {
  it('確認中の間だけ短い間隔で読み直し、そろったら止める', async () => {
    await open(listed({ demaecan: { ...STOPPED, sync: 'sending' } }))
    expect(fixture.orders).toHaveBeenCalledTimes(1)
    await pass(SYNC_POLL_MS)
    expect(fixture.orders).toHaveBeenCalledTimes(2)
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...STOPPED, sync: 'confirmed' } }))
    await pass(SYNC_POLL_MS)
    expect(fixture.orders).toHaveBeenCalledTimes(3)
    await pass(SYNC_POLL_MS * 3)
    expect(fixture.orders).toHaveBeenCalledTimes(3)
  })

  it('短い間隔で読むのは決めた回数までで、あとは30秒ごとに任せる', async () => {
    await open(listed({ demaecan: { ...STOPPED, sync: 'sending' } }))
    await pass(SYNC_POLL_MS * (SYNC_POLL_LIMIT + 1))
    const count = fixture.orders.mock.calls.length
    await pass(20_000)
    expect(fixture.orders).toHaveBeenCalledTimes(count)
    await pass(10_000)
    expect(fixture.orders.mock.calls.length).toBeGreaterThan(count)
  })

  it('返事が遅い間は読み直しを重ねない', async () => {
    await open(listed({ demaecan: { ...STOPPED, sync: 'sending' } }))
    fixture.orders.mockImplementation(() => new Promise(() => undefined))
    await pass(SYNC_POLL_MS * 5)
    expect(fixture.orders).toHaveBeenCalledTimes(2)
  })
})

describe('店の切り替え', () => {
  it('切り替え中と切り替え後に、前の店のそろい具合・案内・結果を出さない', async () => {
    const view = await open(listed({ demaecan: { ...STOPPED, checkMark: 1, sync: 'needs_check' } }))
    let finish!: (value: unknown) => void
    fixture.confirmIntakeChecked.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    fireEvent.click(checkButton())
    let arrive!: (value: DeliveryOrdersData) => void
    fixture.orders.mockImplementation(() => new Promise((resolve) => { arrive = resolve }))
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    await flush()
    expect(screen.queryByText(/要確認|出前館の画面でも/)).toBeNull()
    expect(screen.queryByRole('button', { name: /確かめました/ })).toBeNull()

    await act(async () => { finish({ success: true, service: 'demaecan', version: 2, sync: 'confirmed' }) })
    await act(async () => { arrive(listed({ demaecan: { sync: 'confirmed' } }, 'store-2')) })
    expect(screen.queryByText(/確認済みにしました/)).toBeNull()
    expect(card('出前館').getByText('確認済み')).toBeTruthy()
  })

  it('前の店で送った停止の返事が後から届いても、いまの店に知らせを出さない', async () => {
    const view = await open(listed({ demaecan: { sync: 'confirmed' } }))
    let finish!: (value: unknown) => void
    fixture.stopIntake.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    await stopDemaecan()
    fixture.orders.mockResolvedValue(listed({ demaecan: { sync: 'confirmed' } }, 'store-2'))
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    await flush()
    await act(async () => { finish({ success: true, stopped: ['demaecan'], failed: [], sync: { demaecan: 'sending' } }) })
    expect(screen.queryByText(/停止を送りました|停止しました/)).toBeNull()
  })
})

describe('［確かめました］', () => {
  const NEEDS = listed({ demaecan: { ...STOPPED, version: 7, checkMark: 4, sync: 'needs_check' } })

  it('見ていた版を付けて1回だけ送り、読み直して確認済みと伝える', async () => {
    await open(NEEDS)
    fixture.confirmIntakeChecked.mockResolvedValue({ success: true, service: 'demaecan', version: 8, sync: 'confirmed' })
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...STOPPED, version: 8, sync: 'confirmed' } }))
    const button = checkButton()
    fireEvent.click(button)
    fireEvent.click(button)
    await flush()
    expect(fixture.confirmIntakeChecked.mock.calls).toEqual([['account-1', 'demaecan', { expectedVersion: 7, checkMark: 4 }]])
    expect(screen.getByText('出前館の受付を確認済みにしました。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /確かめました/ })).toBeNull()
  })

  it('断られた後は、新しく読んだ版と印でもう一度送る', async () => {
    await open(NEEDS)
    fixture.confirmIntakeChecked.mockRejectedValueOnce(new ApiError(409, 'x', 'STALE_INTAKE')).mockResolvedValueOnce({ success: true, service: 'demaecan', version: 8, sync: 'confirmed', checkMark: 5 })
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...STOPPED, version: 7, checkMark: 5, sync: 'needs_check' } }))
    fireEvent.click(checkButton())
    await flush()
    expect(screen.getByText(/いま、出前館は停止中（要確認）です。/)).toBeTruthy()
    fireEvent.click(checkButton())
    await flush()
    expect(fixture.confirmIntakeChecked.mock.calls[1]).toEqual(['account-1', 'demaecan', { expectedVersion: 7, checkMark: 5 }])
  })

  it('印が届いていない時は、送らずに読み直しを促す', async () => {
    await open(listed({ demaecan: { ...STOPPED, version: 7, sync: 'needs_check' } }))
    fireEvent.click(checkButton())
    await flush()
    expect(fixture.confirmIntakeChecked).not.toHaveBeenCalled()
    expect(screen.getByText('サービスの状態を読み直してから操作してください。')).toBeTruthy()
  })

  it('記録してもまだそろっていない時は、確認済みと言わない', async () => {
    await open(NEEDS)
    fixture.confirmIntakeChecked.mockResolvedValue({ success: true, service: 'demaecan', version: 8, sync: 'sending' })
    fireEvent.click(checkButton())
    await flush()
    expect(screen.queryByText(/確認済みにしました/)).toBeNull()
    expect(screen.getByText(/受付の状態はまだ確認中です。/)).toBeTruthy()
  })

  it.each([
    ['STALE_INTAKE', /いま、出前館は受付中です。/],
    ['INTAKE_SENDING', /出前館へまだ送っている途中です。/],
    ['NOTHING_TO_CHECK', /確かめる必要のある操作がもうありません。/],
  ])('409 %s は読み直してから伝える', async (code, text) => {
    await open(NEEDS)
    fixture.confirmIntakeChecked.mockRejectedValue(new ApiError(409, 'x', code))
    fixture.orders.mockClear()
    fixture.orders.mockResolvedValue(listed({ demaecan: { version: 9, sync: 'confirmed' } }))
    fireEvent.click(checkButton())
    await flush()
    expect(fixture.orders).toHaveBeenCalledTimes(1)
    expect(screen.getByText(text)).toBeTruthy()
  })

  it('通信が途切れた時は、記録できたとも失敗したとも言い切らない', async () => {
    await open(NEEDS)
    fixture.confirmIntakeChecked.mockRejectedValue(new TypeError('network'))
    fireEvent.click(checkButton())
    await flush()
    expect(screen.getByText(/記録できたか分かりません。/)).toBeTruthy()
  })

  it('閲覧のみの人には灰色で理由を付け、押しても送らない', async () => {
    fixture.role.value = verifiedStaffRole('viewer')
    await open(NEEDS)
    const button = checkButton()
    expect(button.getAttribute('aria-disabled') === 'true' || (button as HTMLButtonElement).disabled).toBe(true)
    expect(document.body.innerHTML).toContain(PERMISSION_LOCK_REASON.viewer)
    fireEvent.click(button)
    await flush()
    expect(fixture.confirmIntakeChecked).not.toHaveBeenCalled()
  })
})

describe('要確認の理由と、次に押す物', () => {
  const EXPIRED = { intakeStatus: 'stopped' as const, stopUntil: '2020-01-01T00:00:00.000Z' }
  const needs = (patch: Partial<DeliveryServiceState>) => listed({ demaecan: { version: 7, checkMark: 4, sync: 'needs_check', ...patch } })
  const STOP_MESSAGE = '受付の停止が配達サービスに届いたか分かりません。受付が止まっているか確かめてください'

  it.each([
    ['stop_unconfirmed', STOPPED, '止まっていない時は、出前館の画面で止めてから［確かめました］を押してください。'],
    ['overlap', STOPPED, '止まっていない時は、出前館の画面で止めてから［確かめました］を押してください。'],
    ['overlap', {}, '始まっていない時は、出前館の画面で始めてから［確かめました］を押してください。'],
    ['resume_unconfirmed', {}, '始まっていない時は、出前館の画面で始めてから［確かめました］を押してください。'],
    ['resume_unconfirmed', STOPPED, '確かめたら［確かめました］を押してください。'],
    ['stop_unconfirmed', {}, '確かめたら［確かめました］を押してください。'],
    ['new_reason', STOPPED, '止まっていない時は、出前館の画面で止めてから［確かめました］を押してください。'],
  ])('時間内の %s は、サーバーの文と［確かめました］を出す', async (checkReason, state, next) => {
    await open(needs({ ...state, checkReason: checkReason as DeliveryServiceState['checkReason'], checkMessage: STOP_MESSAGE }))
    expect(screen.getByText('出前館：受付の停止が配達サービスに届いたか分かりません。')).toBeTruthy()
    expect(screen.getByText('受付が止まっているか確かめてください。')).toBeTruthy()
    expect(screen.getByText(next)).toBeTruthy()
    expect(screen.queryByText(/を送りました|注文を受け始めます/)).toBeNull()
    expect(checkButton()).toBeTruthy()
  })

  it.each(['stop_unconfirmed', 'overlap', 'resume_unconfirmed', 'connection', 'auto_refused', 'auto_stopped', 'auto_blocked', 'legacy_stop', undefined])('時間が過ぎた停止の %s は、［確かめました］を出さずに［再開］へ案内する', async (checkReason) => {
    await open(needs({ ...EXPIRED, checkReason: checkReason as DeliveryServiceState['checkReason'], checkMessage: checkReason && STOP_MESSAGE }))
    expect(screen.queryByRole('button', { name: /確かめました/ })).toBeNull()
    expect(screen.queryByText(/［確かめました］/)).toBeNull()
    expect(screen.getByText('確かめたら、出前館の［再開］を押してください。')).toBeTruthy()
    expect(screen.getAllByText('［再開］を押すと、出前館で注文を受け始めます。')).toHaveLength(1)
    expect((screen.getByRole('button', { name: '出前館の受付を再開' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('サーバーの文に［再開］があれば、同じ案内を重ねない', async () => {
    await open(needs({ ...EXPIRED, checkReason: 'auto_blocked', checkMessage: '自動では再開しません。配達サービスの画面で確かめ、［再開］で送ってください' }))
    expect(screen.queryByText(/確かめたら、/)).toBeNull()
    expect(screen.getAllByText(/［再開］/).map((line) => line.textContent)).toEqual([
      '配達サービスの画面で確かめ、［再開］で送ってください。', '［再開］を押すと、出前館で注文を受け始めます。',
    ])
  })

  it('サーバーの文が「。」で終わっていても、句点を重ねない', async () => {
    await open(needs({ ...STOPPED, checkReason: 'stop_unconfirmed', checkMessage: `${STOP_MESSAGE}。` }))
    expect(screen.getByText('受付が止まっているか確かめてください。')).toBeTruthy()
    expect(screen.queryByText(/。。|^。$/)).toBeNull()
  })

  it('見ている間に時間が過ぎたら、［確かめました］を下げる', async () => {
    vi.setSystemTime(new Date('2026-12-24T03:00:00.000Z'))
    await open(needs({ ...STOPPED, stopUntil: '2026-12-24T03:01:00.000Z', checkReason: 'stop_unconfirmed', checkMessage: STOP_MESSAGE }))
    expect(checkButton()).toBeTruthy()
    await pass(90_000)
    expect(screen.queryByRole('button', { name: /確かめました/ })).toBeNull()
  })

  it('押した時に時間が過ぎていたら（409）、状態が変わったとは言わず、サーバーの文を出す', async () => {
    await open(needs({ ...STOPPED, checkReason: 'stop_unconfirmed', checkMessage: STOP_MESSAGE }))
    fixture.confirmIntakeChecked.mockRejectedValue(new ApiError(409, '停止の期限が過ぎています。［再開］を押してください', 'INTAKE_AUTO_BLOCKED'))
    fireEvent.click(checkButton())
    await flush()
    expect(screen.getByText('出前館：停止の期限が過ぎています。［再開］を押してください')).toBeTruthy()
    expect(screen.queryByText(/変わっていました/)).toBeNull()
  })

  it('押した時に未記録の操作が残っていたら（409 INTAKE_REDO）、状態が変わったとは言わずサーバーの文を出す', async () => {
    await open(needs({ ...STOPPED, checkReason: 'stop_unconfirmed', checkMessage: STOP_MESSAGE }))
    fixture.confirmIntakeChecked.mockRejectedValue(new ApiError(409, '送った操作がこの画面に記録できていません。配達サービスの画面で確かめ、もう一度［止める］か［再開］を押してください', 'INTAKE_REDO'))
    fireEvent.click(checkButton())
    await flush()
    const line = screen.getByText('出前館：送った操作がこの画面に記録できていません。配達サービスの画面で確かめ、もう一度［止める］か［再開］を押してください')
    expect(line.closest('[data-design-part="notice"]')?.getAttribute('data-tone')).toBe('warn')
    expect(screen.queryByText(/変わっていました/)).toBeNull()
  })

  it('記録した後も確かめることが残る時は、済んだとも確認中とも言わない', async () => {
    const left = needs({ ...STOPPED, version: 8, checkReason: 'overlap', checkMessage: STOP_MESSAGE })
    await open(needs({ ...STOPPED, checkReason: 'stop_unconfirmed', checkMessage: STOP_MESSAGE }))
    fixture.confirmIntakeChecked.mockResolvedValue({ success: true, service: 'demaecan', version: 8, sync: 'needs_check', checkMark: 4 })
    fixture.orders.mockResolvedValue(left)
    fireEvent.click(checkButton())
    await flush()
    expect(screen.getByText(/まだ確かめることが残っている/)).toBeTruthy()
    expect(screen.queryByText(/確認済みにしました|まだ確認中です/)).toBeNull()
    expect(checkButton()).toBeTruthy()
  })
})

describe('自動の再開を送っている間に押した時（409 INTAKE_AUTO_SENDING）', () => {
  const EXPIRED = { intakeStatus: 'stopped' as const, stopUntil: '2020-01-01T00:00:00.000Z' }
  const autoSending = (data: Record<string, unknown>) => new ApiError(409, '自動で［再開］を送っているところです。少し待って、もう一度押してください', 'INTAKE_AUTO_SENDING', data)

  it('停止：窓を閉じて読み直し、まだ止めていないことと次にすることを注意で伝える', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' } }))
    fixture.stopIntake.mockRejectedValue(autoSending({ autoSending: ['demaecan'], stopped: [], failed: [], sync: { demaecan: 'sending' } }))
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...EXPIRED, sync: 'sending' } }))
    const reads = fixture.orders.mock.calls.length
    await stopDemaecan()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(fixture.orders.mock.calls.length).toBeGreaterThan(reads)
    expect(screen.getByText('出前館は、停止の時間が過ぎたので自動で受付の再開を送っているところです。まだ止めていません。少し待ってから、もう一度［止める］を押してください。')).toBeTruthy()
    expect(screen.queryByText(/変わっていました|停止できませんでした/)).toBeNull()
  })

  it('停止：一緒に押したほかのサービスを止めていれば、止めた分を先に伝える', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' } }))
    fixture.stopIntake.mockRejectedValue(autoSending({ autoSending: ['demaecan'], stopped: ['rocketnow'], failed: [], sync: { rocketnow: 'confirmed', demaecan: 'sending' } }))
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...EXPIRED, sync: 'sending' }, rocketnow: { ...STOPPED, sync: 'confirmed' } }))
    await stopDemaecan()
    expect(screen.getByText(/^ロケットナウの受付を停止しました。出前館は、停止の時間が過ぎたので自動で受付の再開を送っているところです。まだ止めていません。/)).toBeTruthy()
  })

  it('再開：失敗とは言わず、押し直さなくてよいことを注意で伝える', async () => {
    await open(listed({ demaecan: { ...EXPIRED, sync: 'sending' } }))
    fixture.resumeIntake.mockRejectedValue(autoSending({ autoSending: ['demaecan'], resumed: [], failed: [], sync: { demaecan: 'sending' } }))
    await resumeDemaecan()
    expect(screen.getByText('出前館は、停止の時間が過ぎたので自動で受付の再開を送っているところです。もう一度押さなくても、少し待つと結果が出ます。')).toBeTruthy()
    expect(screen.queryByText(/再開できませんでした|変わっていました/)).toBeNull()
  })
})

describe('押せない人への案内', () => {
  const EXPIRED = { intakeStatus: 'stopped' as const, stopUntil: '2020-01-01T00:00:00.000Z' }
  const MESSAGE = '停止の期限から2時間たっても受付の再開が通らなかったため、自動の再開をやめました。配達サービスの画面で受付の状態を確かめてください'
  const LOCKED = 'この権限では操作できません。権限のある人に知らせてください。'

  it('時間が過ぎた停止：閲覧のみの人には押す物を1つも案内せず、権限のある人へ知らせてもらう', async () => {
    fixture.role.value = verifiedStaffRole('viewer')
    await open(listed({ demaecan: { ...EXPIRED, version: 7, checkMark: 4, sync: 'needs_check', checkReason: 'auto_stopped', checkMessage: MESSAGE } }))
    expect(screen.getByText(LOCKED)).toBeTruthy()
    expect(screen.queryByText(/［再開］|［確かめました］|注文を受け始めます/)).toBeNull()
  })

  it('時間内の要確認：閲覧のみの人には押す物を1つも案内せず、権限のある人へ知らせてもらう', async () => {
    fixture.role.value = verifiedStaffRole('viewer')
    await open(listed({ demaecan: { ...STOPPED, version: 7, checkMark: 4, sync: 'needs_check', checkReason: 'stop_unconfirmed' } }))
    expect(screen.getByText(LOCKED)).toBeTruthy()
    expect(screen.queryByText(/［確かめました］|［再開］/)).toBeNull()
  })
})

describe('断られて次に送るまで待っている間', () => {
  it('端末の時計で期限がまだ過ぎていなくても、サーバーが返した次の時刻を出す', async () => {
    await open(listed({ demaecan: { ...STOPPED, sync: 'sending', autoRetryAt: '2026-10-09T05:15:00.000Z' } }))
    expect(card('出前館').getByText('14:15に再開を送り直します')).toBeTruthy()
    expect(screen.queryByText(/停止を送りました/)).toBeNull()
  })

  it('次の送り直しが2時間の上限を過ぎる時は、その時刻を出さず、上限でやめることを出す', async () => {
    await open(listed({ demaecan: { intakeStatus: 'stopped', stopUntil: '2020-01-01T00:00:00.000Z', sync: 'sending', autoRetryAt: null, autoGiveUpAt: '2026-10-09T05:00:00.000Z' } }))
    expect(card('出前館').getByText('14:00で自動の再開をやめます')).toBeTruthy()
    expect(screen.queryByText(/送り直します/)).toBeNull()
  })

  it('送ったとは言わず、次に送る時刻を出す', async () => {
    await open(listed({ demaecan: { intakeStatus: 'stopped', stopUntil: '2020-01-01T00:00:00.000Z', sync: 'sending', autoRetryAt: '2026-10-09T05:15:00.000Z' } }))
    const line = card('出前館').getByText('14:15に再開を送り直します')
    expect(line.getAttribute('title')).toBe('配達サービスが混み合っているため、14:15に受付の再開を送り直します')
    expect(screen.queryByText('再開を送りました。確認中です')).toBeNull()
  })
})

describe('再開をこの画面から送れないサービスと、記録できなかった操作', () => {
  const EXPIRED = { intakeStatus: 'stopped' as const, stopUntil: '2020-01-01T00:00:00.000Z' }
  it('Uber Eats：［再開］へ案内せず、Uber Eatsの画面で開けてから［確かめました］を押してもらう', async () => {
    const data = listed()
    data.services = data.services.map((state) => state.service === 'ubereats'
      ? { ...state, ...EXPIRED, version: 3, checkMark: 1, sync: 'needs_check' as const, checkReason: 'open_on_service' as const,
        checkMessage: '停止の期限が過ぎました。このサービスの受付の再開はこの画面からは送れないため、Uber Eatsの画面で受付を開けてください' }
      : state)
    await open(data)
    expect(screen.getByText('Uber Eatsの画面で受付を開けたら、［確かめました］を押してください。')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Uber Eatsの受付を確かめました' })).toBeTruthy()
    expect(screen.queryByText(/Uber Eatsの［再開］|Uber Eatsで注文を受け始めます/)).toBeNull()
  })

  it('届いた操作を記録できていない時は［確かめました］を出さず、押し直してもらう', async () => {
    // 期限の過ぎていない停止でも出さない（期限が過ぎた時はもともと出さない）。
    await open(listed({ demaecan: { ...STOPPED, version: 3, checkMark: 2, sync: 'needs_check', checkReason: 'unrecorded',
      checkMessage: '受付の停止・再開は配達サービスへ送りましたが、この画面への記録に失敗しました。配達サービスの画面で受付の状態を確かめてください' } }))
    expect(screen.getByText('確かめたら、もう一度［止める］か［再開］を押してください。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '出前館の受付を確かめました' })).toBeNull()
  })

  it('記録に失敗したサービスは、止めたとは言わずに確かめてもらう', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' }, rocketnow: { sync: 'confirmed' } }))
    fixture.stopIntake.mockResolvedValue({ success: true, stopped: ['demaecan'], failed: [], unsure: ['rocketnow'], sync: { demaecan: 'confirmed', rocketnow: 'needs_check' } })
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...STOPPED, sync: 'confirmed' }, rocketnow: { sync: 'needs_check' } }))
    await stopDemaecan()
    expect(screen.getByText('出前館の受付を停止しました。ロケットナウは、停止を送った結果を記録できませんでした。配達サービスの画面で受付の状態を確かめてください。')).toBeTruthy()
  })

  it('自動の再開の409の後、もう一度読んだ一覧で受付中にそろっていれば、送っているところとは言わない', async () => {
    await open(listed({ demaecan: { ...EXPIRED, sync: 'sending' } }))
    fixture.resumeIntake.mockRejectedValue(new ApiError(409, 'x', 'INTAKE_AUTO_SENDING', { autoSending: ['demaecan'], resumed: [], failed: [], sync: { demaecan: 'sending' } }))
    fixture.orders.mockResolvedValue(listed({ demaecan: { sync: 'confirmed' } }))
    await resumeDemaecan()
    const line = screen.getByText('出前館は、停止の時間が過ぎたので自動で受付を再開しました。')
    expect(line.closest('[data-design-part="notice"]')?.getAttribute('data-tone')).toBe('success')
    expect(screen.queryByText(/送っているところです/)).toBeNull()
  })

  it('停止の409に記録できなかったサービス（unsure）が含まれる時は、そのサービスも名前つきで注意の知らせに出す', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' }, rocketnow: { sync: 'confirmed' } }))
    fixture.stopIntake.mockRejectedValue(new ApiError(409, 'x', 'INTAKE_AUTO_SENDING', {
      autoSending: ['demaecan'], stopped: [], failed: [], unsure: ['rocketnow'], sync: { demaecan: 'sending', rocketnow: 'needs_check' },
    }))
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...EXPIRED, sync: 'sending' }, rocketnow: { sync: 'needs_check' } }))
    await stopDemaecan()
    const line = screen.getByText(/ロケットナウは、停止を送った結果を記録できませんでした。配達サービスの画面で受付の状態を確かめてください。出前館は、停止の時間が過ぎたので自動で受付の再開を送っているところです。/)
    expect(line.closest('[data-design-part="notice"]')?.getAttribute('data-tone')).toBe('warn')
  })

  it('停止の409の後、もう一度読んだ一覧で自動の再開が終わっていれば、成功の緑にせず注意で「いま注文を受けています」を先に伝える', async () => {
    await open(listed({ demaecan: { sync: 'confirmed' } }))
    fixture.stopIntake.mockRejectedValue(new ApiError(409, 'x', 'INTAKE_AUTO_SENDING', {
      autoSending: ['demaecan'], stopped: [], failed: [], sync: { demaecan: 'sending' },
    }))
    fixture.orders.mockResolvedValue(listed({ demaecan: { intakeStatus: 'open', stopUntil: null, sync: 'confirmed' } }))
    await stopDemaecan()
    const line = screen.getByText(/出前館はいま注文を受けています.*止める時は、もう一度［止める］を押してください。/)
    expect(line.closest('[data-design-part="notice"]')?.getAttribute('data-tone')).toBe('warn')
    expect(screen.queryByText(/送っているところです/)).toBeNull()
  })

  it('自動の再開の409の後、もう一度読んだ一覧で要確認になっていれば、送っているところとは言わず下の案内へ促す', async () => {
    await open(listed({ demaecan: { ...EXPIRED, sync: 'sending' } }))
    fixture.resumeIntake.mockRejectedValue(new ApiError(409, 'x', 'INTAKE_AUTO_SENDING', {
      autoSending: ['demaecan'], resumed: [], failed: [], sync: { demaecan: 'sending' },
    }))
    fixture.orders.mockResolvedValue(listed({ demaecan: { ...EXPIRED, sync: 'needs_check', checkReason: 'resume_unconfirmed' } }))
    await resumeDemaecan()
    const line = screen.getByText('出前館は、自動の再開の結果を配達サービスの画面で確かめる必要があります。下の案内をご覧ください。')
    expect(line.closest('[data-design-part="notice"]')?.getAttribute('data-tone')).toBe('warn')
    expect(screen.queryByText(/送っているところです|少し待つと結果が出ます/)).toBeNull()
  })

  it.each(['resume_unconfirmed', 'stop_unconfirmed', 'unrecorded'] as const)('Uber Eats：期限が過ぎた停止に %s が残っていても、押せない［再開］を出さず［確かめました］へ案内する', async (checkReason) => {
    const data = listed()
    data.services = data.services.map((state) => state.service === 'ubereats'
      ? { ...state, ...EXPIRED, version: 3, checkMark: 1, sync: 'needs_check' as const, checkReason,
        checkMessage: '受付の操作が配達サービスに届いたか分かりません。配達サービスの画面で受付の状態を確かめてください' }
      : state)
    await open(data)
    expect(screen.getByText('Uber Eatsの画面で受付を開けたら、［確かめました］を押してください。')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Uber Eatsの受付を確かめました' })).toBeTruthy()
    expect(screen.queryByText(/Uber Eatsの［再開］|［止める］か［再開］|注文を受け始めます/)).toBeNull()
  })

  it('Uber Eats：期限内の停止に未記録（unrecorded）が残っていても、押せないボタンを案内せず［確かめました］を出す', async () => {
    const data = listed()
    data.services = data.services.map((state) => state.service === 'ubereats'
      ? { ...state, ...STOPPED, version: 3, checkMark: 1, sync: 'needs_check' as const, checkReason: 'unrecorded' as const,
        checkMessage: '受付の停止・再開は配達サービスへ送りましたが、この画面への記録に失敗しました。配達サービスの画面で受付の状態を確かめてください' }
      : state)
    await open(data)
    expect(screen.getByRole('button', { name: 'Uber Eatsの受付を確かめました' })).toBeTruthy()
    expect(screen.queryByText(/［止める］か［再開］/)).toBeNull()
  })

  it('受付中への停止が送信中・未記録の間（syncDirection=stop）は、逆向きの「再開を送りました」を出さない', async () => {
    await open(listed({ demaecan: { intakeStatus: 'open', stopUntil: null, sync: 'sending', syncDirection: 'stop' } }))
    expect(card('出前館').getByText('停止を送りました。確認中です')).toBeTruthy()
    expect(card('出前館').queryByText(/再開を送りました/)).toBeNull()
  })

  it('期限内の停止中への再開が送信中・未記録の間（syncDirection=resume）は、逆向きの「停止を送りました」を出さない', async () => {
    await open(listed({ demaecan: { ...STOPPED, sync: 'sending', syncDirection: 'resume' } }))
    expect(card('出前館').getByText('再開を送りました。確認中です')).toBeTruthy()
    expect(card('出前館').queryByText(/停止を送りました/)).toBeNull()
  })
})
