// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  STORE_DEVICE_IDLE_LOCK_MS,
  STORE_DEVICE_PERMISSION_KEY,
  seatBoardEntry,
  type RestaurantFloor,
  type StaffMember,
} from '@line-crm/shared'
import StoreDeviceShell from '@/components/layout/store-device-shell'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { StoreDeviceChromeProvider } from '@/components/shell/store-device-chrome'
import { api } from '@/lib/api'
import { ApiError } from '@/lib/api/transport/errors'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import {
  restaurantTestApi,
  type RestaurantMenuItem,
  type RestaurantReservation,
  type RestaurantSnapshot,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import {
  clearStoreDeviceOperatorAndLock,
  setStoreDeviceOperator,
  setStoreDeviceSessionStartedAtForTest,
} from '@/lib/store-device-operator-state'
import ReservationsPage from './reservations'

let mockPathname = '/restaurant-test/reservations'
const mockPush = vi.fn()
const mockReplace = vi.fn()
const mockLogout = vi.fn(async () => undefined)

vi.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useSearchParams: () => new URLSearchParams(''),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-shibuya',
    accounts: [{ id: 'account-shibuya', name: '見本 渋谷店' }],
    loading: false,
    error: null,
    refreshing: false,
    setSelectedAccountId: vi.fn(),
    refreshAccounts: vi.fn(),
  }),
}))

vi.mock('@/lib/logout', () => ({
  logoutAndGoToLogin: (...args: unknown[]) => mockLogout(...args),
}))

vi.mock('@/components/shared/use-side-rail', () => ({
  useSideRail: () => false,
}))

const sampleTables: RestaurantTable[] = [
  {
    id: 'table-t3',
    store_id: 'store-shibuya',
    code: 'T3',
    label: '窓側4人卓',
    seat_type: 'table',
    min_capacity: 2,
    max_capacity: 4,
    floor_x: 120,
    floor_y: 110,
    width: 84,
    height: 64,
    shape: 'rectangle',
    join_group: null,
    is_active: 1,
  },
  {
    id: 'table-t4',
    store_id: 'store-shibuya',
    code: 'T4',
    label: '4人卓',
    seat_type: 'table',
    min_capacity: 2,
    max_capacity: 4,
    floor_x: 240,
    floor_y: 110,
    width: 84,
    height: 64,
    shape: 'rectangle',
    join_group: null,
    is_active: 1,
  },
]

const sampleFloor: RestaurantFloor = {
  id: 'floor-1',
  storeId: 'store-shibuya',
  name: '1階',
  width: 660,
  height: 420,
  version: 1,
  outline: [
    { x: 0, y: 0 },
    { x: 660, y: 0 },
    { x: 660, y: 420 },
    { x: 0, y: 420 },
  ],
  fixtures: [],
  tables: sampleTables.map((table) => ({
    id: table.id,
    x: table.floor_x,
    y: table.floor_y,
    width: table.width ?? 80,
    height: table.height ?? 64,
    rotation: 0,
    shape: table.shape ?? 'rectangle',
    joinGroup: table.join_group,
    minCapacity: table.min_capacity,
    maxCapacity: table.max_capacity,
  })),
}

vi.mock('./use-ledger-floor', () => ({
  useLedgerFloor: () => ({
    floor: sampleFloor,
    floors: [sampleFloor],
    error: null,
    reload: vi.fn(),
  }),
}))

const sampleCourses: RestaurantMenuItem[] = [
  {
    id: 'course-1',
    store_id: 'store-shibuya',
    kind: 'course',
    name: '季節のコース',
    confirmation_revision: 1,
    allergens_json: '[]',
    service_periods_json: '["dinner"]',
    duration_minutes: 120,
    status: 'active',
  } as unknown as RestaurantMenuItem,
]

