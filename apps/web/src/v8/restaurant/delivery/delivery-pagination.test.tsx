// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
    cleanup()
    vi.clearAllMocks()
    at('/')
  })

  it('200件を超える新着注文があるときは続きも取得し、後ろのページで最古の注文を表示する', async () => {
    const firstBatch = Array.from({ length: 200 }, (_, index) =>
      order(`o-${index + 1}`, `UE-${String(index + 1).padStart(4, '0')}`),
    )
    const secondBatch = [order('o-201', 'UE-OLD-201')]
    fixture.orders
      .mockResolvedValueOnce({
        ...ordersData(firstBatch),
        tabCounts: { all: 201, new: 201, cooking: 0, handed_over: 0 },
        hasMore: true,
      })
      .mockResolvedValueOnce({
        ...ordersData(secondBatch),
        tabCounts: { all: 201, new: 201, cooking: 0, handed_over: 0 },
        hasMore: false,
      })
    render(<DeliveryPage />)
    await screen.findByText('#UE-0001')
    await waitFor(() => expect(fixture.orders).toHaveBeenNthCalledWith(2, 'account-1', { tab: 'new', offset: 200 }))
    fireEvent.click(screen.getByRole('button', { name: '11ページ目へ' }))
    expect(await screen.findByText('#UE-OLD-201')).toBeTruthy()
  })

  it('200件を超える注文履歴があるときは続きも取得し、後ろのページまでたどれる', async () => {
    const firstBatch = Array.from({ length: 200 }, (_, index) => ({
      id: `h-${index + 1}`,
      service: 'ubereats' as const,
      serviceLabel: 'Uber Eats',
      orderNumber: `H-${String(index + 1).padStart(4, '0')}`,
      status: 'handed_over' as const,
      statusLabel: '受け渡し済み',
      totalAmount: 1500,
      itemCount: 1,
      itemSummary: '弁当×1',
      cancelReasonCode: null,
      receivedAt: '2026-10-09T03:00:00.000Z',
      handedOverAt: '2026-10-09T03:20:00.000Z',
    }))
    const secondBatch = [
      {
        ...firstBatch[0],
        id: 'h-201',
        orderNumber: 'H-OLD-201',
      },
    ]
    fixture.history
      .mockResolvedValueOnce({
        success: true,
        range: { from: '2026-10-09', to: '2026-10-09' },
        filter: { service: null, status: null },
        totals: { count: 201, amount: 301_500, canceledCount: 0, byService: [] },
        hasMore: true,
        orders: firstBatch,
      })
      .mockResolvedValueOnce({
        success: true,
        range: { from: '2026-10-09', to: '2026-10-09' },
        filter: { service: null, status: null },
        totals: { count: 201, amount: 301_500, canceledCount: 0, byService: [] },
        hasMore: false,
        orders: secondBatch,
      })
    at('/restaurant-test/delivery?view=history')
    render(<DeliveryPage />)
    await screen.findByText('#H-0001')
    await waitFor(() =>
      expect(fixture.history).toHaveBeenNthCalledWith(
        2,
        'account-1',
        expect.objectContaining({ offset: 200 }),
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: '11ページ目へ' }))
    expect(await screen.findByText('#H-OLD-201')).toBeTruthy()
  })
})
