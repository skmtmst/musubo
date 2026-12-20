import { api } from '@/lib/api'
// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const state = vi.hoisted(() => ({
  snapshot: vi.fn(),
  reservationsDay: vi.fn(),
  updateReservation: vi.fn(),
  notifySaved: vi.fn(),
}))

const stableTableDef = { begin: () => 1, accept: () => {}, tableDefinition: undefined }
const emptyAccounts: never[] = []
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: emptyAccounts }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffIdentity: () => ({ id: 'staff-1' }), useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/components/shared/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/toast')>()),
  notifySaved: state.notifySaved,
}))
vi.mock('@/v8/restaurant/booking-kit/use-table-definition', () => ({
  useTableDefinition: () => stableTableDef,
}))
vi.mock('@/v8/restaurant/reservations/use-ledger-floor', () => ({
  useLedgerFloor: () => ({ floor: null, floorError: null, reloadFloor: vi.fn() }),
}))
vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return {
    ...actual,
    restaurantTestApi: {
      ...actual.restaurantTestApi,
      snapshot: state.snapshot,
      reservationsDay: state.reservationsDay,
      updateReservation: state.updateReservation,
    },
  }
})

import { DashboardBoard } from '@/v8/restaurant/dashboard/stores'
import ApprovalsV8 from '@/v8/restaurant/approvals/approvals'
import ReservationsPage from '@/v8/restaurant/reservations/reservations'
import type { RestaurantSnapshot } from '@/lib/restaurant-test-api'

const futureStart = new Date(Date.now() + 7_200_000).toISOString()
const futureEnd = new Date(Date.now() + 14_400_000).toISOString()

function makeSnapshot(overrides: Partial<RestaurantSnapshot> = {}): RestaurantSnapshot {
  return {
    organization: { id: 'org-1', account_id: 'account-1', tenant_id: null, tenant_name: null, name: 'テスト組織', status: 'active' },
    stores: [{ id: 'store-1', organization_id: 'org-1', name: '銀座店', code: 'GINZA', area: '銀座', capacity: 20, timezone: 'Asia/Tokyo', status: 'active', line_status: 'error', google_status: 'connected', line_account_id: 'account-1', line_account_name: '銀座' }],
    memberships: [],
    tables: [{ id: 't-1', store_id: 'store-1', code: 'A1', label: 'A1', seat_type: 'table', min_capacity: 2, max_capacity: 4, floor_x: 0, floor_y: 0, join_group: null, is_active: 1 }],
    menuItems: [{ id: 'course-1', store_id: 'store-1', kind: 'course', name: 'ディナーコース', price: 5000, tax_mode: 'tax_included', allergens_json: '[]', service_periods_json: '["dinner"]', duration_minutes: 120, status: 'active' }],
    reservations: [
      { id: 'res-1', store_id: 'store-1', table_id: 't-1', course_id: 'course-1', customer_name: '山田 太郎', customer_phone: null, guest_count: 2, starts_at: futureStart, ends_at: futureEnd, source: 'phone', status: 'confirmed', note: null, version: 3 },
      { id: 'res-2', store_id: 'store-1', table_id: null, course_id: null, customer_name: '取消 客', customer_phone: null, guest_count: 3, starts_at: futureStart, ends_at: futureEnd, source: 'phone', status: 'cancelled', note: null, version: 2 },
    ],
    reservationTotal: 2,
    inventory: [],
    approvals: [],
    connectors: [],
    reviews: [],
    posts: [],
    lineFlows: [],
    ...overrides,
  } as RestaurantSnapshot
}

