// @vitest-environment happy-dom
import { NETWORK_FAILURE_MESSAGE } from '@/lib/api/transport/errors'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type { RestaurantStore } from '@/lib/restaurant-test-api'
import type {
  DeliveryOrderDetailData,
  DeliveryOrderSummary,
  DeliveryOrdersData,
  DeliveryPendingResult,
  DeliveryService,
  DeliveryServiceState,
} from '@/lib/restaurant-delivery-api'

const toasts = vi.hoisted(() => [] as Array<{ message: string; tone?: string; duration?: number }>)

const fixture = vi.hoisted(() => ({
  orders: vi.fn(),
  order: vi.fn(),
  accept: vi.fn(),
  ready: vi.fn(),
  handOver: vi.fn(),
  reject: vi.fn(),
  cancel: vi.fn(),
  confirmResult: vi.fn(),
  history: vi.fn(),
  historyCsv: vi.fn(),
  menuItems: vi.fn(),
  bulkSoldOut: vi.fn(),
  stopIntake: vi.fn(),
  resumeIntake: vi.fn(),
  snapshot: vi.fn(),
  ubereatsConnection: vi.fn(),
  role: { value: 'owner' as string | null },
  accountId: { value: 'account-1' as string | null },
  accountLoading: { value: false },
}))

vi.mock('@/components/shared/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/shared/toast')>()
  return {
    ...actual,
    notifyToast: (message: string, options?: { tone?: string; duration?: number }) => {
      toasts.push({ message, tone: options?.tone, duration: options?.duration })
      return () => {}
    },
  }
})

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
      confirmResult: fixture.confirmResult,
      history: fixture.history,
      historyCsv: fixture.historyCsv,
      menuItems: fixture.menuItems,
      bulkSoldOut: fixture.bulkSoldOut,
      stopIntake: fixture.stopIntake,
      resumeIntake: fixture.resumeIntake,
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
    setSelectedAccountId: (next: string) => { fixture.accountId.value = next },
    accounts: [],
    loading: fixture.accountLoading.value,
  }),
}))

vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fixture.role.value,
  useStaffIdentityLoad: () => ({ failed: false }),
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
}))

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

import { OrderDetailDialog } from './order-detail'
import DeliveryPage from './delivery'
import { resetDeliveryBulkRuntimeForTest } from './bulk-accept'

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
    todayAmount: 12_000,
    ...patch,
  }
}

function makeOrder(
  id: string,
  orderNumber: string,
  patch: Partial<DeliveryOrderSummary> = {},
): DeliveryOrderSummary {
  return {
    id,
    version: 1,
    service: 'demaecan',
    serviceLabel: '出前館',
    orderNumber,
    status: 'new',
    statusLabel: '新着',
    totalAmount: 1980,
    itemCount: 2,
    itemSummary: '天丼セット×1・味噌汁×1',
    urgency: 'normal',
    urgencyReason: '',
    receivedAt: '2026-10-09T03:02:00.000Z',
    wantedAt: '2026-10-09T03:25:00.000Z',
    ...patch,
  }
}

function makeOrderDetail(
  order: DeliveryOrderSummary,
  patch: Partial<DeliveryOrderDetailData['order']> = {},
): DeliveryOrderDetailData {
  return {
    success: true,
    order: {
      id: order.id,
      version: order.version,
      service: order.service,
      serviceLabel: order.serviceLabel,
      orderNumber: order.orderNumber,
      status: order.status,
      statusLabel: order.statusLabel,
      totalAmount: order.totalAmount,
      currency: 'JPY',
      itemCount: order.itemCount,
      urgency: order.urgency,
      urgencyReason: order.urgencyReason,
      pickupMethod: null,
      wantedAt: order.wantedAt,
      customerNote: null,
      cancelReasonCode: null,
      canceledBy: null,
      receivedAt: order.receivedAt,
      acceptedAt: null,
      readyAt: null,
      handedOverAt: null,
      canceledAt: null,
      ...patch,
    },
    items: [{ name: '天丼セット', note: null, quantity: 1, amount: order.totalAmount }],
  }
}

