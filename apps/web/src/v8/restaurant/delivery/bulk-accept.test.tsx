// @vitest-environment happy-dom
import { PERMISSION_LOCK_SUMMARY } from '@/components/shared/permission-lock'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type { RestaurantStore } from '@/lib/restaurant-test-api'
import type {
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
  resumeIntake: vi.fn(),
  snapshot: vi.fn(),
  ubereatsConnection: vi.fn(),
  role: { value: 'owner' as string | null },
  accountId: { value: 'account-1' as string | null },
  accountLoading: { value: false },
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
    })
  })
}

beforeEach(() => {
  fixture.role.value = verifiedStaffRole('owner')
  fixture.accountId.value = 'account-1'
  fixture.accountLoading.value = false
  fixture.ubereatsConnection.mockResolvedValue({ connection: { status: 'connected', lastError: null } })
  fixture.snapshot.mockResolvedValue({
    success: true,
    data: { stores: [makeStore('store-1', 'account-1', '然-NEN- 本店'), makeStore('store-2', 'account-2', '然-NEN- 二号店')] },
  })
  fixture.accept.mockImplementation(async (_accountId: string, orderId: string) => ({
    success: true,
    order: { id: orderId, status: 'cooking', statusLabel: '調理中', updatedAt: null },
  }))
  window.history.replaceState(null, '', '/restaurant-test/delivery?tab=new')
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/')
})

