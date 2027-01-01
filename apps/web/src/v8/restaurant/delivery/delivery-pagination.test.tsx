// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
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
    setSelectedAccountId: vi.fn(),
    accounts: [],
    loading: false,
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
    version: 1,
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

function ordersData(orders: DeliveryOrderSummary[]): DeliveryOrdersData {
  return {
    success: true,
    store: { id: 'store-1', name: '見本 本店' },
    services: [
      serviceState('ubereats', 'Uber Eats'),
      serviceState('demaecan', '出前館'),
      serviceState('rocketnow', 'ロケットナウ'),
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
    tabCounts: { all: orders.length, new: orders.length, cooking: 0, handed_over: 0 },
    orders,
  }
}

function store(): RestaurantStore {
  return {
    id: 'store-1',
    organization_id: 'org-1',
    name: '見本 本店',
    code: 'SAMPLE01',
    area: null,
    capacity: 20,
    timezone: 'Asia/Tokyo',
    status: 'active',
    line_status: 'connected',
    google_status: 'connected',
    line_account_id: 'account-1',
    line_account_name: '見本 本店',
  }
}

function at(url: string) {
  window.history.replaceState(null, '', url)
}

describe('デリバリー受注と注文履歴の200件超ページ取得', () => {
  beforeEach(() => {
    fixture.role.value = verifiedStaffRole('owner')
    fixture.accountId.value = 'account-1'
    fixture.ubereatsConnection.mockResolvedValue({ connection: { status: 'connected', lastError: null } })
    fixture.snapshot.mockResolvedValue({ success: true, data: { stores: [store()] } })
    at('/restaurant-test/delivery?tab=new')
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    vi.clearAllMocks()
    at('/')
  })

  it('大量（5,001件）の注文があっても初回と30秒自動更新は見ている1ページ分だけを1回ずつ要求し、全ページをかき集めない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T03:05:00.000Z'))
    const all = Array.from({ length: 5001 }, (_, index) =>
      order(`o-${index + 1}`, `UE-${String(index + 1).padStart(4, '0')}`),
    )
    fixture.orders.mockImplementation(async (_account, params) => {
      const limit = params?.limit ?? 20
      const offset = params?.offset ?? 0
      const slice = all.slice(offset, offset + limit)
      return {
        ...ordersData(slice),
        total: all.length,
        limit,
        offset,
        page: Math.floor(offset / limit) + 1,
        tabCounts: { all: all.length, new: all.length, cooking: 0, handed_over: 0 },
        hasMore: offset + slice.length < all.length,
      }
    })

    render(<DeliveryPage />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText('#UE-0001')).toBeTruthy()
    expect(screen.getByText('5001件中 1〜20件を表示')).toBeTruthy()
    // 初回は orders 1回＋snapshot 1回（計2要求）のみ。25回の連続取得は行わない
    expect(fixture.orders).toHaveBeenCalledTimes(1)
    expect(fixture.snapshot).toHaveBeenCalledTimes(1)

    // 2ページ目へ移動すると offset=20 の1要求だけが増える
    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText('#UE-0021')).toBeTruthy()
    expect(screen.getByText('5001件中 21〜40件を表示')).toBeTruthy()
    expect(fixture.orders).toHaveBeenCalledTimes(2)
    expect(fixture.orders).toHaveBeenLastCalledWith('account-1', { tab: 'new', offset: 20 })

    // 30秒の自動読み直しも、見ている2ページ目（offset=20）の1要求＋snapshot 1要求だけ
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(fixture.orders).toHaveBeenCalledTimes(3)
    expect(fixture.snapshot).toHaveBeenCalledTimes(3)
    expect(fixture.orders).toHaveBeenLastCalledWith('account-1', { tab: 'new', offset: 20 })
  })

  it('ページをまたぐ間に別端末で注文が増減しても30秒以内に正しい並びへ戻り、未受付が残っているのに見えない状態を作らない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-09T03:05:00.000Z'))
    let liveOrders = Array.from({ length: 21 }, (_, index) =>
      order(`r-${index + 1}`, `REVIEW-${String(index + 1).padStart(4, '0')}`),
    )
    fixture.orders.mockImplementation(async (_account, params) => {
      const limit = params?.limit ?? 20
      const rawOffset = params?.offset ?? 0
      const total = liveOrders.length
      const effectiveOffset =
        total > 0 && rawOffset >= total
          ? Math.floor((total - 1) / limit) * limit
          : total === 0
            ? 0
            : rawOffset
      const slice = liveOrders.slice(effectiveOffset, effectiveOffset + limit)
      return {
        ...ordersData(slice),
        total,
        limit,
        offset: effectiveOffset,
        page: Math.floor(effectiveOffset / limit) + 1,
        tabCounts: { all: total, new: total, cooking: 0, handed_over: 0 },
        hasMore: effectiveOffset + slice.length < total,
      }
    })

    render(<DeliveryPage />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText('#REVIEW-0001')).toBeTruthy()

    // 2ページ目（21件目 #REVIEW-0021）を開く
    fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText('#REVIEW-0021')).toBeTruthy()

    // 別端末で先頭2件が受け付け済みになり、新着が19件（1ページ分）へ減る
    liveOrders = liveOrders.slice(2)

    // 30秒以内の自動読み直しで、空の2ページ目に留まらず自動的に1ページ目の残り19件（#REVIEW-0003〜#REVIEW-0021）へ戻る
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(screen.getByText('#REVIEW-0003')).toBeTruthy()
    expect(screen.getByText('#REVIEW-0021')).toBeTruthy()
    expect(screen.getByText('19件中 1〜19件を表示')).toBeTruthy()
    expect(fixture.orders).toHaveBeenCalledTimes(3)
    expect(fixture.snapshot).toHaveBeenCalledTimes(3)
  })

  it('30秒の自動読み直しが失敗したときは「最新にできませんでした。◯時◯分の内容です」を表示し、回復したら消す', async () => {
    vi.useFakeTimers()
    // UTC 03:05 は日本時間 12時5分
    vi.setSystemTime(new Date('2026-10-09T03:05:00.000Z'))
    fixture.orders.mockResolvedValueOnce({
      ...ordersData([order('o-1', 'UE-0001')]),
      total: 1,
      limit: 20,
      offset: 0,
      page: 1,
    })

    render(<DeliveryPage />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.getByText('#UE-0001')).toBeTruthy()
    expect(screen.queryByText(/最新にできませんでした/)).toBeNull()

    // 30秒後の自動更新が通信失敗
    fixture.orders.mockRejectedValueOnce(new Error('network error'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(screen.getByText('最新にできませんでした。12時5分の内容です')).toBeTruthy()
    // 前回の一覧は消さずに残す
    expect(screen.getByText('#UE-0001')).toBeTruthy()

    // 次の30秒更新が成功すると警告帯が消える
    fixture.orders.mockResolvedValueOnce({
      ...ordersData([order('o-1', 'UE-0001'), order('o-2', 'UE-0002')]),
      total: 2,
      limit: 20,
      offset: 0,
      page: 1,
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(screen.queryByText(/最新にできませんでした/)).toBeNull()
    expect(screen.getByText('#UE-0002')).toBeTruthy()
  })

  it('200件を超える注文履歴も見ているページだけをサーバーから読み、総数から件数とページ数を出す', async () => {
    const allHistory = Array.from({ length: 205 }, (_, index) => ({
      id: `h-${index + 1}`,
      service: 'ubereats' as const,
      serviceLabel: 'Uber Eats',
      orderNumber: index === 204 ? 'H-OLD-205' : `H-${String(index + 1).padStart(4, '0')}`,
      status: 'handed_over' as const,
      statusLabel: '受け渡し済み',
      totalAmount: 1500,
      itemCount: 1,
      itemSummary: '弁当×1',
      cancelReasonCode: null,
      receivedAt: '2026-10-09T03:00:00.000Z',
      handedOverAt: '2026-10-09T03:20:00.000Z',
    }))
    fixture.history.mockImplementation(async (_account, params) => {
      const limit = params?.limit ?? 20
      const offset = params?.offset ?? 0
      const slice = allHistory.slice(offset, offset + limit)
      return {
        success: true,
        range: { from: '2026-10-09', to: '2026-10-09' },
        filter: { service: null, status: null },
        totals: { count: 205, amount: 307_500, canceledCount: 0, byService: [] },
        total: 205,
        limit,
        offset,
        page: Math.floor(offset / limit) + 1,
        hasMore: offset + slice.length < 205,
        orders: slice,
      }
    })
    at('/restaurant-test/delivery?view=history')
    render(<DeliveryPage />)
    expect(await screen.findByText('#H-0001')).toBeTruthy()
    expect(fixture.history).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '11ページ目へ' }))
    expect(await screen.findByText('#H-OLD-205')).toBeTruthy()
    expect(fixture.history).toHaveBeenCalledTimes(2)
    expect(fixture.history).toHaveBeenLastCalledWith(
      'account-1',
      expect.objectContaining({ offset: 200 }),
    )
  })
})