function makeOrdersData(
  orders: DeliveryOrderSummary[],
  storePatch: Partial<{ id: string; name: string }> = {},
): DeliveryOrdersData {
  return {
    success: true,
    store: { id: 'store-1', name: '然-NEN- 本店', ...storePatch },
    services: [
      serviceState('ubereats', 'Uber Eats'),
      serviceState('demaecan', '出前館'),
      serviceState('rocketnow', 'ロケットナウ'),
    ],
    kpis: {
      todayCount: orders.length,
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
    tabCounts: {
      all: orders.length + 8,
      new: orders.filter((item) => item.status === 'new').length,
      cooking: orders.filter((item) => item.status === 'cooking').length,
      handed_over: 8,
    },
    orders,
  }
}

function makeStore(id = 'store-1', accountId = 'account-1', name = '然-NEN- 本店'): RestaurantStore {
  return {
    id,
    organization_id: 'org-1',
    name,
    code: id.toUpperCase(),
    area: null,
    capacity: 20,
    timezone: 'Asia/Tokyo',
    status: 'active',
    line_status: 'connected',
    google_status: 'connected',
    line_account_id: accountId,
    line_account_name: name,
  }
}

function make25SelectableOrders(): DeliveryOrderSummary[] {
  return Array.from({ length: 25 }, (_, index) => {
    const n = index + 1
    const padded = String(1000 + n)
    return makeOrder(`o${n}`, `DM-${padded}`, {
      service: n % 2 === 0 ? 'rocketnow' : 'demaecan',
      serviceLabel: n % 2 === 0 ? 'ロケットナウ' : '出前館',
      totalAmount: 1500 + n * 100,
    })
  })
}


const PENDING: DeliveryPendingResult = { id: 'p1', action: 'accept', state: 'unknown', since: '2026-12-23T03:02:00.000Z' }
const orderWith = (id: string, number: string, pendingResult: DeliveryPendingResult | null = null) => makeOrder(id, number, { pendingResult })
const detailWith = (pendingResult: DeliveryPendingResult | null) => {
  const base = makeOrderDetail(makeOrder('o1', 'DM-1001'))
  return { ...base, order: { ...base.order, pendingResult } }
}
const confirmResult = fixture.confirmResult
const done = (status: 'cooking' | 'new', orderChanged: boolean) => ({ success: true as const, orderChanged, pendingResult: null, order: { id: 'o1', status, statusLabel: status === 'new' ? '新着' : '調理中', updatedAt: null } })
const openDetail = async () => {
  window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new&id=o1')
  const view = render(<DeliveryPage />)
  return { view, detail: await screen.findByRole('dialog', { name: /注文の詳細/ }) }
}
const openRecord = async () => {
  const { view, detail } = await openDetail()
  fireEvent.click(await within(detail).findByRole('button', { name: '結果を記録する' }))
  return { view, record: await screen.findByRole('dialog', { name: '配達サービスで確かめた結果を記録' }) }
}
const save = (record: HTMLElement) => fireEvent.click(within(record).getByRole('button', { name: '結果を記録する' }))
const pick = (record: HTMLElement, name: RegExp) => fireEvent.click(within(record).getByRole('radio', { name }))
const runBulk = async (numbers: string[]) => {
  for (const number of numbers) fireEvent.click(screen.getByLabelText(`注文${number}を選ぶ`))
  fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: `${numbers.length}件を受け付ける` }))
}