describe('#43 デリバリー注文のまとめて受け付け', () => {
  it('見出しチェックは今のページの新着だけを選び、一括バーの「n件すべてを選択する」で全ページを選べ、帯の数と送る数が一致する', async () => {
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

    // そのまま押すと確認の窓が開き、まだ API は呼ばれない。対象は1ページ目の19件だけ。
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    expect(fixture.accept).not.toHaveBeenCalled()
    const firstDialog = await screen.findByRole('dialog')
    expect(within(firstDialog).getByText('19件の注文をまとめて受け付けますか？')).toBeTruthy()
    expect(within(firstDialog).getByText(/#DM-1001/)).toBeTruthy()
    expect(within(firstDialog).getByText(/#DM-1019/)).toBeTruthy()
    expect(within(firstDialog).queryByText(/#DM-1020/)).toBeNull()

    // いったん閉じ、「25件すべてを選択する」で全ページ分を選ぶと帯も確認窓も送る数も25件にそろう。
    fireEvent.click(within(firstDialog).getByRole('button', { name: 'キャンセル' }))
    fireEvent.click(screen.getByRole('button', { name: '25件すべてを選択する' }))
    expect(await screen.findByText('25件を選択中')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '25件すべてを選択する' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const allDialog = await screen.findByRole('dialog')
    expect(within(allDialog).getByText('25件の注文をまとめて受け付けますか？')).toBeTruthy()
    expect(within(allDialog).getByText(/#DM-1025/)).toBeTruthy()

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

    // 2ページ目へ移動したら1ページ目の選択は消える。
    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    expect(await screen.findByText('#DM-1021')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(/件を選択中/)).toBeNull())

    // 2ページ目で1件だけ選んで確定すると、その1件だけが送られる（1ページ目の DM-1001 は送られない）。
    fireEvent.click(screen.getByLabelText('注文DM-1021を選ぶ'))
    expect(screen.getByText('1件を選択中')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('1件の注文をまとめて受け付けますか？')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(1))
    expect(fixture.accept).toHaveBeenCalledWith('account-1', 'o21', 1)

    // 再選択後に店舗（アカウント）を切り替えたら選択を消す。
    fireEvent.click(screen.getByLabelText('注文DM-1022を選ぶ'))
    expect(screen.getByText('1件を選択中')).toBeTruthy()
    fixture.orders.mockResolvedValue(makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' }))
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-2001')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(/件を選択中/)).toBeNull())
  })

  it('選んだ時点の版（version）を保持し、読み直しで版が変わった注文は送らず変わったことを出す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const initial = [
      makeOrder('o1', 'DM-1001', { version: 1 }),
      makeOrder('o2', 'DM-1002', { version: 1 }),
      makeOrder('o3', 'RN-1003', { version: 4, service: 'rocketnow', serviceLabel: 'ロケットナウ' }),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(initial))

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    // o1(v1) と o2(v1) を選ぶ。
    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    fireEvent.click(screen.getByLabelText('注文DM-1002を選ぶ'))
    expect(screen.getByText('2件を選択中')).toBeTruthy()

    // 30秒後の自動読み直しで o2 の版が 1 -> 2 に上がる。
    const reloaded = [
      makeOrder('o1', 'DM-1001', { version: 1 }),
      makeOrder('o2', 'DM-1002', { version: 2, itemSummary: '特上天丼×2（変更後）' }),
      makeOrder('o3', 'RN-1003', { version: 4, service: 'rocketnow', serviceLabel: 'ロケットナウ' }),
    ]
    fixture.orders.mockResolvedValue(makeOrdersData(reloaded))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(await screen.findByText('特上天丼×2（変更後）')).toBeTruthy()

    // ここで「すべてを選択する」を押しても、既に選んでいた o2 の版(1)は新しい版(2)で上書きしない。
    fireEvent.click(screen.getByRole('button', { name: '3件すべてを選択する' }))
    expect(screen.getByText('3件を選択中')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '3件を受け付ける' }))

    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(2))
    expect(fixture.accept).toHaveBeenCalledWith('account-1', 'o1', 1)
    expect(fixture.accept).toHaveBeenCalledWith('account-1', 'o3', 4)
    expect(fixture.accept).not.toHaveBeenCalledWith('account-1', 'o2', expect.anything())

    // 変わった注文番号と理由が画面に残り、断った o2 の選択は外れてそのままでは再送できない。
    expect(await screen.findByText(/2件を受け付けました。1件は受け付けられませんでした。/)).toBeTruthy()
    expect(screen.getByText(/#DM-1002：選んだ後に注文の内容が変わりました/)).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(/件を選択中/)).toBeNull())
    const o2Checkbox = screen.getByLabelText('注文DM-1002を選ぶ') as HTMLInputElement
    expect(o2Checkbox.checked).toBe(false)
    expect(screen.queryByRole('button', { name: 'まとめて受け付ける' })).toBeNull()

    // 変更後の内容を確認してもう一度選び直すと、選び直した時点の版（version: 2）で送られる。
    fireEvent.click(o2Checkbox)
    expect(screen.getByText('1件を選択中')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const retryDialog = await screen.findByRole('dialog')
    fireEvent.click(within(retryDialog).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(3))
    expect(fixture.accept).toHaveBeenLastCalledWith('account-1', 'o2', 2)
  })

  it('確認の窓を出した時点の対象を固定し、開いている間に新着が増えても送らず、店が変わったら一切送らない', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fixture.orders.mockResolvedValue(makeOrdersData([
      makeOrder('o1', 'DM-1001', { version: 2 }),
      makeOrder('o2', 'DM-1002', { version: 1 }),
    ]))

    const view = render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    // o1 だけ選んで確認の窓を開く。
    fireEvent.click(screen.getByLabelText('注文DM-1001を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('1件の注文をまとめて受け付けますか？')).toBeTruthy()

    // 窓が開いている間に自動読み直しで新着 DM-1099 が増えても、窓の対象は o1 の1件のまま。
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

    // さらに窓が開いている間に店（アカウント）が変わったら窓を閉じ、新店舗の読み込み完了後も開かず1件も送らない。
    fixture.orders.mockResolvedValue(makeOrdersData([makeOrder('b1', 'DM-2001')], { id: 'store-2', name: '然-NEN- 二号店' }))
    fixture.accountId.value = 'account-2'
    view.rerender(<DeliveryPage />)

    expect(await screen.findByText('#DM-2001')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fixture.accept).not.toHaveBeenCalled()
  })

  it('一部だけ失敗した時は、どの注文がなぜ受け付けられなかったかを画面に残し、断った注文は選択を外して選び直した時の版を送る', async () => {
    const o1 = makeOrder('o1', 'DM-1001', { version: 1 })
    const o2 = makeOrder('o2', 'DM-1002', { version: 1 })
    const o3 = makeOrder('o3', 'RN-1003', { version: 1, service: 'rocketnow', serviceLabel: 'ロケットナウ' })
    let firstRunDone = false
    fixture.orders.mockImplementation(async () => makeOrdersData(
      firstRunDone
        ? [{ ...o2, version: 2 }, o3]
        : [o1, o2, o3],
    ))
    fixture.accept.mockImplementation(async (_accountId: string, orderId: string, expectedVersion?: number) => {
      if (orderId === 'o1') {
        firstRunDone = true
        return { success: true, order: { id: 'o1', status: 'cooking', statusLabel: '調理中', updatedAt: null } }
      }
      if (orderId === 'o2' && expectedVersion === 1) {
        throw new ApiError(409, '注文が変わりました。画面を開き直してください', 'STALE_ORDER')
      }
      if (orderId === 'o2' && expectedVersion === 2) {
        return { success: true, order: { id: 'o2', status: 'cooking', statusLabel: '調理中', updatedAt: null } }
      }
      throw new ApiError(502, 'API error: 502')
    })

    render(<DeliveryPage />)
    expect(await screen.findByText('#DM-1001')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('新着の注文をすべて選ぶ'))
    expect(screen.getByText('3件を選択中')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '3件を受け付ける' }))

    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(3))
    expect(await screen.findByText(/1件を受け付けました。2件は受け付けられませんでした。/)).toBeTruthy()
    expect(screen.getByText(/#DM-1002：注文が変わりました。画面を開き直してください/)).toBeTruthy()
    expect(screen.getByText(/#RN-1003：注文を受け付けられませんでした/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('API error: 502')

    // 断った注文（o2・o3）は選択を外す。人が選び直した時だけ新しい版（version: 2）を送る。
    await waitFor(() => expect(screen.queryByText(/件を選択中/)).toBeNull())
    expect((screen.getByLabelText('注文DM-1002を選ぶ') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText('注文RN-1003を選ぶ') as HTMLInputElement).checked).toBe(false)

    fireEvent.click(screen.getByLabelText('注文DM-1002を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const retryDialog = await screen.findByRole('dialog')
    fireEvent.click(within(retryDialog).getByRole('button', { name: '1件を受け付ける' }))
    await waitFor(() => expect(fixture.accept).toHaveBeenCalledTimes(4))
    expect(fixture.accept).toHaveBeenLastCalledWith('account-1', 'o2', 2)
  })

  it('違う名前の2店舗で、画面上の店舗選択と確認の窓の店舗名が常に一致し、ID不一致時は開かない', async () => {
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

    // 店舗1（渋谷店）：画面上の選択中の店舗名と確認の窓の「店舗」が同じ「見本 渋谷店」になる。
    fireEvent.click(screen.getByLabelText('注文DM-1101を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    const dialog1 = await screen.findByRole('dialog')
    expect(within(dialog1).getByText('見本 渋谷店')).toBeTruthy()
    expect(within(dialog1).queryByText('旧表記 本店')).toBeNull()
    expect(within(dialog1).queryByText('見本 表参道店')).toBeNull()
    expect(within(dialog1).queryByText('公式LINE 渋谷アカウント')).toBeNull()
    fireEvent.click(within(dialog1).getByRole('button', { name: 'キャンセル' }))

    // 店舗2（表参道店）へ切り替えると、画面上の店舗も確認の窓の「店舗」も「見本 表参道店」にそろう。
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

    // 万一、店舗選択側の店舗ID（store-omt）と注文一覧の店舗ID（store-mismatch）が食い違う場合は確認窓を開かない。
    fixture.orders.mockResolvedValueOnce(makeOrdersData([makeOrder('x1', 'DM-9999')], { id: 'store-mismatch', name: '別店舗' }))
    fixture.accountId.value = 'account-2'
    await act(async () => {
      window.history.replaceState(null, '', '/restaurant-test/delivery?tab=all')
    })
    view.rerender(<DeliveryPage />)
    expect(await screen.findByText('#DM-9999')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('注文DM-9999を選ぶ'))
    fireEvent.click(screen.getByRole('button', { name: 'まとめて受け付ける' }))
    expect(screen.queryByRole('dialog')).toBeNull()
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
})
