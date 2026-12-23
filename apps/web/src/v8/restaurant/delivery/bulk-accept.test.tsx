// @vitest-environment happy-dom
import { PERMISSION_LOCK_SUMMARY } from '@/components/shared/permission-lock'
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

beforeEach(() => {
  resetDeliveryBulkRuntimeForTest()
  toasts.length = 0
  fixture.role.value = verifiedStaffRole('owner')
  fixture.accountId.value = 'account-1'
  fixture.accountLoading.value = false
  fixture.ubereatsConnection.mockResolvedValue({ connection: { status: 'connected', lastError: null } })
  fixture.snapshot.mockResolvedValue({
    success: true,
    data: { stores: [makeStore('store-1', 'account-1', '然-NEN- 本店'), makeStore('store-2', 'account-2', '然-NEN- 二号店')] },
  })
  fixture.order.mockRejectedValue(new ApiError(404, 'Not found'))
  fixture.accept.mockImplementation(async (_accountId: string, orderId: string) => ({
    success: true,
    order: { id: orderId, status: 'cooking', statusLabel: '調理中', updatedAt: null },
  }))
  window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new')
})

afterEach(() => {
  resetDeliveryBulkRuntimeForTest()
  vi.useRealTimers()
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('デリバリー注文のまとめて受け付け', () => {
  it('見出しチェックは今のページの新着だけを選び、一括バーの「n件すべてを選択する」で全ページを選べ、確認窓に注文番号と金額を出す', async () => {
    const selectable25 = make25SelectableOrders()
    const allOrders = [
      makeOrder('ue-1', 'UE-9001', { service: 'ubereats', serviceLabel: 'Uber Eats' }),
      ...selectable25,
      makeOrder('cook-1', 'DM-9002', { status: 'cooking', statusLabel: '調理中' }),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(allOrders))

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    // 1ページ目（既定20件）：UE-9001 と DM-1001〜DM-1019（選べる新着は19件）が表示される。
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    expect(screen.getByText('19件を選択中')).toBeTruthy()
    const selectAllBtn = screen.getByRole('button', { name: '25件すべてを選択する' })
    expect(selectAllBtn).toBeTruthy()

    // 確認の窓には注文番号と金額（¥1,600 など）が出る。まだ API は呼ばれない。
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    expect(fixture.accept).not.toHaveBeenCalled()
    const firstDialog = await screen.findByRole('dialog')
    expect(within(firstDialog).getByText('19件の注文をまとめて受け付けますか？')).toBeTruthy()
    expect(within(firstDialog).getByText('注文番号と金額')).toBeTruthy()
    expect(within(firstDialog).queryByText('注文番号と金額（19件）')).toBeNull()
    expect(within(firstDialog).getByText(/#DM-1001（¥1,600）/)).toBeTruthy()
    expect(within(firstDialog).getByText(/#DM-1019（¥3,400）/)).toBeTruthy()
    expect(within(firstDialog).queryByText(/#DM-1020/)).toBeNull()

    // いったん閉じ、「25件すべてを選択する」で全ページ分を選ぶと帯も確認窓も送る数も25件にそろう。
    fireEvent.click(within(firstDialog).getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: '25件すべてを選択する' }))
    expect(await screen.findByText('25件を選択中')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '25件すべてを選択する' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const allDialog = await screen.findByRole('dialog')
    expect(within(allDialog).getByText('25件の注文をまとめて受け付けますか？')).toBeTruthy()
    expect(within(allDialog).getByText(/#DM-1025（¥4,000）/)).toBeTruthy()

    fireEvent.click(within(allDialog).getByRole('button', { name: '25件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(25))
    expect(fixture.accept).not.toHaveBeenCalledWith('account-1', 'ue-1', expect.anything())
    expect(fixture.accept).not.toHaveBeenCalledWith('account-1', 'cook-1', expect.anything())
  })

  it('ページ・タブ・店舗を変えたら選択を消し、前のページの選択を巻き込まない', async () => {
    const selectable25 = make25SelectableOrders()
    fixture.orders.mockResolvedValue(makeOrdersData(selectable25))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    expect(screen.getByText('1件を選択中')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    expect(await screen.findByText('#DM-1021')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(/件を選択中/)).toBeNull())

    fireEvent.click(screen.getByLabelText('注文DM-1021を選ぶ'))
    expect(screen.getByText('1件を選択中')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('1件の注文をまとめて受け付けますか？')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))
    expect(fixture.accept).toHaveBeenCalledWith('account-1', 'o21', 1)

    fireEvent.click(screen.getByLabelText('注文DM-1022を選ぶ'))
    expect(screen.getByText('1件を選択中')).toBeTruthy()
    fixture.orders.mockResolvedValue(makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' }))
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(/件を選択中/)).toBeNull())
  })

  it('確認の窓を開いている間に中身が変わった注文は窓に知らせて件数から外し、再選択した時点の版を送る', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const initial = [
      makeOrder('o1', 'DM-1001', { version: 1, totalAmount: 1980 }),
      makeOrder('o2', 'DM-1002', { version: 1, totalAmount: 2450 }),
      makeOrder('o3', 'RN-1003', { version: 4, totalAmount: 1520, service: 'rocketnow', serviceLabel: 'ロケットナウ' }),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(initial))

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    // 3件選んで確認の窓を開く（この時点では3件すべて対象）。
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('3件の注文をまとめて受け付けますか？')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '3件を受け付ける' })).toBeTruthy()

    // 窓を開いている間に自動読み直しで o2 の版が 1 -> 2 に変わる。
    const reloaded = [
      makeOrder('o1', 'DM-1001', { version: 1, totalAmount: 1980 }),
      makeOrder('o2', 'DM-1002', { version: 2, totalAmount: 2800, itemSummary: '特上天丼×2（変更後）' }),
      makeOrder('o3', 'RN-1003', { version: 4, totalAmount: 1520, service: 'rocketnow', serviceLabel: 'ロケットナウ' }),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(reloaded))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    // 窓の中で変わった注文が知らされ、受け付ける件数が 3件 -> 2件 に減る。
    await waitFor(() => expect(within(dialog).getByText('2件の注文をまとめて受け付けますか？')).toBeTruthy())
    expect(within(dialog).getByText(/#DM-1002（¥2,450）：選んだ後に内容が変わりました/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '2件を受け付ける' }))

    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(2))
    expect(fixture.accept).toHaveBeenCalledWith('account-1', 'o1', 1)
    expect(fixture.accept).toHaveBeenCalledWith('account-1', 'o3', 4)
    expect(fixture.accept).not.toHaveBeenCalledWith('account-1', 'o2', expect.anything())

    // 完了後に選択はすべて外れる。変更後の内容を見て選び直すと新しい版（2）を送る。
    await waitFor(() => expect(screen.queryByText(/件を選択中/)).toBeNull())
    const o2Checkbox = screen.getByLabelText('注文DM-1002を選ぶ') as HTMLInputElement
    expect(o2Checkbox.checked).toBe(false)

    fireEvent.click(o2Checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const retryDialog = await screen.findByRole('dialog')
    expect(within(retryDialog).getByText(/#DM-1002（¥2,800）/)).toBeTruthy()
    fireEvent.click(within(retryDialog).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(3))
    expect(fixture.accept).toHaveBeenLastCalledWith('account-1', 'o2', 2)
  })

  it('実行途中の読み直しで2件目の版や状態が変わった時も送らず、分かりやすい理由で失敗に記録する', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const o1 = makeOrder('o1', 'DM-1001', { version: 1 })
    const o2 = makeOrder('o2', 'DM-1002', { version: 1 })
    const o3 = makeOrder('o3', 'DM-1003', { version: 1 })
    const o4 = makeOrder('o4', 'DM-1004', { version: 1 })
    let phase: 'before' | 'during' = 'before'
    fixture.orders.mockImplementation(async () => makeOrdersData(
      phase === 'before'
        ? [o1, o2, o3, o4]
        : [
            { ...o1, status: 'cooking', statusLabel: '調理中', version: 2 },
            { ...o2, version: 2 },
            { ...o3, status: 'cooking', statusLabel: '調理中', version: 2 },
            // o4 は一覧から消えた
          ],
    ))
    let releaseO1: () => void = () => {}
    fixture.accept.mockImplementation((_acc: string, id: string) => {
      if (id === 'o1') {
        return new Promise((resolve) => {
          releaseO1 = () => resolve({ success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
        })
      }
      return Promise.resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    })

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '4件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    // o1 の返事待ち中に 30秒の自動読み直しが走り、o2 は版変更、o3 は調理中、o4 は消滅する。
    phase = 'during'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await act(async () => {
      releaseO1()
    })

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fixture.accept).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/受け付け済み 1件/)).toBeTruthy()
    expect(screen.getByText(/受け付けられなかった注文 3件/)).toBeTruthy()
    expect(screen.getByText(/#DM-1002：選んだ後に注文の内容が変わりました。内容を確かめて選び直してください/)).toBeTruthy()
    expect(screen.getByText(/#DM-1003：すでに「調理中」に変わっています/)).toBeTruthy()
    expect(screen.getByText(/#DM-1004：ほかの端末で操作されたか、取り消された可能性があります/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('一覧にありません')
    expect(document.body.textContent).not.toContain('注文の版')
  })

  it('通信失敗・5xx・結果不明は「受け付けたか確認できない注文」に分け、「もう一度」と書かず残りの送信を止め、4分類を分けて出す', async () => {
    const o1 = makeOrder('o1', 'DM-1001', { version: 1 })
    const o2 = makeOrder('o2', 'DM-1002', { version: 1 })
    const o3 = makeOrder('o3', 'RN-1003', { version: 1, service: 'rocketnow', serviceLabel: 'ロケットナウ' })
    const o4 = makeOrder('o4', 'DM-1004', { version: 1 })
    fixture.orders.mockResolvedValue(makeOrdersData([o1, o2, o3, o4]))

    fixture.accept.mockImplementation(async (_accountId: string, orderId: string) => {
      if (orderId === 'o1') {
        return { success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } }
      }
      if (orderId === 'o2') {
        throw new ApiError(409, '注文が変わりました。画面を開き直してください', 'STALE_ORDER')
      }
      if (orderId === 'o3') {
        throw new ApiError(503, 'サービスへの送信が時間内に終わりませんでした。少し待ってからやり直してください。', 'delivery_timeout')
      }
      return { success: true, order: { id: orderId, status: 'cooking', statusLabel: '調理中', updatedAt: null } }
    })

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '4件を受け付ける' }))

    // o3 が確認できない結果になった時点で止め、o4 は送らない（accept 3回だけ）。
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fixture.accept).toHaveBeenCalledTimes(3)
    expect(fixture.accept).not.toHaveBeenCalledWith('account-1', 'o4', expect.anything())

    const headingEl = await screen.findByText(/まとめて受け付けの結果/)
    const alertEl = headingEl.closest('[data-design-node="uR9s8"]') as HTMLElement
    expect(alertEl).toBeTruthy()
    expect(within(alertEl).getByText(/受け付け済み 1件/)).toBeTruthy()
    expect(within(alertEl).getByText(/受け付けられなかった注文 1件/)).toBeTruthy()
    expect(within(alertEl).getByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()
    expect(within(alertEl).getByText(/送っていない注文 1件/)).toBeTruthy()

    expect(within(alertEl).getByText(/#DM-1002：注文が変わりました。内容を確かめて選び直してください/)).toBeTruthy()
    expect(within(alertEl).getByText(/#RN-1003/)).toBeTruthy()
    expect(within(alertEl).getByText(/サービス側の画面で状態を確かめてください/)).toBeTruthy()
    expect(within(alertEl).getByText(/#DM-1004/)).toBeTruthy()

    // 「もう一度」や「やり直して」「画面を開き直してください」は出さない。
    const alertText = alertEl.textContent ?? ''
    expect(alertText).not.toContain('もう一度')
    expect(alertText).not.toContain('やり直して')
    expect(alertText).not.toContain('画面を開き直してください')
  })

  it('通信失敗でも tab=new から消えただけでは成功扱いせず、1件詳細で調理中と確認できた時だけ受け付け済みに直す。読み直し失敗も伝える', async () => {
    const o1 = makeOrder('o1', 'DM-1001', { version: 1 })
    let sent = false
    // tab=new の一覧からは消える（キャンセルでも消えるため、これだけでは成功と言えない）。
    fixture.orders.mockImplementation(async () => makeOrdersData(sent ? [] : [o1]))
    fixture.accept.mockImplementation(async () => {
      sent = true
      throw new Error(NETWORK_FAILURE_MESSAGE)
    })
    // 1件詳細が取れない（404/失敗）間は「受け付けたか確認できない注文」にする。
    fixture.order.mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '1件を受け付ける' }))

    expect(await screen.findByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()
    expect(screen.getByText(/サービス側の画面で状態を確かめてください/)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).not.toContain('もう一度')

    // 次の注文で通信失敗が起きても、1件詳細が status=cooking を返し、かつ一覧の読み直しが失敗したケースを検証。
    view.unmount()
    cleanup()

    const o2 = makeOrder('o2', 'DM-1009', { version: 1 })
    let initialLoaded = false
    fixture.orders.mockImplementation(async () => {
      if (!initialLoaded) {
        initialLoaded = true
        return makeOrdersData([o2])
      }
      throw new Error(NETWORK_FAILURE_MESSAGE)
    })
    fixture.accept.mockRejectedValueOnce(new Error(NETWORK_FAILURE_MESSAGE))
    fixture.order.mockResolvedValueOnce(makeOrderDetail(o2, { status: 'cooking', statusLabel: '調理中', version: 2 }))

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1009')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('注文DM-1009を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '1件を受け付ける' }))

    expect(await screen.findByText(/1件の注文を受け付けました。/)).toBeTruthy()
    expect(screen.getByText(/一覧を最新の状態に読み直せませんでした/)).toBeTruthy()
  })

  it('0件済み・返事待ちで店を変えた後の通信失敗や、先行失敗後の店変更でも、店名と4分類（失敗理由つき）を必ず知らせる', async () => {
    const orders = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
      makeOrder('o3', 'DM-1003'),
    ]
    fixture.orders.mockImplementation(async (acc: string) => (
      acc === 'account-1'
        ? makeOrdersData(orders, { id: 'store-1', name: '然-NEN- 本店' })
        : makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' })
    ))

    // ケース1: 0件済み・1件目の返事待ちで店を変え、1件目が通信失敗
    let rejectFirst: (err: Error) => void = () => {}
    fixture.accept.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject }))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '3件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()

    await act(async () => {
      rejectFirst(new Error(NETWORK_FAILURE_MESSAGE))
    })
    await waitFor(() => expect(toasts.length).toBe(1))
    expect(toasts[0]!.message).toContain('然-NEN- 本店')
    expect(toasts[0]!.message).toContain('受け付け済み 0件')
    expect(toasts[0]!.message).toContain('受け付けたか確認できない注文 1件')
    expect(toasts[0]!.message).toContain('#DM-1001')
    expect(toasts[0]!.message).toContain('サービス側の画面で状態を確かめてください')
    expect(toasts[0]!.message).toContain('送っていない注文 2件')
    expect(fixture.accept).toHaveBeenCalledTimes(1)

    // ケース2: 1件目が 409 失敗、2件目の返事待ちで店を変えた後に 2件目が成功 → 1件目の失敗理由も消えない
    toasts.length = 0
    fixture.accountId.value = 'account-1'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    let resolveSecond: (value: unknown) => void = () => {}
    let callIdx = 0
    fixture.accept.mockImplementation(() => {
      callIdx += 1
      if (callIdx === 1) return Promise.reject(new ApiError(409, '注文が変わりました。画面を開き直してください', 'STALE_ORDER'))
      return new Promise((resolve) => { resolveSecond = resolve })
    })

    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '3件を受け付ける' }))
    await waitFor(() => expect(callIdx).toBe(2))

    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()

    await act(async () => {
      resolveSecond({ success: true, order: { id: 'o2', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    })
    await waitFor(() => expect(toasts.length).toBe(1))
    expect(toasts[0]!.message).toContain('然-NEN- 本店')
    expect(toasts[0]!.message).toContain('受け付け済み 1件')
    expect(toasts[0]!.message).toContain('受け付けられなかった注文 1件')
    expect(toasts[0]!.message).toContain('#DM-1001')
    expect(toasts[0]!.message).toContain('内容を確かめて選び直してください')
    expect(toasts[0]!.message).toContain('送っていない注文 1件')
    expect(toasts[0]!.message).toContain('#DM-1003')
    expect(callIdx).toBe(2)
  })

  it('店舗世代の守り: 実行中に別の店へ変えて元の店へ戻しても、窓が閉じた後に2件目以降を送らない', async () => {
    const store1Orders = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
      makeOrder('o3', 'DM-1003'),
    ]
    fixture.orders.mockImplementation(async (acc: string) => (
      acc === 'account-1'
        ? makeOrdersData(store1Orders, { id: 'store-1', name: '然-NEN- 本店' })
        : makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' })
    ))
    let resolveFirst: (v: unknown) => void = () => {}
    fixture.accept.mockImplementation((_acc: string, id: string) => (
      id === 'o1'
        ? new Promise((resolve) => { resolveFirst = resolve })
        : Promise.resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    ))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '3件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    // 二号店へ切り替え、すぐ本店へ戻す（o1 はまだ返事待ち）。
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()

    fixture.accountId.value = 'account-1'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()

    // ここで o1 の返事が返っても、一度店が変わっているので o2・o3 は絶対に送らない。
    await act(async () => {
      resolveFirst({ success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    })
    await waitFor(() => expect(toasts.length).toBe(1))
    expect(fixture.accept).toHaveBeenCalledTimes(1)
    expect(toasts[0]!.message).toContain('然-NEN- 本店')
    expect(toasts[0]!.message).toContain('受け付け済み 1件')
    expect(toasts[0]!.message).toContain('送っていない注文 2件')
  })

  it('返事が来ない時は画面側の時間切れで確認できない注文にして窓を閉じ、待ち中でも別の店では受け付けられ、同じ店の1件操作には理由を出す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const store1Orders = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
    ]
    fixture.orders.mockImplementation(async (acc: string) => (
      acc === 'account-1'
        ? makeOrdersData(store1Orders, { id: 'store-1', name: '然-NEN- 本店' })
        : makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' })
    ))
    fixture.order.mockImplementation(async (_acc: string, id: string) => makeOrderDetail(makeOrder(id, id === 'o2' ? 'DM-1002' : 'DM-1001')))
    fixture.accept.mockImplementation((acc: string, id: string) => {
      if (acc === 'account-1' && id === 'o1') return new Promise(() => {})
      return Promise.resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    })

    // 詳細窓（?id=o2）を開いた状態でまとめ受け付けを走らせ、同じ店の1件受け付けを押すと理由が出ることを確かめる。
    window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new&id=o2')
    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    expect(await screen.findByText('注文の詳細')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialogs = await screen.findAllByRole('dialog')
    const confirmDlg = dialogs.find((d) => d.textContent?.includes('まとめて受け付けますか'))!
    fireEvent.click(within(confirmDlg).getByRole('button', { name: '2件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    // 同じ店で詳細窓の「受け付ける」を押した時は黙って戻らず理由を出す。
    const detailDlg = screen.getAllByRole('dialog').find((d) => d.textContent?.includes('注文の詳細'))!
    fireEvent.click(within(detailDlg).getByRole('button', { name: '受け付ける' }))
    expect(await screen.findByText(/まとめて受け付けを実行中です/)).toBeTruthy()
    expect(fixture.accept).toHaveBeenCalledTimes(1)

    // 返事待ちのまま二号店へ切り替えると、二号店では選ぶ四角も1件受け付けも普通に動く。
    window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new')
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()
    expect((screen.getByLabelText('注文DM-2001を選ぶ') as HTMLInputElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '注文DM-2001を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledWith('account-2', 'b1', 1))

    // 本店へ戻って時間切れを迎えると、窓が閉じて o1 は確認できない注文・o2 は送っていない注文になる。
    fixture.accountId.value = 'account-1'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000)
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(toasts.some((t) => t.message.includes('受け付けたか確認できない注文 1件') && t.message.includes('送っていない注文 1件'))).toBe(true)
    expect(fixture.accept).not.toHaveBeenCalledWith('account-1', 'o2', expect.anything())
  })

  it('店の照合がずれたら四角を押せなくして理由を出し、一度ずれて戻っても閉じた確認窓がひとりでに開き直さない', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let returnedStoreId = 'store-1'
    fixture.orders.mockImplementation(async () => makeOrdersData([
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
    ], { id: returnedStoreId }))

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()

    // 読み直しで店のIDがずれると、確認窓は閉じ、四角は disabled になり、理由が出る。
    returnedStoreId = 'store-mismatch'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const rowCheckbox = screen.getByLabelText('注文DM-1001を選ぶ') as HTMLInputElement
    expect(rowCheckbox.disabled).toBe(true)
    expect(screen.getByText(/店舗の情報を確かめられません。読み直してください/)).toBeTruthy()

    // 次の読み直しで店のIDが元に戻っても、閉じた窓がひとりでに開き直さず、選択も消えている。
    returnedStoreId = 'store-1'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await waitFor(() => expect((screen.getByLabelText('注文DM-1001を選ぶ') as HTMLInputElement).disabled).toBe(false))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/件を選択中/)).toBeNull()
  })

  it('実行中に権限が無くなった時やタブが変わった時は次の注文を送らず、同じ店なら止めた後に一覧を読み直す', async () => {
    const three = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
      makeOrder('o3', 'DM-1003'),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(three))

    // 1. 実行中に権限が owner -> staff へ変わった時は 2件目以降を送らない（latestLoadedRef に同じ店の注文が残っていても止める）。
    let resolveO1: (v: unknown) => void = () => {}
    fixture.accept.mockImplementation((_acc: string, id: string) => (
      id === 'o1'
        ? new Promise((resolve) => { resolveO1 = resolve })
        : Promise.resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    ))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '3件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    fixture.role.value = verifiedStaffRole('staff')
    view.rerender(<DeliveryPage />)
    await act(async () => {
      resolveO1({ success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(fixture.accept).toHaveBeenCalledTimes(1)

    // 2. 実行中にブラウザの戻る等でタブが変わった時は 3件目を送らず、2件目が終わった後に一覧を読み直す。
    view.unmount()
    cleanup()
    fixture.accept.mockClear()
    fixture.orders.mockClear()
    fixture.role.value = verifiedStaffRole('owner')
    window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new')
    fixture.orders.mockResolvedValue(makeOrdersData(three))

    let rejectO2: (err: Error) => void = () => {}
    fixture.accept.mockImplementation((_acc: string, id: string) => {
      if (id === 'o1') return Promise.resolve({ success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
      if (id === 'o2') return new Promise((_, reject) => { rejectO2 = reject })
      return Promise.resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    })

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const confirmBtn = within(await screen.findByRole('dialog')).getByRole('button', { name: '3件を受け付ける' })
    // 同一イベントティック内の二重押し（React の再描画前）でも ref ロックで1回しか走らないことを検証
    act(() => {
      confirmBtn.click()
      confirmBtn.click()
    })
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(2))

    await act(async () => {
      window.history.replaceState(null, '', '/restaurant-test/delivery?tab=all')
    })
    const ordersCallsBeforeSettle = fixture.orders.mock.calls.length

    await act(async () => {
      rejectO2(new Error(NETWORK_FAILURE_MESSAGE))
    })

    await waitFor(() => expect(fixture.orders.mock.calls.length).toBeGreaterThan(ordersCallsBeforeSettle))
    expect(fixture.accept).toHaveBeenCalledTimes(2)
    expect(await screen.findByText(/受け付け済み 1件/)).toBeTruthy()
    expect(screen.getByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()
    expect(screen.getByText(/送っていない注文 1件/)).toBeTruthy()
  })

  it('確認の窓を出した時点の対象を固定し、開いている間に新着が増えても送らず、店が変わったら一切送らない', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fixture.orders.mockResolvedValue(makeOrdersData([
      makeOrder('o1', 'DM-1001', { version: 2 }),
      makeOrder('o2', 'DM-1002', { version: 1 }),
    ]))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('1件の注文をまとめて受け付けますか？')).toBeTruthy()

    fixture.orders.mockResolvedValue(makeOrdersData([
      makeOrder('o1', 'DM-1001', { version: 2 }),
      makeOrder('o2', 'DM-1002', { version: 1 }),
      makeOrder('o99', 'DM-1099', { version: 1 }),
    ]))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(await screen.findByText('#DM-1099')).toBeTruthy()
    expect(within(screen.getByRole('dialog')).getByText('1件の注文をまとめて受け付けますか？')).toBeTruthy()

    fixture.orders.mockResolvedValue(makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' }))
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)

    expect(await screen.findByText('#DM-2001')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fixture.accept).not.toHaveBeenCalled()
  })

  it('違う名前の2店舗で、画面上の店舗選択と確認の窓の店舗名が常に一致する', async () => {
    const storeShibuya: RestaurantStore = {
      ...makeStore('store-sby', 'account-1', '見本 渋谷店'),
      line_account_name: '公式LINE 渋谷アカウント',
    }
    const storeOmotesando: RestaurantStore = {
      ...makeStore('store-omt', 'account-2', '見本 表参道店'),
      line_account_name: '公式LINE 表参道アカウント',
    }
    fixture.snapshot.mockResolvedValue({
      success: true,
      data: { stores: [storeShibuya, storeOmotesando] },
    })
    fixture.orders.mockImplementation(async (accountId: string) => (
      accountId === 'account-1'
        ? makeOrdersData([makeOrder('s1', 'DM-1101')], { id: 'store-sby', name: '旧表記 本店' })
        : makeOrdersData([makeOrder('m1', 'DM-2201')], { id: 'store-omt', name: '見本 表参道店' })
    ))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1101')).toBeTruthy()
    expect(screen.getByLabelText('選択中の店舗：見本 渋谷店')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('注文DM-1101を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog1 = await screen.findByRole('dialog')
    expect(within(dialog1).getByText('見本 渋谷店')).toBeTruthy()
    expect(within(dialog1).queryByText('旧表記 本店')).toBeNull()
    expect(within(dialog1).queryByText('見本 表参道店')).toBeNull()
    expect(within(dialog1).queryByText('公式LINE 渋谷アカウント')).toBeNull()
    fireEvent.click(within(dialog1).getByRole('button', { name: 'キャンセル' }))

    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2201')).toBeTruthy()
    expect(screen.getByLabelText('選択中の店舗：見本 表参道店')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('注文DM-2201を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog2 = await screen.findByRole('dialog')
    expect(within(dialog2).getByText('見本 表参道店')).toBeTruthy()
    expect(within(dialog2).queryByText('見本 渋谷店')).toBeNull()
    fireEvent.click(within(dialog2).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledWith('account-2', 'm1', 1))
  })

  it('閲覧のみ（staff）では選ぶ四角も一括バーも出さず、閲覧のみの帯を出す', async () => {
    fixture.role.value = verifiedStaffRole('staff')
    fixture.orders.mockResolvedValue(makeOrdersData([makeOrder('o1', 'DM-1001')]))

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText('まとめて受け付ける')).toBeNull()
    expect(document.querySelector('[data-read-only-notice]')).toBeTruthy()
    expect(screen.getByText(PERMISSION_LOCK_SUMMARY.feature)).toBeTruthy()
  })

  it('返事待ち中に店の照合ずれやタブ読込中が重なっても、行や詳細のボタンから二重に送れず、照合ずれ中は行の操作も止める', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let returnedStoreId = 'store-1'
    let cookingReloadGate: (() => void) | null = null
    const list = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
    ]
    fixture.orders.mockImplementation((_acc: string, query?: { tab?: string }) => {
      if (query?.tab === 'cooking' && cookingReloadGate === null) {
        return new Promise<DeliveryOrdersData>((resolve) => {
          cookingReloadGate = () => resolve({ ...makeOrdersData([], { id: returnedStoreId }), tab: 'cooking' })
        })
      }
      return Promise.resolve(makeOrdersData(list, { id: returnedStoreId }))
    })
    fixture.order.mockImplementation(async (_acc: string, id: string) => makeOrderDetail(makeOrder(id, id === 'o1' ? 'DM-1001' : 'DM-1002')))

    let releaseO1: () => void = () => {}
    fixture.accept.mockImplementation((_acc: string, id: string) => (
      id === 'o1'
        ? new Promise((resolve) => {
            releaseO1 = () => resolve({ success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
          })
        : Promise.resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    ))

    // 1. まとめ実行前でも、店の照合がずれている間は行の「受け付ける」ボタン自体が disabled になる。
    returnedStoreId = 'store-mismatch'
    window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new&id=o2')
    render(<DeliveryPage />)
    expect(await screen.findByLabelText('注文DM-1001を選ぶ')).toBeTruthy()
    expect(await screen.findByText('注文の詳細')).toBeTruthy()
    expect((screen.getByRole('button', { name: '注文DM-1001を受け付ける' }) as HTMLButtonElement).disabled).toBe(true)

    // 照合が正常に戻ったらまとめて受け付けを開始する（o1 が返事待ち）。
    returnedStoreId = 'store-1'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await waitFor(() => expect((screen.getByRole('button', { name: '注文DM-1001を受け付ける' }) as HTMLButtonElement).disabled).toBe(false))

    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const confirmDlg = (await screen.findAllByRole('dialog')).find((d) => d.textContent?.includes('まとめて受け付けますか'))!
    fireEvent.click(within(confirmDlg).getByRole('button', { name: '2件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    // 2. o1 の返事待ち中に 30秒の自動更新で店の照合がずれる（storeId が null になる）。
    returnedStoreId = 'store-mismatch'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    const rowAcceptO1 = screen.getByRole('button', { name: '注文DM-1001を受け付ける' }) as HTMLButtonElement
    const rowAcceptO2 = screen.getByRole('button', { name: '注文DM-1002を受け付ける' }) as HTMLButtonElement
    expect(rowAcceptO1.disabled).toBe(true)
    expect(rowAcceptO2.disabled).toBe(true)
    await act(async () => {
      rowAcceptO1.click()
      rowAcceptO2.click()
    })
    expect(fixture.accept).toHaveBeenCalledTimes(1)

    // 3. さらにタブ切り替えで一覧が再読込中（storeId が null かつ照合ずれでもない瞬間）に詳細窓（o2）の「受け付ける」を押しても、同じアカウントでまとめ実行中と判定して止める。
    returnedStoreId = 'store-1'
    await act(async () => {
      window.history.replaceState(null, '', '/restaurant-test/delivery?tab=cooking&id=o2')
    })
    const detailDlg = screen.getAllByRole('dialog').find((d) => d.textContent?.includes('注文の詳細'))!
    const detailAcceptO2 = within(detailDlg).getByRole('button', { name: '受け付ける' })
    fireEvent.click(detailAcceptO2)
    expect(await screen.findByText(/まとめて受け付けを実行中です/)).toBeTruthy()
    expect(fixture.accept).toHaveBeenCalledTimes(1)

    await act(async () => {
      cookingReloadGate?.()
      releaseO1()
    })
    expect(fixture.accept).toHaveBeenCalledTimes(1)
  })

  it('実行中にタブが調理中へ変わった時は、現在のタブの一覧だけを読み直して並べ、新着の注文で上書きしない', async () => {
    const newOrders = [
      makeOrder('o1', 'DM-1001', { status: 'new', statusLabel: '新着' }),
      makeOrder('o2', 'DM-1002', { status: 'new', statusLabel: '新着' }),
    ]
    const cookingOrders = [
      makeOrder('c1', 'DM-9001', { status: 'cooking', statusLabel: '調理中' }),
    ]
    fixture.orders.mockImplementation(async (_acc: string, query?: { tab?: string }) => (
      query?.tab === 'cooking'
        ? { ...makeOrdersData(cookingOrders), tab: 'cooking' }
        : makeOrdersData(newOrders)
    ))

    let resolveO1: () => void = () => {}
    fixture.accept.mockImplementation((_acc: string, id: string) => (
      id === 'o1'
        ? new Promise((resolve) => {
            resolveO1 = () => resolve({ success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
          })
        : Promise.resolve({ success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    ))

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '2件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    // 実行中に調理中タブへ移動すると DM-9001 が並ぶ。
    await act(async () => {
      window.history.replaceState(null, '', '/restaurant-test/delivery?tab=cooking')
    })
    expect(await screen.findByText('#DM-9001')).toBeTruthy()
    expect(screen.queryByText('#DM-1002')).toBeNull()

    // o1 が完了して中断後の読み直しが走っても、cooking タブを読み直すため DM-9001 が保たれ DM-1002 は並ばない。
    await act(async () => {
      resolveO1()
    })
    await waitFor(() => expect(screen.getByText(/まとめて受け付けの結果/)).toBeTruthy())
    expect(window.location.search).toBe('?tab=cooking')
    expect(screen.getByText('#DM-9001')).toBeTruthy()
    expect(screen.queryByText('#DM-1002')).toBeNull()
    expect(fixture.orders.mock.calls.at(-1)?.[1]).toEqual({ tab: 'cooking' })
  })

  it('結果の知らせは本人が閉じるまで残り、実行中に画面を離れたり別の店へ移ってから戻っても結果を確認できる', async () => {
    const three = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
      makeOrder('o3', 'DM-1003'),
    ]
    fixture.orders.mockImplementation(async (acc: string) => (
      acc === 'account-1'
        ? makeOrdersData(three, { id: 'store-1', name: '然-NEN- 本店' })
        : makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' })
    ))

    // 1. 実行中に画面を離れる（unmount）と duration: 0 の消えないトーストが出て、画面へ戻ると結果の帯も残っている。
    let rejectO1: (err: Error) => void = () => {}
    fixture.accept.mockImplementationOnce(() => new Promise((_, reject) => { rejectO1 = reject }))

    const firstMount = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '3件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    firstMount.unmount()
    await act(async () => {
      rejectO1(new Error(NETWORK_FAILURE_MESSAGE))
    })
    await waitFor(() => expect(toasts.length).toBe(1))
    expect(toasts[0]!.duration).toBe(0)
    expect(toasts[0]!.message).toContain('然-NEN- 本店')
    expect(toasts[0]!.message).toContain('受け付けたか確認できない注文 1件')
    expect(toasts[0]!.message).toContain('送っていない注文 2件')

    // 同じ店の画面へ戻ると、結果の帯が画面上に表示される。
    const secondMount = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    const restoredHeading = await screen.findByText(/まとめて受け付けの結果/)
    const restoredNotice = restoredHeading.closest('[data-design-node="uR9s8"]') as HTMLElement
    expect(within(restoredNotice).getByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()

    // 別の店（二号店）へ移ると本店の帯は出ず、本店へ戻るとまだ閉じていないので残っている。
    fixture.accountId.value = 'account-2'
    secondMount.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()
    expect(screen.queryByText(/まとめて受け付けの結果/)).toBeNull()

    fixture.accountId.value = 'account-1'
    secondMount.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    const noticeAgain = (await screen.findByText(/まとめて受け付けの結果/)).closest('[data-design-node="uR9s8"]') as HTMLElement
    expect(noticeAgain).toBeTruthy()

    // 本人が帯の閉じるボタンを押した後は、店を切り替えて戻っても二度と出ない。
    const closeBtn = within(noticeAgain).getByRole('button')
    fireEvent.click(closeBtn)
    await waitFor(() => expect(screen.queryByText(/まとめて受け付けの結果/)).toBeNull())

    fixture.accountId.value = 'account-2'
    secondMount.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()
    fixture.accountId.value = 'account-1'
    secondMount.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    expect(screen.queryByText(/まとめて受け付けの結果/)).toBeNull()
  })

  it('outcome とエラーコードで断られた失敗・送信中・結果不明を分け、断られた注文では残りを続け、送信中は断られたに入れず送り直さない', async () => {
    const four = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'RN-1002', { service: 'rocketnow', serviceLabel: 'ロケットナウ' }),
      makeOrder('o3', 'DM-1003'),
      makeOrder('o4', 'RN-1004', { service: 'rocketnow', serviceLabel: 'ロケットナウ' }),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(four))
    fixture.accept.mockImplementation(async (_acc: string, id: string) => {
      if (id === 'o1') {
        // 502 でもはっきり断られた失敗（delivery_rejected / outcome:'failed'）は残りを続ける
        throw new ApiError(502, 'API error: 502', 'delivery_rejected', { outcome: 'failed' })
      }
      if (id === 'o2') {
        // 503 delivery_rate_limited（outcome 未付与の旧応答でもコードで failed 判定）も残りを続ける
        throw new ApiError(503, 'API error: 503', 'delivery_rate_limited')
      }
      if (id === 'o3') {
        // 409 delivery_order_in_progress（outcome:'in_progress'）は断られたに入れず確認できない側へ入れ、送り直さず残りを続ける
        throw new ApiError(409, 'ほかの端末がこの注文を送っています。少し待ってから画面を開き直してください。', 'delivery_order_in_progress', { outcome: 'in_progress' })
      }
      return { success: true, order: { id, status: 'cooking', statusLabel: '調理中', updatedAt: null } }
    })

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '4件を受け付ける' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // o1・o2・o3 のどれも残りを止めないため、o4 まで 4件すべて1回ずつ試みられる。
    expect(fixture.accept).toHaveBeenCalledTimes(4)

    const notice = (await screen.findByText(/まとめて受け付けの結果/)).closest('[data-design-node="uR9s8"]') as HTMLElement
    expect(within(notice).getByText(/受け付け済み 1件/)).toBeTruthy()
    expect(within(notice).getByText(/受け付けられなかった注文 2件/)).toBeTruthy()
    expect(within(notice).getByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()
    expect(within(notice).getByText(/送っていない注文 0件/)).toBeTruthy()

    expect(within(notice).getByText(/受け付けられなかった注文 #DM-1001：サービス側で受け付けられませんでした/)).toBeTruthy()
    expect(within(notice).getByText(/受け付けられなかった注文 #RN-1002：サービス側の回数制限に達しました/)).toBeTruthy()
    expect(within(notice).getByText(/受け付けたか確認できない注文 #DM-1003：ほかの端末がこの注文を送信中です/)).toBeTruthy()
    expect(notice.textContent).not.toContain('API error:')
    // 選択は外れており自動再送されない。
    expect((screen.getByLabelText('注文DM-1003を選ぶ') as HTMLInputElement).checked).toBe(false)
  })

  it('完了後の読み直しが別の読み直しに追い越され、追い越した側が失敗した時も読み直し失敗を伝える', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const o1 = makeOrder('o1', 'DM-1001')
    let callCount = 0
    let resolveReload1: (data: DeliveryOrdersData) => void = () => {}
    fixture.orders.mockImplementation(() => {
      callCount += 1
      if (callCount === 1) return Promise.resolve(makeOrdersData([o1]))
      if (callCount === 2) {
        // 完了直後の loadOrders(true)：返る前に30秒自動更新（callCount=3）に追い越される
        return new Promise((resolve) => { resolveReload1 = resolve })
      }
      // 追い越した側が失敗する
      return Promise.reject(new Error(NETWORK_FAILURE_MESSAGE))
    })

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(callCount).toBe(2))

    // 30秒の自動更新が走って callCount=2 を追い越し、失敗する（古い callCount=2 が成功で返っても最新失敗を見逃さない）。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await act(async () => {
      resolveReload1(makeOrdersData([]))
    })

    expect(await screen.findByText(/一覧を最新の状態に読み直せませんでした/)).toBeTruthy()
  })

  it('確認できない注文の帯はモック状態に依らず保持され、別の注文を1件受け付けても本人が閉じるまで消えない', async () => {
    const list = [
      makeOrder('o1', 'DM-1001'),
      makeOrder('o2', 'DM-1002'),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(list))
    fixture.accept.mockImplementationOnce(async () => {
      throw new Error(NETWORK_FAILURE_MESSAGE)
    })

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '1件を受け付ける' }))

    expect(await screen.findByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()

    fixture.accept.mockClear()
    view.unmount()
    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()
    expect(await screen.findByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '注文DM-1002を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledWith('account-1', 'o2', 1))
    expect(await screen.findByText('注文を受け付けました。')).toBeTruthy()
    expect(screen.getByText(/受け付けたか確認できない注文 1件/)).toBeTruthy()
    expect(screen.getByText(/受け付けたか確認できない注文 #DM-1001/)).toBeTruthy()
  })

  it('キャンセル確認中に単発送信が走っている注文は二重にキャンセルを送らず、単発送信中の理由を返す', async () => {
    const o1 = makeOrder('o1', 'DM-1001')
    fixture.orders.mockResolvedValue(makeOrdersData([o1]))
    fixture.order.mockResolvedValue(makeOrderDetail(o1))
    let releaseAccept: () => void = () => {}
    fixture.accept.mockImplementation(() => new Promise((resolve) => {
      releaseAccept = () => resolve({ success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } })
    }))

    window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new&id=o1')
    render(<DeliveryPage />)
    const detail = await screen.findByRole('dialog', { name: /注文の詳細/ })
    fireEvent.click(within(detail).getByRole('button', { name: '注文をキャンセルする' }))

    const cancelDlg = await screen.findByRole('alertdialog', { name: 'この注文をキャンセルしますか？' })
    fireEvent.click(screen.getByRole('button', { name: '注文DM-1001を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))

    fireEvent.click(within(cancelDlg).getByRole('button', { name: 'キャンセルする' }))

    expect(fixture.cancel).not.toHaveBeenCalled()
    expect(within(cancelDlg).getByText('この注文を送信中です。終わってから操作してください。')).toBeTruthy()
    expect(within(cancelDlg).queryByText(/まとめて受け付けを実行中です/)).toBeNull()

    await act(async () => {
      releaseAccept()
    })
  })
})