beforeEach(() => {
  resetDeliveryBulkRuntimeForTest()
  fixture.role.value = verifiedStaffRole('owner')
  fixture.accountId.value = 'account-1'
  fixture.accountLoading.value = false
  fixture.ubereatsConnection.mockResolvedValue({ connection: { status: 'connected', lastError: null } })
  fixture.snapshot.mockResolvedValue({ success: true, data: { stores: [makeStore('store-1', 'account-1', '然-NEN- 本店')] } })
  fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001', PENDING), orderWith('o2', 'DM-1002')]))
  fixture.order.mockResolvedValue(detailWith(PENDING))
  fixture.accept.mockImplementation(async (_account: string, id: string) => ({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } }))
  confirmResult.mockReset().mockResolvedValue(done('cooking', true))
  window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new')
})
afterEach(() => {
  resetDeliveryBulkRuntimeForTest()
  vi.useRealTimers()
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('確認待ちの注文', () => {
  it('一覧に印と確かめる入口だけを出し、もう一度送る操作と選択を出さない', async () => {
    render(<DeliveryPage />)
    expect(await screen.findByText('確認待ち')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '注文DM-1001を受け付ける' })).toBeNull()
    expect((screen.getByLabelText('注文DM-1001を選ぶ') as HTMLInputElement).disabled).toBe(true)
    expect(screen.getByRole('button', { name: '注文DM-1002を受け付ける' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '注文DM-1001の結果を確かめる' }))
    expect(await screen.findByRole('dialog', { name: /注文の詳細/ })).toBeTruthy()
  })

  it('別の操作の結果がまだ分からない時は、操作できると知らせず、続けてその印を記録できる', async () => {
    const reject: DeliveryPendingResult = { ...PENDING, id: 'p-reject', action: 'reject' }
    fixture.order.mockResolvedValue(detailWith(reject))
    confirmResult.mockImplementationOnce(async () => {
      fixture.order.mockResolvedValue(detailWith(PENDING))
      return { ...done('new', false), pendingResult: PENDING }
    }).mockResolvedValueOnce({ ...done('new', false), pendingResult: null })
    const { record } = await openRecord()
    pick(record, /^通っていなかった/)
    save(record)
    expect(await screen.findByText(/「断る操作」の結果を記録しました。「受け付け」の結果もまだ分かっていません/)).toBeTruthy()
    expect(screen.queryByText(/もう一度操作できます/)).toBeNull()
    const detail = await screen.findByRole('dialog', { name: /注文の詳細/ })
    await waitFor(() => expect(within(detail).getByText(/「受け付け」/)).toBeTruthy())
    fireEvent.click(within(detail).getByRole('button', { name: '結果を記録する' }))
    const next = await screen.findByRole('dialog', { name: '配達サービスで確かめた結果を記録' })
    pick(next, /^通っていなかった/)
    save(next)
    expect(await screen.findByText(/もう一度操作できます/)).toBeTruthy()
    expect(confirmResult.mock.calls.map((call) => call[2].expectedPendingId)).toEqual(['p-reject', 'p1'])
  })

  it('「すべて」では印の下に注文の段階を出し、「新着」では繰り返さない', async () => {
    const orders = [
      orderWith('o1', 'DM-1001', PENDING),
      makeOrder('o3', 'DM-1003', { status: 'cooking', statusLabel: '調理中', pendingResult: { ...PENDING, id: 'p3', action: 'ready', state: 'in_progress' } }),
    ]
    const rowText = (number: string) => screen.getByRole('button', { name: `注文${number}の詳細` }).closest('tr')?.textContent
    fixture.orders.mockResolvedValue({ ...makeOrdersData(orders), tab: 'all' })
    window.history.replaceState(null, '', '/restaurant-test/delivery?tab=all')
    const view = render(<DeliveryPage />)
    await screen.findByText('確認待ち')
    expect(rowText('DM-1001')).toContain('確認待ち新着')
    expect(rowText('DM-1003')).toContain('送信中調理中')
    view.unmount()
    fixture.orders.mockResolvedValue(makeOrdersData([orders[0]]))
    window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new')
    render(<DeliveryPage />)
    await screen.findByText('確認待ち')
    expect(rowText('DM-1001')).not.toContain('新着')
  })

  it('Uber Eats の注文も、サーバーの印の id で結果を記録できる', async () => {
    const uberPending: DeliveryPendingResult = { ...PENDING, id: 'uber-order-mutation:v2:o1:1:uber-store:1' }
    const uber = makeOrder('o1', 'UB-1001', { service: 'ubereats', serviceLabel: 'Uber Eats', pendingResult: uberPending })
    const base = makeOrderDetail(uber)
    fixture.orders.mockResolvedValue(makeOrdersData([uber]))
    fixture.order.mockResolvedValue({ ...base, order: { ...base.order, pendingResult: uberPending } })
    render(<DeliveryPage />)
    expect((await screen.findByLabelText('注文UB-1001を選ぶ') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '注文UB-1001の結果を確かめる' }))
    fireEvent.click(await screen.findByRole('button', { name: '結果を記録する' }))
    const record = await screen.findByRole('dialog', { name: '配達サービスで確かめた結果を記録' })
    expect(within(record).getByText(/Uber Eatsの画面で注文の状態を見てから/)).toBeTruthy()
    pick(record, /^通っていた/)
    save(record)
    expect(await screen.findByText(/「調理中」に進めました/)).toBeTruthy()
    expect(confirmResult).toHaveBeenCalledWith('account-1', 'o1', { expectedVersion: 1, expectedPendingId: uberPending.id, outcome: 'applied' })
  })

  it('詳細には送り直す操作を出さず、選ばずに記録すると理由を出して送らない', async () => {
    const { record } = await openRecord()
    expect(screen.queryByRole('button', { name: '受け付ける' })).toBeNull()
    save(record)
    expect(within(record).getByText('記録できません。どちらかを選んでください。')).toBeTruthy()
    expect(confirmResult).not.toHaveBeenCalled()
  })

  it.each([
    ['applied', /^通っていた/, done('cooking', true), /「調理中」に進めました/],
    ['applied', /^通っていた/, done('cooking', false), /状態は変えていません/],
    ['not_applied', /^通っていなかった/, done('new', false), /もう一度操作できます/],
  ] as const)('%s を、開いた時の版と印を付けて1回だけ記録する', async (outcome, label, reply, message) => {
    confirmResult.mockResolvedValue(reply)
    const { record } = await openRecord()
    const before = fixture.orders.mock.calls.length
    pick(record, label)
    const button = within(record).getByRole('button', { name: '結果を記録する' })
    act(() => { button.click(); button.click() })
    expect(await screen.findByText(message)).toBeTruthy()
    expect(confirmResult).toHaveBeenCalledTimes(1)
    expect(confirmResult).toHaveBeenCalledWith('account-1', 'o1', { expectedVersion: 1, expectedPendingId: 'p1', outcome })
    await waitFor(() => expect(fixture.orders.mock.calls.length).toBeGreaterThan(before))
    expect(fixture.accept).not.toHaveBeenCalled()
  })

  it('キャンセルが通っていた時は理由を選ぶまで記録しない', async () => {
    fixture.order.mockResolvedValue(detailWith({ ...PENDING, action: 'cancel' }))
    const { record } = await openRecord()
    pick(record, /^通っていなかった/)
    expect(within(record).queryByText('キャンセルの理由')).toBeNull()
    pick(record, /^通っていた/)
    save(record)
    expect(within(record).getByText('記録できません。キャンセルの理由を選んでください。')).toBeTruthy()
    expect(confirmResult).not.toHaveBeenCalled()
  })

  it.each(['STALE_PENDING', 'STALE_ORDER', 'NOTHING_TO_CONFIRM'])('%s は窓を閉じ、記録せずに今の状態を読み直す', async (code) => {
    confirmResult.mockRejectedValue(new ApiError(409, '注文が変わりました。', code))
    const { record } = await openRecord()
    pick(record, /^通っていた/)
    const before = fixture.order.mock.calls.length
    save(record)
    expect(await screen.findByText(/ほかの人が先に記録したか/)).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: '配達サービスで確かめた結果を記録' })).toBeNull()
    expect(fixture.order.mock.calls.length).toBeGreaterThan(before)
  })

  it('通信が切れた時は選んだ物を残し、同じ印でもう一度記録できる', async () => {
    confirmResult.mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))
    const { record } = await openRecord()
    pick(record, /^通っていた/)
    save(record)
    expect(await within(record).findByText(/記録できたか確認できません/)).toBeTruthy()
    save(record)
    expect(await screen.findByText(/「調理中」に進めました/)).toBeTruthy()
    expect(confirmResult.mock.calls[1]).toEqual(confirmResult.mock.calls[0])
  })

  it('選んだ後に閉じる時は破棄を確かめ、編集を続けると選んだ物が残る', async () => {
    const { record } = await openRecord()
    pick(record, /^通っていた/)
    fireEvent.click(within(record).getByRole('button', { name: 'キャンセル' }))
    expect(await screen.findByText('保存していない変更があります')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
    await waitFor(() => expect(screen.queryByText('保存していない変更があります')).toBeNull())
    expect(within(record).getByRole<HTMLInputElement>('radio', { name: /^通っていた/ }).checked).toBe(true)
    fireEvent.click(within(record).getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存せずに閉じる' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '配達サービスで確かめた結果を記録' })).toBeNull())
    expect(confirmResult).not.toHaveBeenCalled()
  })

  it('店を替えたら窓を閉じ、前の店の返事を今の店に出さない', async () => {
    let release: (value: ReturnType<typeof done>) => void = () => {}
    confirmResult.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const { view, record } = await openRecord()
    pick(record, /^通っていた/)
    save(record)
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '配達サービスで確かめた結果を記録' })).toBeNull())
    await act(async () => { release(done('cooking', true)) })
    expect(screen.queryByText(/と記録し/)).toBeNull()
  })

  it('記録の途中で店を替えても新しい店の窓は使え、前の店の返事で送信中が解けない', async () => {
    const releases: Array<(value: ReturnType<typeof done>) => void> = []
    confirmResult.mockImplementation(() => new Promise((resolve) => { releases.push(resolve) }))
    const { view, record } = await openRecord()
    pick(record, /^通っていた/)
    save(record)
    fixture.accountId.value = 'account-2'
    fixture.order.mockResolvedValue({ ...detailWith(PENDING), order: { ...detailWith(PENDING).order, orderNumber: 'DM-2001' } })
    view.rerender(<DeliveryPage />)
    const next = await screen.findByRole('dialog', { name: /注文の詳細/ })
    await within(next).findByText('#DM-2001')
    fireEvent.click(await within(next).findByRole('button', { name: '結果を記録する' }))
    const second = await screen.findByRole('dialog', { name: '配達サービスで確かめた結果を記録' })
    const radio = () => within(second).getByRole('radio', { name: /^通っていた/ }) as HTMLInputElement
    expect(radio().disabled).toBe(false)
    pick(second, /^通っていた/)
    save(second)
    await waitFor(() => expect(confirmResult).toHaveBeenCalledTimes(2))
    expect(radio().disabled).toBe(true)
    await act(async () => { releases[0](done('cooking', true)) })
    expect(radio().disabled).toBe(true)
    expect(screen.queryByText(/と記録し/)).toBeNull()
  })

  it('戻る操作で注文が変わったら窓を閉じる', async () => {
    const { view } = await openRecord()
    await act(async () => { window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new') })
    view.rerender(<DeliveryPage />)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '配達サービスで確かめた結果を記録' })).toBeNull())
  })

  it.each([
    ['記録できた', false, /「調理中」に進めました/],
    ['返事が切れた', true, /#DM-1001 の結果を記録できたか確認できません/],
  ] as const)('記録の途中で注文を離れても、%s事は知らせ、離れた注文の詳細は読み直さない', async (_label, lost, message) => {
    let settle: () => void = () => {}
    confirmResult.mockImplementation(() => new Promise((resolve, reject) => {
      settle = () => (lost ? reject(new Error(NETWORK_FAILURE_MESSAGE)) : resolve(done('cooking', true)))
    }))
    const { view, record } = await openRecord()
    pick(record, /^通っていた/)
    save(record)
    await act(async () => { window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new') })
    view.rerender(<DeliveryPage />)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const before = fixture.order.mock.calls.length
    await act(async () => { settle() })
    expect(await screen.findByText(message)).toBeTruthy()
    expect(fixture.order.mock.calls.length).toBe(before)
  })

  it('一覧で確認待ちになった注文は、開いたままの詳細からキャンセルを送れない', async () => {
    fixture.order.mockResolvedValue(detailWith(null))
    const { detail } = await openDetail()
    fireEvent.click(await within(detail).findByRole('button', { name: '注文をキャンセルする' }))
    expect(await screen.findByText(/前に送った結果が確認待ちです/)).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(fixture.cancel).not.toHaveBeenCalled()
  })

  it('キャンセルの窓を開いている間に確認待ちになったら、送らずに理由を出す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001')]))
    fixture.order.mockResolvedValue(detailWith(null))
    const { detail } = await openDetail()
    fireEvent.click(await within(detail).findByRole('button', { name: '注文をキャンセルする' }))
    const confirm = await screen.findByRole('alertdialog')
    fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001', PENDING)]))
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    await screen.findByText('確認待ち')
    fireEvent.click(within(confirm).getByRole('button', { name: 'キャンセルする' }))
    expect(await within(confirm).findByText(/前に送った結果が確認待ちです/)).toBeTruthy()
    expect(fixture.cancel).not.toHaveBeenCalled()
  })

  it('本人の役割を確かめている間は、権限の理由を言い切らずに押せなくする', () => {
    const detail = detailWith(PENDING)
    render(<OrderDetailDialog open loading={false} error={null} detail={detail} busy={false} canManage={false} roleKnown={false} uberOrderActionsEnabled
      onClose={vi.fn()} onRetry={vi.fn()} onAccept={vi.fn()} onReject={vi.fn()} onReady={vi.fn()} onHandOver={vi.fn()} onCancelOrder={vi.fn()} onConfirmResult={vi.fn()} />)
    const button = screen.getByRole('button', { name: '結果を記録する' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(button.getAttribute('aria-disabled')).not.toBe('true')
    expect(screen.queryByText('この操作はオーナーか管理者だけができます。')).toBeNull()
  })

  it('権限の無い人には理由付きの灰色で見せ、押しても窓を開かない', async () => {
    fixture.role.value = verifiedStaffRole('staff')
    const { detail } = await openDetail()
    const button = await within(detail).findByRole('button', { name: '結果を記録する' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    /* 同じ理由は止める・再開のボタンにも付くので、押したボタン自身の理由だけを見る。 */
    const reason = (button.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join('')
    expect(reason).toContain('この操作はオーナーか管理者だけができます。')
    expect(screen.queryByRole('dialog', { name: '配達サービスで確かめた結果を記録' })).toBeNull()
  })

  it('送信中の行は、結果を確かめる言葉を出さず詳細を開く入口だけにする', async () => {
    fixture.orders.mockResolvedValue(makeOrdersData([{ ...orderWith('o1', 'DM-1001'), pendingResult: { ...PENDING, state: 'in_progress' as const } }]))
    render(<DeliveryPage />)
    expect(await screen.findByText('送信中')).toBeTruthy()
    expect(screen.getByRole('button', { name: '注文DM-1001の詳細を見る' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '注文DM-1001の結果を確かめる' })).toBeNull()
    expect(screen.queryByRole('button', { name: '注文DM-1001を受け付ける' })).toBeNull()
  })

  it('送信中は記録できず、一覧の読み直しで確認待ちになれば記録できる', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fixture.order.mockResolvedValue(detailWith({ ...PENDING, state: 'in_progress' }))
    const { detail } = await openDetail()
    const button = () => within(detail).getByRole('button', { name: '結果を記録する' }) as HTMLButtonElement
    await waitFor(() => expect(button().disabled).toBe(true))
    fixture.order.mockResolvedValue(detailWith(PENDING))
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000) })
    await waitFor(() => expect(button().disabled).toBe(false))
  })

  it('1件の受け付けが分からなくなったら、一覧を読み直して印を出す', async () => {
    fixture.orders.mockResolvedValueOnce(makeOrdersData([orderWith('o1', 'DM-1001')]))
    fixture.accept.mockRejectedValue(new ApiError(409, '送信結果を確認できません。', 'delivery_result_unknown', { alreadyPending: false }))
    render(<DeliveryPage />)
    fireEvent.click(await screen.findByRole('button', { name: '注文DM-1001を受け付ける' }))
    expect(await screen.findByText('確認待ち')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '注文DM-1001を受け付ける' })).toBeNull()
  })

  it('キャンセルが分からなくなったら確認の窓を閉じ、もう一度送らせない', async () => {
    fixture.orders.mockResolvedValueOnce(makeOrdersData([orderWith('o1', 'DM-1001')]))
    fixture.order.mockResolvedValueOnce(detailWith(null))
    fixture.cancel.mockRejectedValue(new ApiError(409, '送信結果を確認できません。', 'delivery_result_unknown', { alreadyPending: false }))
    const { detail } = await openDetail()
    fireEvent.click(await within(detail).findByRole('button', { name: '注文をキャンセルする' }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'キャンセルする' }))
    expect(await screen.findByRole('button', { name: '結果を記録する' })).toBeTruthy()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(fixture.cancel).toHaveBeenCalledTimes(1)
  })
})