function makeStaffIdentity(): StaffMember {
  return {
    id: 'staff-device-1',
    tenantId: 'tenant-1',
    name: '店舗端末',
    email: null,
    role: 'staff',
    readOnly: false,
    isActive: true,
    permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    permissionViewKeys: ['/restaurant-test/tables'],
    notificationPreferences: {},
    inviteStatus: 'active',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    assignedLineAccountId: 'account-shibuya',
    canAccessDescendantAccounts: false,
    accountScope: 'accounts',
    scopedLineAccountIds: ['account-shibuya'],
  }
}

function makeReservation(overrides: Partial<RestaurantReservation> = {}): RestaurantReservation {
  return {
    id: 'res-t3',
    store_id: 'store-shibuya',
    store_name: '見本 渋谷店',
    source: 'line',
    entry_point: null,
    external_id: 'ext-t3',
    customer_name: '高橋 健一',
    customer_phone: '***-****-1234',
    line_uid: 'U-takahashi',
    guest_count: 3,
    starts_at: '2026-10-01T08:30:00.000Z',
    ends_at: '2026-10-01T10:30:00.000Z',
    table_id: 'table-t3',
    table_label: 'T3 窓側4人卓',
    course_id: 'course-1',
    course_name: '季節のコース',
    status: 'visited',
    arrived_at: '2026-10-01T08:32:00.000Z',
    departed_at: null,
    allergy_note: null,
    allergies: [{ kind: 'option', value: 'なし' }],
    friend_allergy: null,
    friend_allergy_status: 'none',
    note: null,
    staff_memo: null,
    customer_version: 2,
    confirmation_revision: 2,
    sync_direction: 'inbound_only',
    ...overrides,
  }
}

function makeSnapshot(reservations: RestaurantReservation[]): RestaurantSnapshot {
  return {
    organization: {
      id: 'org-1',
      name: '見本グループ',
      code: 'mihon',
      plan: 'standard',
      timezone: 'Asia/Tokyo',
    },
    stores: [
      {
        id: 'store-shibuya',
        organization_id: 'org-1',
        line_account_id: 'account-shibuya',
        code: 'shibuya',
        name: '見本 渋谷店',
        area: '渋谷',
        timezone: 'Asia/Tokyo',
        capacity: 24,
        status: 'active',
      },
    ],
    tables: sampleTables,
    menuItems: sampleCourses,
    reservations,
    reservationTotal: reservations.length,
    approvals: [],
    memberships: [],
    inventory: [],
    gbpPosts: [],
    reviews: [],
    lineFlows: [],
  } as unknown as RestaurantSnapshot
}

function setOnlineState(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  })
}

function renderStoreDeviceReservations(props: { idleTimeoutMs?: number } = {}) {
  return render(
    <StoreDeviceChromeProvider>
      <StoreDeviceShell idleTimeoutMs={props.idleTimeoutMs ?? STORE_DEVICE_IDLE_LOCK_MS}>
        <ReservationsPage initialDate="2026-10-01" />
      </StoreDeviceShell>
      <ToastHost />
    </StoreDeviceChromeProvider>,
  )
}