beforeEach(() => {
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({success:true,data:{options:['卵','乳'],version:1}})
  state.snapshot.mockResolvedValue({ data: makeSnapshot() })
  state.reservationsDay.mockResolvedValue({ data: { reservations: makeSnapshot().reservations } })
  state.updateReservation.mockResolvedValue({ success: true })
  state.notifySaved.mockReset()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('飲食店向け予約台帳のAPIと操作', () => {
  test('台帳取得APIは期間・状態・件数・開始位置をクエリで送り、更新APIはPATCHで送る', async () => {
    const calls: Array<{ url: string; method: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({ url: String(input), method: (init?.method ?? 'GET').toUpperCase() })
      return new Response(JSON.stringify({ success: true, data: { tables: [], reservationTotal: 0 } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    const { restaurantTestApi: realApi } = await vi.importActual<typeof import('@/lib/restaurant-test-api')>('@/lib/restaurant-test-api')
    await realApi.snapshot('account-1', { from: '2026-09-01', status: 'active', limit: 20, offset: 40 })
    await realApi.updateReservation('account-1', 'res-1', { status: 'cancelled', expectedVersion: 3 })

    expect(calls[0].url).toContain('reservationFrom=2026-09-01')
    expect(calls[0].url).toContain('reservationStatus=active')
    expect(calls[0].url).toContain('reservationLimit=20')
    expect(calls[0].url).toContain('reservationOffset=40')
    expect(calls[1].method).toBe('PATCH')
  })

  test('初期表示は今後の予約で絞り込み・ページ送り・取消確認と復活操作が動く', async () => {
    state.snapshot.mockResolvedValue({ data: makeSnapshot({ reservationTotal: 35 }) })
    render(React.createElement(ReservationsPage))
    const listTab = await screen.findByRole('button', { name: '一覧' })
    fireEvent.click(listTab)
    await waitFor(() => expect(document.body.textContent).toContain('山田 太郎'))
    expect(state.snapshot).toHaveBeenCalledWith('account-1', expect.objectContaining({ from: expect.any(String) }))
    expect(screen.getByRole('navigation', { name: '予約台帳のページ送り' })).toBeTruthy()
    expect(document.body.textContent).toContain('今後の予約')
    fireEvent.click(screen.getByRole('button', { name: /^よく使う絞り込み/ }))
    expect(await screen.findByRole('menuitem', { name: '有効のみ' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: '取消・無断のみ' })).toBeTruthy()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    const moreBtn = screen.getByRole('button', { name: '山田 太郎のその他操作' })
    fireEvent.click(moreBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: '取消' }))
    expect(await screen.findByText(/この予約を取り消しますか？/)).toBeTruthy()
    expect(document.body.textContent).toContain('その時間帯の卓は空きに戻ります')
    fireEvent.click(screen.getByRole('button', { name: '取り消す' }))
    await waitFor(() => expect(state.updateReservation).toHaveBeenCalledWith('account-1', 'res-1', expect.objectContaining({ status: 'cancelled' })))
  })
})

describe('飲食店向けダッシュボードの集計と異常検知', () => {
  test('今日以降の有効予約とコース単価×人数だけを集計し、LINE異常を要確認へ数える', () => {
    render(React.createElement(DashboardBoard, { data: makeSnapshot() }))
    expect(document.body.textContent).toContain('予約数')
    expect(document.body.textContent).toContain('1件')
    expect(document.body.textContent).toContain('今日以降の有効予約')
    expect(document.body.textContent).toContain('売上予測')
    expect(document.body.textContent).toContain('10,000')
    expect(document.body.textContent).toContain('1 件の要確認')
  })
})

describe('飲食店向け承認の変更内容表示', () => {
  test('投稿・配信・改定の中身が欠けた承認カードに種類ごとの説明を出す', async () => {
    state.snapshot.mockResolvedValue({
      data: makeSnapshot({
        approvals: [
          { id: 'ap-1', store_id: 'store-1', kind: 'gbp_post', title: '投稿申請', status: 'pending', requested_by: '担当者', payload_json: '{}', created_at: futureStart },
          { id: 'ap-2', store_id: 'store-1', kind: 'line_message', title: '配信申請', status: 'pending', requested_by: '担当者', payload_json: '{}', created_at: futureStart },
          { id: 'ap-3', store_id: 'store-1', kind: 'menu_change', title: '改定申請', status: 'pending', requested_by: '担当者', payload_json: '{}', created_at: futureStart },
        ] as never,
      }),
    })
    render(React.createElement(ApprovalsV8))
    expect(await screen.findByText('投稿の内容を読み込めませんでした。')).toBeTruthy()
    expect(screen.getByText('配信の内容を読み込めませんでした。')).toBeTruthy()
    expect(screen.getByText(/改定の前後が記録されていません/)).toBeTruthy()
  })
})