describe('まとめて受け付けと確認待ち', () => {
  it('確認待ちを含めず、確認の窓に件数と理由を出す', async () => {
    render(<DeliveryPage />)
    await screen.findByText('確認待ち')
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/確認待ちの注文1件（#DM-1001）は含めません/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(fixture.accept.mock.calls.map((call) => call[1])).toEqual(['o2']))
  })

  it('前からの確認待ちで断られた1件だけ除いて、残りを続ける', async () => {
    fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001'), orderWith('o2', 'DM-1002')]))
    fixture.accept.mockImplementation(async (_account: string, id: string) => {
      if (id === 'o1') throw new ApiError(409, '送信結果を確認できません。', 'delivery_result_unknown', { outcome: 'unknown', alreadyPending: true })
      return { success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } }
    })
    render(<DeliveryPage />)
    await screen.findByText('#DM-1001')
    await runBulk(['DM-1001', 'DM-1002'])
    expect(await screen.findByText(/確認待ちのため除いた注文（1件）：#DM-1001。前に送った結果が確認待ちです/)).toBeTruthy()
    expect(screen.getByText(/受け付け済み 1件 ／ 受け付けられなかった注文 0件 ／ 受け付けたか確認できない注文 0件 ／ 送っていない注文 1件/)).toBeTruthy()
    expect(fixture.accept).toHaveBeenCalledTimes(2)
  })

  it('今送って分からなくなった時は、今までどおり残りを止める', async () => {
    fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001'), orderWith('o2', 'DM-1002')]))
    fixture.order.mockResolvedValue(detailWith(null))
    fixture.accept.mockRejectedValue(new ApiError(409, '送信結果を確認できません。', 'delivery_result_unknown', { outcome: 'unknown', alreadyPending: false }))
    render(<DeliveryPage />)
    await screen.findByText('#DM-1001')
    await runBulk(['DM-1001', 'DM-1002'])
    expect(await screen.findByText(/送っていない注文（1件）：#DM-1002/)).toBeTruthy()
    expect(fixture.accept).toHaveBeenCalledTimes(1)
  })

  it.each([['断られた', true], ['全部成功した', false]] as const)('確認できない注文の案内は、次のまとめが%s後も残る', async (_label, refused) => {
    fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001'), orderWith('o2', 'DM-1002')]))
    fixture.order.mockResolvedValue(detailWith(null))
    fixture.accept.mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))
    render(<DeliveryPage />)
    await screen.findByText('#DM-1001')
    await runBulk(['DM-1001'])
    expect(await screen.findByText(/確認できない注文 #DM-1001/)).toBeTruthy()
    if (refused) fixture.accept.mockRejectedValueOnce(new ApiError(502, '断られました', 'delivery_rejected'))
    await runBulk(['DM-1002'])
    expect(await screen.findByText(refused ? /受け付けられなかった注文 #DM-1002/ : '1件の注文を受け付けました。')).toBeTruthy()
    expect(screen.getByText(/確認できない注文 #DM-1001/)).toBeTruthy()
  })

  it('送信中と確認待ちを分けて示し、まとめて受け付けの対象外の Uber は数えない', async () => {
    fixture.orders.mockResolvedValue(makeOrdersData([
      orderWith('o1', 'DM-1001', PENDING),
      orderWith('o2', 'DM-1002'),
      orderWith('o3', 'DM-1003', { ...PENDING, id: 'p3', state: 'in_progress' }),
      { ...orderWith('o4', 'UE-1004', { ...PENDING, id: 'p4' }), service: 'ubereats', serviceLabel: 'Uber Eats' },
    ]))
    render(<DeliveryPage />)
    await screen.findByText('#DM-1002')
    fireEvent.click(screen.getByLabelText('注文DM-1002を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/^確認待ちの注文1件（#DM-1001）は含めません/)).toBeTruthy()
    expect(within(dialog).getByText(/^送信中の注文1件（#DM-1003）は含めません/)).toBeTruthy()
    expect(within(dialog).queryByText(/UE-1004/)).toBeNull()
  })

  it('確認できない注文が次に確認待ちで除かれても、その次の実行のあとまで案内を残す', async () => {
    fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001'), orderWith('o2', 'DM-1002')]))
    fixture.order.mockResolvedValue(detailWith(null))
    fixture.accept.mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))
    render(<DeliveryPage />)
    await screen.findByText('#DM-1001')
    await runBulk(['DM-1001'])
    await screen.findByText(/確認できない注文 #DM-1001/)
    fixture.accept.mockRejectedValueOnce(new ApiError(409, 'x', 'delivery_result_unknown', { alreadyPending: true }))
    await runBulk(['DM-1001'])
    expect(await screen.findByText(/確認待ちのため除いた注文（1件）：#DM-1001/)).toBeTruthy()
    expect(screen.queryByText(/確認できない注文 #DM-1001/)).toBeNull()
    fixture.accept.mockRejectedValueOnce(new ApiError(502, '断られました', 'delivery_rejected'))
    await runBulk(['DM-1002'])
    expect(await screen.findByText(/受け付けられなかった注文 #DM-1002/)).toBeTruthy()
    expect(screen.getByText(/確認できない注文 #DM-1001/)).toBeTruthy()
  })

  it('確認できない注文をキャンセルできたら、残っていた案内から外す', async () => {
    fixture.orders.mockResolvedValue(makeOrdersData([orderWith('o1', 'DM-1001'), orderWith('o2', 'DM-1002')]))
    fixture.order.mockResolvedValue(detailWith(null))
    fixture.accept.mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))
    fixture.cancel.mockResolvedValue({ success: true, order: { id: 'o1', status: 'canceled', statusLabel: 'キャンセル', updatedAt: null } })
    render(<DeliveryPage />)
    await screen.findByText('#DM-1001')
    await runBulk(['DM-1001'])
    await screen.findByText(/確認できない注文 #DM-1001/)
    await act(async () => { window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new&id=o1') })
    fireEvent.click(await within(await screen.findByRole('dialog', { name: /注文の詳細/ })).findByRole('button', { name: '注文をキャンセルする' }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'キャンセルする' }))
    expect(await screen.findByText('注文をキャンセルしました。')).toBeTruthy()
    expect(screen.queryByText(/確認できない注文 #DM-1001/)).toBeNull()
  })

  it.each([['記録できた', 'recorded', false], ['ほかの端末が先に記録していた', 'elsewhere', false], ['別の操作の結果がまだ分からない', 'remaining', true], ['残りを確かめられなかった', 'unread', true]] as const)('%s注文の、残っていた案内の扱い', async (_label, reply, kept) => {
    if (reply === 'elsewhere') confirmResult.mockRejectedValue(new ApiError(409, 'x', 'NOTHING_TO_CONFIRM'))
    if (reply === 'unread') confirmResult.mockResolvedValue({ ...done('new', false), pendingResult: undefined })
    if (reply === 'remaining') confirmResult.mockResolvedValue({ ...done('new', false), pendingResult: PENDING })
    fixture.orders.mockResolvedValueOnce(makeOrdersData([orderWith('o1', 'DM-1001')]))
    fixture.accept.mockRejectedValue(new ApiError(409, '送信結果を確認できません。', 'delivery_result_unknown', { alreadyPending: false }))
    render(<DeliveryPage />)
    await screen.findByText('#DM-1001')
    await runBulk(['DM-1001'])
    expect(await screen.findByText(/確認できない注文 #DM-1001/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: '注文DM-1001の結果を確かめる' }))
    fireEvent.click(await within(await screen.findByRole('dialog', { name: /注文の詳細/ })).findByRole('button', { name: '結果を記録する' }))
    const record = await screen.findByRole('dialog', { name: '配達サービスで確かめた結果を記録' })
    pick(record, kept ? /^通っていなかった/ : /^通っていた/)
    save(record)
    expect(await screen.findByText({ recorded: /「調理中」に進めました/, elsewhere: /ほかの人が先に記録したか/, remaining: /結果もまだ分かっていません/, unread: /残っているか確かめられませんでした/ }[reply])).toBeTruthy()
    expect(screen.queryAllByText(/確認できない注文 #DM-1001/)).toHaveLength(kept ? 1 : 0)
    if (kept) expect(screen.queryByText(/もう一度操作できます/)).toBeNull()
  })
})

it('追い越した読み直しが失敗したら、前のタブの注文を残さず失敗を出す', async () => {
  fixture.orders.mockImplementation(async (_account: string, query: { tab: string }) => {
    if (query.tab !== 'cooking') return makeOrdersData([orderWith('o1', 'DM-1001'), orderWith('o2', 'DM-1002')])
    if (fixture.orders.mock.calls.filter((call) => call[1].tab === 'cooking').length === 1) return new Promise(() => {})
    throw new ApiError(500, 'x')
  })
  let release: () => void = () => {}
  fixture.accept.mockImplementation((_account: string, id: string) => new Promise((resolve) => { release = () => resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } }) }))
  render(<DeliveryPage />)
  await screen.findByText('#DM-1001')
  await runBulk(['DM-1001'])
  await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))
  await act(async () => { window.history.replaceState(null, '', '/restaurant-test/delivery?tab=cooking') })
  await act(async () => { release() })
  expect(await screen.findByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  expect(screen.queryByText('#DM-1002')).toBeNull()
})