function setupDefaultApis(initialRows: RestaurantReservation[]) {
  let serverRows = initialRows.map((r) => ({ ...r }))
  vi.spyOn(restaurantTestApi, 'snapshot').mockImplementation(async () => ({
    success: true,
    data: makeSnapshot(serverRows),
  }))
  vi.spyOn(restaurantTestApi, 'reservationsLedger').mockImplementation(async () => ({
    success: true,
    data: makeSnapshot(serverRows),
  }))
  const daySpy = vi
    .spyOn(restaurantTestApi, 'reservationsDay')
    .mockImplementation(async (_accountId, _storeId, ymd) => ({
      success: true,
      data: {
        reservations: ymd === '2026-10-01' ? serverRows.map((r) => ({ ...r })) : [],
        closures: [],
        hours: [
          {
            weekday: 4,
            isClosed: false,
            periods: [{ opensAt: '17:00', closesAt: '23:00' }],
          },
        ],
      } as never,
    }))
  vi.spyOn(restaurantTestApi, 'openingHours').mockResolvedValue({
    success: true,
    data: {
      hours: [
        {
          weekday: 4,
          periods: [{ opensAt: '17:00', closesAt: '23:00' }],
        },
      ],
      googleStatus: 'disconnected',
    } as never,
  })
  vi.spyOn(restaurantTestApi, 'customerHistory').mockResolvedValue({
    success: true,
    data: { visitCount: 2, visits: [] } as never,
  })
  const entrySpy = vi
    .spyOn(restaurantTestApi, 'reservationEntry')
    .mockImplementation(async (_accountId, id) => {
      const target = serverRows.find((r) => r.id === id)
      if (!target) throw new ApiError(404, 'not_found')
      return {
        success: true,
        data: {
          reservation: seatBoardEntry(target as unknown as Record<string, unknown>),
        },
      }
    })
  return {
    getServerRows: () => serverRows,
    setServerRows: (next: RestaurantReservation[]) => {
      serverRows = next.map((r) => ({ ...r }))
    },
    daySpy,
    entrySpy,
  }
}

beforeEach(() => {
  mockPathname = '/restaurant-test/reservations'
  mockPush.mockReset()
  mockReplace.mockReset()
  mockLogout.mockClear()
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearApiReadCache()
  clearToastsForTest()
  clearStoreDeviceOperatorAndLock()
  setOnlineState(true)
  window.localStorage.setItem('lh_staff_role', 'staff')
  window.localStorage.setItem(
    'lh_staff_permissions',
    JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
  )
  window.localStorage.setItem('lh_staff_view_permissions', JSON.stringify(['/restaurant-test/tables']))
  forgetStaffIdentity()
  const identity = makeStaffIdentity()
  rememberStaffIdentity(identity)
  vi.spyOn(api.staff, 'me').mockResolvedValue({ success: true, data: identity })
  setStoreDeviceOperator({ id: 'staff-takahashi', name: '高橋', storeId: 'store-shibuya' })
})

afterEach(() => {
  cleanup()
  clearToastsForTest()
  clearApiReadCache()
  clearStoreDeviceOperatorAndLock()
  forgetStaffIdentity()
  setOnlineState(true)
  delete document.documentElement.dataset.storeDevice
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('店舗端末の「元に戻す」と版競合・二重押し防止', () => {
  it('成功応答後にだけ「元に戻す」を出し、二重押しや⌘Zの同時入力でも1回だけ戻す。取消や無断には出さない', async () => {
    const seatedRow = makeReservation({ id: 'res-t3', customer_name: '高橋 健一', status: 'visited' })
    const confirmedRow = makeReservation({
      id: 'res-t4',
      table_id: 'table-t4',
      table_label: 'T4 4人卓',
      customer_name: '鈴木 花子',
      status: 'confirmed',
      arrived_at: null,
      starts_at: '2026-10-01T10:00:00.000Z',
      ends_at: '2026-10-01T12:00:00.000Z',
    })
    const harness = setupDefaultApis([seatedRow, confirmedRow])

    let resolveDepart!: (value: unknown) => void
    const attendanceSpy = vi
      .spyOn(restaurantTestApi, 'attendance')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDepart = resolve
          }) as ReturnType<typeof restaurantTestApi.attendance>,
      )
      .mockImplementation(async (_accountId, id, body) => {
        const nextRows = harness.getServerRows().map((r) =>
          r.id === id
            ? {
                ...r,
                status: body.action === 'undo_departure' ? 'visited' : body.action === 'no_show' ? 'no_show' : r.status,
                departed_at: body.action === 'undo_departure' ? null : r.departed_at,
                customer_version: (r.customer_version ?? 1) + 1,
              }
            : r,
        )
        harness.setServerRows(nextRows)
        const updated = nextRows.find((r) => r.id === id)!
        return {
          success: true,
          data: {
            stamp: { status: 'skipped', count: 0 },
            status: updated.status,
            customer_version: updated.customer_version,
            departed_at: updated.departed_at ?? null,
            arrived_at: updated.arrived_at ?? null,
          },
        }
      })
    const updateSpy = vi.spyOn(restaurantTestApi, 'updateReservation').mockResolvedValue({
      success: true,
      data: {},
    } as never)

    renderStoreDeviceReservations()

    const card = await screen.findByRole('button', { name: /高橋 健一 3名/ })
    fireEvent.click(card)

    const departBtn = await screen.findByRole('button', { name: '空席にする' })
    fireEvent.click(departBtn)

    // サーバー応答の待機中は「元に戻す」を出さない
    expect(screen.queryByRole('button', { name: '元に戻す' })).toBeNull()
    expect(screen.queryByText('T3 を空席にしました')).toBeNull()

    // 成功応答が到着すると「T3 を空席にしました」＋「元に戻す」が出る
    harness.setServerRows([
      { ...seatedRow, status: 'completed', departed_at: '2026-10-01T10:15:00.000Z', customer_version: 3 },
      confirmedRow,
    ])
    await act(async () => {
      resolveDepart({
        success: true,
        data: {
          stamp: { status: 'skipped', count: 0 },
          status: 'completed',
          customer_version: 3,
          departed_at: '2026-10-01T10:15:00.000Z',
          arrived_at: seatedRow.arrived_at,
        },
      })
    })

    expect(await screen.findByText('T3 を空席にしました')).toBeTruthy()
    const undoBtn = screen.getByRole('button', { name: '元に戻す' })

    // 二重クリック＋⌘Z を連続発火しても undo_departure は1回しか送られない
    fireEvent.click(undoBtn)
    fireEvent.click(undoBtn)
    fireEvent.keyDown(window, { key: 'z', metaKey: true })

    await waitFor(() => expect(attendanceSpy).toHaveBeenCalledTimes(2))
    expect(harness.entrySpy).toHaveBeenCalledTimes(1)
    expect(attendanceSpy.mock.calls[1]?.[1]).toBe('res-t3')
    expect(attendanceSpy.mock.calls[1]?.[2]).toMatchObject({
      action: 'undo_departure',
      expectedVersion: 3,
    })

    await waitFor(() => expect(screen.getByText('元に戻しました。')).toBeTruthy())
    clearToastsForTest()

    // 取消や無断キャンセルには「元に戻す」を付けない
    const secondCard = await screen.findByRole('button', { name: /鈴木 花子 3名/ })
    fireEvent.click(secondCard)
    const cancelMenuBtn = await screen.findByRole('button', { name: /取消・無断/ })
    fireEvent.click(cancelMenuBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: '予約を取り消す' }))

    const confirmCancelBtn = await screen.findByRole('button', { name: '取り消す' })
    fireEvent.click(confirmCancelBtn)
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('button', { name: '元に戻す' })).toBeNull()
  })

  it('戻す前に別の人が予約を変更していたら（版の競合）、戻さずに最新を表示して知らせる', async () => {
    const seatedRow = makeReservation({ id: 'res-t3', customer_name: '高橋 健一', customer_version: 2 })
    const harness = setupDefaultApis([seatedRow])

    const attendanceSpy = vi.spyOn(restaurantTestApi, 'attendance').mockImplementation(async () => {
      const departedRow: RestaurantReservation = {
        ...seatedRow,
        status: 'completed',
        departed_at: '2026-10-01T10:15:00.000Z',
        customer_version: 3,
      }
      harness.setServerRows([departedRow])
      return {
        success: true,
        data: {
          stamp: { status: 'skipped', count: 0 },
          status: 'completed',
          customer_version: 3,
          departed_at: departedRow.departed_at,
          arrived_at: seatedRow.arrived_at,
        },
      }
    })

    renderStoreDeviceReservations()

    fireEvent.click(await screen.findByRole('button', { name: /高橋 健一 3名/ }))
    fireEvent.click(await screen.findByRole('button', { name: '空席にする' }))

    const undoBtn = await screen.findByRole('button', { name: '元に戻す' })

    // 別の担当者が PC からこの予約を編集し、版が 3 → 4 に進んだ状態を再現
    harness.setServerRows([
      {
        ...seatedRow,
        customer_name: '高橋 変更後',
        guest_count: 4,
        status: 'completed',
        departed_at: '2026-10-01T10:15:00.000Z',
        customer_version: 4,
      },
    ])

    fireEvent.click(undoBtn)

    await waitFor(() =>
      expect(
        screen.getByText(
          'ほかの操作でこの予約が変更されたため、元に戻せませんでした。最新の予約表を表示しています。',
        ),
      ).toBeTruthy(),
    )
    // 事前の版検査で競合を検知したため、undo_departure の書き込みは一度も送らない
    expect(attendanceSpy).toHaveBeenCalledTimes(1)
    // 盤は最新の予約（高橋 変更後・4名）に更新されている
    expect(await screen.findByRole('button', { name: /高橋 変更後 4名/ })).toBeTruthy()
  })

  it('版検査の直後に競合してサーバーが 409 version_conflict を返した時も、最新を読み直して競合を知らせる', async () => {
    const seatedRow = makeReservation({ id: 'res-t3', customer_name: '高橋 健一', customer_version: 2 })
    const harness = setupDefaultApis([seatedRow])

    const attendanceSpy = vi
      .spyOn(restaurantTestApi, 'attendance')
      .mockImplementationOnce(async () => {
        const departedRow: RestaurantReservation = {
          ...seatedRow,
          status: 'completed',
          departed_at: '2026-10-01T10:15:00.000Z',
          customer_version: 3,
        }
        harness.setServerRows([departedRow])
        return {
          success: true,
          data: {
            stamp: { status: 'skipped', count: 0 },
            status: 'completed',
            customer_version: 3,
            departed_at: departedRow.departed_at,
            arrived_at: seatedRow.arrived_at,
          },
        }
      })
      .mockImplementationOnce(async () => {
        harness.setServerRows([
          {
            ...seatedRow,
            customer_name: '高橋 同時変更',
            guest_count: 2,
            status: 'completed',
            departed_at: '2026-10-01T10:15:00.000Z',
            customer_version: 4,
          },
        ])
        throw new ApiError(409, '版が競合しました', 'version_conflict')
      })

    renderStoreDeviceReservations()

    fireEvent.click(await screen.findByRole('button', { name: /高橋 健一 3名/ }))
    fireEvent.click(await screen.findByRole('button', { name: '空席にする' }))

    const undoBtn = await screen.findByRole('button', { name: '元に戻す' })
    fireEvent.click(undoBtn)

    await waitFor(() => expect(attendanceSpy).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(
        screen.getByText(
          'ほかの操作でこの予約が変更されたため、元に戻せませんでした。最新の予約表を表示しています。',
        ),
      ).toBeTruthy(),
    )
    expect(await screen.findByRole('button', { name: /高橋 同時変更 2名/ })).toBeTruthy()
  })
})

describe('店舗端末の通信断・切れた瞬間の確かめ・再接続・ロックとの重なり', () => {
  it('押した瞬間に通信が切れたら成功とも失敗とも言わず「確かめています」を出し、自動再送せず、復帰時に最新を読んで反映済みを知らせる', async () => {
    const seatedRow = makeReservation({ id: 'res-t3', customer_name: '高橋 健一', customer_version: 2 })
    const harness = setupDefaultApis([seatedRow])

    const attendanceSpy = vi
      .spyOn(restaurantTestApi, 'attendance')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))

    renderStoreDeviceReservations()

    fireEvent.click(await screen.findByRole('button', { name: /高橋 健一 3名/ }))
    fireEvent.click(await screen.findByRole('button', { name: '空席にする' }))

    // 成功とも失敗とも言わず「確かめています」帯に切り替わる
    const banner = await screen.findByRole('alert')
    expect(banner.getAttribute('data-store-device-offline-banner')).toBe('verifying')
    expect(banner.textContent).toContain('結果を確かめています')
    expect(banner.textContent).toContain('自動で送り直さず')
    expect(screen.queryByText('T3 を空席にしました')).toBeNull()
    expect(screen.queryByRole('button', { name: '元に戻す' })).toBeNull()
    expect(screen.queryByText(/保存できませんでした/)).toBeNull()

    // 上部と詳細の書き込み操作はすべてロック（灰色＋理由）になり、更新時刻の緑表示は隠れる
    expect(screen.queryByText(/更新$/)).toBeNull()
    const topStopBtn = screen.getByRole('button', { name: '受付停止中' })
    expect(topStopBtn.hasAttribute('data-permission-locked')).toBe(true)
    expect(screen.getByRole('button', { name: '内容を直す' }).hasAttribute('data-permission-locked')).toBe(true)
    expect(screen.getByRole('button', { name: '空席にする' }).hasAttribute('data-permission-locked')).toBe(true)

    // 自動では再送しない（attendance POST は最初の1回だけ）
    expect(attendanceSpy).toHaveBeenCalledTimes(1)

    // サーバー側には実は届いていたケース：通信が戻ると GET だけで最新を読み、反映済みを知らせる
    harness.setServerRows([
      {
        ...seatedRow,
        status: 'completed',
        departed_at: '2026-10-01T10:20:00.000Z',
        customer_version: 3,
      },
    ])

    fireEvent.click(within(banner).getByRole('button', { name: 'もう一度つなぐ' }))

    await waitFor(() =>
      expect(
        screen.getByText(/確かめました。「高橋 健一さまを空席にする操作」は反映されていました。/),
      ).toBeTruthy(),
    )
    expect(document.querySelector('[data-store-device-offline-banner]')).toBeNull()
    // 再接続後も attendance の自動再送は行われていない（合計1回のまま）
    expect(attendanceSpy).toHaveBeenCalledTimes(1)
  })

  it('新規登録を押した瞬間に通信が切れ、サーバーに届いていなかった時は再接続で「反映されていませんでした」と知らせる', async () => {
    const seatedRow = makeReservation({ id: 'res-t3', customer_name: '高橋 健一' })
    setupDefaultApis([seatedRow])

    const createSpy = vi
      .spyOn(restaurantTestApi, 'createReservation')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))

    renderStoreDeviceReservations()
    await screen.findByRole('button', { name: /高橋 健一 3名/ })

    fireEvent.click(screen.getByRole('button', { name: '予約を入れる' }))
    const nameInput = await screen.findByPlaceholderText(/ヤマダ|お名前/)
    fireEvent.change(nameInput, { target: { value: '伊藤 直樹' } })

    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))

    await waitFor(() =>
      expect(document.querySelector('[data-store-device-offline-banner="verifying"]')).toBeTruthy(),
    )
    expect(createSpy).toHaveBeenCalledTimes(1)

    // online イベントで通信が戻る（サーバーには伊藤さまの予約が存在しないまま）
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })

    await waitFor(() =>
      expect(
        screen.getByText(
          /確かめました。「伊藤 直樹さまの予約登録」は反映されていませんでした。最新の予約表を確認してから操作してください。/,
        ),
      ).toBeTruthy(),
    )
    expect(document.querySelector('[data-store-device-offline-banner]')).toBeNull()
    expect(createSpy).toHaveBeenCalledTimes(1)
  })

  it('通信断の間も最後の盤といつの内容かを残し、30分ロックでお客さま情報と帯と知らせをすべて隠す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-10-01T09:10:00.000Z')) // 18:10 JST
    setStoreDeviceSessionStartedAtForTest(Date.parse('2026-10-01T06:00:00.000Z'))

    const seatedRow = makeReservation({ id: 'res-t3', customer_name: '高橋 健一' })
    setupDefaultApis([seatedRow])
    vi.spyOn(restaurantTestApi, 'attendance').mockResolvedValue({
      success: true,
      data: {
        stamp: { status: 'skipped', count: 0 },
        status: 'completed',
        customer_version: 3,
        departed_at: '2026-10-01T09:11:00.000Z',
        arrived_at: seatedRow.arrived_at,
      },
    })

    renderStoreDeviceReservations({ idleTimeoutMs: STORE_DEVICE_IDLE_LOCK_MS })
    fireEvent.click(await screen.findByRole('button', { name: /高橋 健一 3名/ }))
    fireEvent.click(await screen.findByRole('button', { name: '空席にする' }))
    expect(await screen.findByText('T3 を空席にしました')).toBeTruthy()
    expect(screen.getByText('18:10 更新')).toBeTruthy()

    // 5分後の 18:15 に通信が切れる
    vi.setSystemTime(new Date('2026-10-01T09:15:00.000Z'))
    setOnlineState(false)
    await act(async () => {
      window.dispatchEvent(new Event('offline'))
    })

    const banner = await screen.findByRole('alert')
    expect(banner.textContent).toContain('通信が切れています — 18:10 時点の予約表を表示中（5分前）')
    // 盤は最後に取れた内容のまま残り、上部ボタンは「受付停止中」（ロック状態）になる
    expect(screen.getByRole('button', { name: /高橋 健一 3名/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: '受付停止中' }).hasAttribute('data-permission-locked')).toBe(
      true,
    )

    // 通信断のまま30分経過すると自動ロックがかかり、お客さまの予約表も通信断バナーもDOMから外れる
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STORE_DEVICE_IDLE_LOCK_MS + 1000)
    })

    expect(screen.getByText('30分間操作がなかったため画面をロックしました')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /高橋 健一/ })).toBeNull()
    expect(screen.queryByText('T3 を空席にしました')).toBeNull()
    expect(screen.queryByRole('button', { name: '元に戻す' })).toBeNull()
    expect(document.querySelector('[data-store-device-offline-banner]')).toBeNull()
  })

  it('通信断のまま日本時間の朝4時をまたぐと予約内容を即座に隠し、通信が戻ってサーバー側のログアウトを確かめてからログイン画面へ移る', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    // 03:58 JST（UTC 前日 18:58）にログインした状態
    const loginMs = Date.parse('2026-10-01T18:58:00.000Z')
    vi.setSystemTime(new Date(loginMs))
    setStoreDeviceSessionStartedAtForTest(loginMs)

    let network: 'signed-in' | 'offline' | 'signed-out' = 'signed-in'
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (network === 'offline') throw new TypeError('Failed to fetch')
      return network === 'signed-in'
        ? new Response(JSON.stringify({ success: true, data: { sessionTarget: 'a'.repeat(64) } }), { status: 200 })
        : new Response('{}', { status: 401 })
    }))

    const seatedRow = makeReservation({ id: 'res-t3', customer_name: '高橋 健一' })
    setupDefaultApis([seatedRow])

    renderStoreDeviceReservations()
    await screen.findByRole('button', { name: /高橋 健一 3名/ })

    // オフラインになった状態で朝4時（04:00 JST = 19:00 UTC）をまたぐ
    network = 'offline'
    setOnlineState(false)
    await act(async () => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(document.querySelector('[data-store-device-offline-banner="offline"]')).toBeTruthy()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000)
    })

    await waitFor(() => expect(document.querySelector('[data-store-device-session-expired="true"]')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /高橋 健一/ })).toBeNull()
    expect(document.querySelector('[data-store-device-offline-banner]')).toBeNull()
    // サーバー側が切れたと確かめるまでは、ログイン画面へ移らず待つ。
    expect(mockLogout).not.toHaveBeenCalled()

    network = 'signed-out'
    setOnlineState(true)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
    })
    await waitFor(() => expect(mockLogout).toHaveBeenCalledWith('/login', true))
    expect(screen.queryByRole('button', { name: /高橋 健一/ })).toBeNull()
  })
})
