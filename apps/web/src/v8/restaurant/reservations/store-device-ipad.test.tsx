// @vitest-environment happy-dom
import React, { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  STORE_DEVICE_IDLE_LOCK_MS,
  STORE_DEVICE_PERMISSION_KEY,
  type RestaurantFloor,
  type StaffMember,
} from '@line-crm/shared'
import StoreDeviceShell from '@/components/layout/store-device-shell'
import StyleGate from '@/components/shared/style-gate'
import { StoreDeviceChromeProvider, useRegisterStoreDeviceChrome } from '@/components/shell/store-device-chrome'
import ViewPermissionGate from '@/components/view-permission-gate'
import { api } from '@/lib/api'
import { styleApi } from '@/lib/api/helpers/styles'
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import { isStoreDeviceIdentity } from '@/lib/staff-role'
import {
  clearStoreDeviceOperator,
  clearStoreDeviceOperatorAndLock,
  getStoreDeviceOperator,
  setStoreDeviceOperator,
  storeDeviceOperatorHeaders,
} from '@/lib/store-device-operator-state'
import {
  restaurantTestApi,
  type RestaurantMenuItem,
  type RestaurantReservation,
  type RestaurantTable,
} from '@/lib/restaurant-test-api'
import { ApiError } from '@/lib/api/transport/errors'
import { EditReservationDialog } from './dialogs'
import StoreDeviceDetailDrawer, { computeStoreDeviceSeatCandidates } from './store-device-detail-drawer'
import StoreDeviceIntakeDrawer, { formatFriendAllergyStatus } from './store-device-intake-drawer'
import TodayView from './today'

let mockPathname = '/restaurant-test/reservations'
const mockPush = vi.fn()
const mockReplace = vi.fn()
const mockLogout = vi.fn(async () => undefined)
let mockSideRail = false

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
  useSideRail: () => mockSideRail,
}))

const sampleTables: RestaurantTable[] = [
  {
    id: 'table-c1',
    store_id: 'store-shibuya',
    code: 'C1',
    label: 'カウンター',
    seat_type: 'counter',
    min_capacity: 1,
    max_capacity: 1,
    floor_x: 420,
    floor_y: 160,
    width: 44,
    height: 44,
    shape: 'circle',
    join_group: null,
    is_active: 1,
  },
  {
    id: 'table-t1',
    store_id: 'store-shibuya',
    code: 'T1',
    label: '2人卓',
    seat_type: 'table',
    min_capacity: 1,
    max_capacity: 2,
    floor_x: 100,
    floor_y: 110,
    width: 64,
    height: 64,
    shape: 'rectangle',
    join_group: null,
    is_active: 1,
  },
  {
    id: 'table-t2',
    store_id: 'store-shibuya',
    code: 'T2',
    label: '2人卓',
    seat_type: 'table',
    min_capacity: 1,
    max_capacity: 2,
    floor_x: 170,
    floor_y: 110,
    width: 64,
    height: 64,
    shape: 'rectangle',
    join_group: 'A',
    is_active: 1,
  },
  {
    id: 'table-t3',
    store_id: 'store-shibuya',
    code: 'T3',
    label: '窓側4人卓',
    seat_type: 'table',
    min_capacity: 2,
    max_capacity: 4,
    floor_x: 240,
    floor_y: 110,
    width: 84,
    height: 64,
    shape: 'rectangle',
    join_group: 'A',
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
    floor_x: 100,
    floor_y: 200,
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
  fixtures: [
    { id: 'fix-kitchen', kind: 'kitchen', x: 470, y: 16, width: 170, height: 90 },
    { id: 'fix-entrance', kind: 'entrance', x: 280, y: 390, width: 90, height: 24 },
  ],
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

const priceStrippedCourse = {
  id: 'course-deer',
  store_id: 'store-shibuya',
  kind: 'course',
  name: '秋の鹿肉コース',
  confirmation_revision: 1,
  allergens_json: '["えび","卵"]',
  service_periods_json: '["dinner"]',
  duration_minutes: 120,
  status: 'active',
} as unknown as RestaurantMenuItem

const pricedCourse: RestaurantMenuItem = {
  ...priceStrippedCourse,
  price: 8800,
  tax_mode: 'tax_included',
}

function makeReservation(overrides: Partial<RestaurantReservation> = {}): RestaurantReservation {
  return {
    id: 'res-yamada',
    store_id: 'store-shibuya',
    store_name: '見本 渋谷店',
    source: 'line',
    entry_point: null,
    external_id: 'ext-yamada',
    customer_name: '見本 山田',
    customer_phone: '09012345678',
    line_uid: 'U-yamada',
    guest_count: 4,
    starts_at: '2026-10-01T10:00:00.000Z',
    ends_at: '2026-10-01T12:00:00.000Z',
    table_id: 'table-t4',
    table_label: 'T4 4人卓',
    course_id: 'course-deer',
    course_name: '秋の鹿肉コース',
    status: 'confirmed',
    allergy_note: 'えび、卵',
    allergies: [
      { kind: 'option', value: 'えび' },
      { kind: 'option', value: '卵' },
    ],
    friend_allergy: 'そば',
    friend_allergy_status: 'present',
    note: 'お誕生日プレート希望（ローソク2本）',
    staff_memo: '窓際ご希望。コートお預かり予定',
    customer_version: 2,
    sync_direction: 'inbound_only',
    ...overrides,
  }
}

function makeStaffIdentity(overrides: Partial<StaffMember> = {}): StaffMember {
  return {
    id: 'staff-device-1',
    tenantId: 'tenant-1',
    name: '高橋',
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
    ...overrides,
  }
}

function setSessionPermissions(editKeys: string[], viewKeys: string[], role = 'staff') {
  window.localStorage.setItem('lh_staff_role', role)
  window.localStorage.setItem('lh_staff_permissions', JSON.stringify(editKeys))
  window.localStorage.setItem('lh_staff_view_permissions', JSON.stringify(viewKeys))
}

beforeEach(() => {
  mockPathname = '/restaurant-test/reservations'
  mockSideRail = false
  mockPush.mockReset()
  mockReplace.mockReset()
  mockLogout.mockClear()
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearStoreDeviceOperatorAndLock()
  setStoreDeviceOperator({ id: 'staff-takahashi', name: '高橋', storeId: 'store-shibuya' })
  forgetStaffIdentity()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify({ success: true, data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
  const staffApi = api.staff
  vi.spyOn(staffApi, 'me').mockResolvedValue({ success: true, data: makeStaffIdentity() })
})

afterEach(() => {
  cleanup()
  clearStoreDeviceOperatorAndLock()
  forgetStaffIdentity()
  delete document.documentElement.dataset.storeDevice
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('店舗端末アカウントの識別と画面外枠・経路制限', () => {
  it('permissionKeys または permissionViewKeys に store.device があるときだけ店舗端末として判定する', () => {
    expect(isStoreDeviceIdentity(null)).toBe(false)
    expect(
      isStoreDeviceIdentity(
        makeStaffIdentity({
          permissionKeys: ['/restaurant-test/reservations'],
          permissionViewKeys: ['/restaurant-test/tables'],
        }),
      ),
    ).toBe(false)
    expect(isStoreDeviceIdentity(makeStaffIdentity())).toBe(true)
    expect(
      isStoreDeviceIdentity(
        makeStaffIdentity({
          permissionKeys: [],
          permissionViewKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
        }),
      ),
    ).toBe(true)
  })

  it('1段ヘッダーと左メニューを描き、担当切替・ロック・ログアウトを備え、準備中の項目を置かない', async () => {
    const identity = makeStaffIdentity()
    rememberStaffIdentity(identity)
    const onCreate = vi.fn()

    function RegisteredChild() {
      useRegisterStoreDeviceChrome(true, {
        storeName: '見本 渋谷店',
        stores: [{ id: 'store-shibuya', name: '見本 渋谷店' }],
        selectedStoreId: 'store-shibuya',
        lineAccountId: 'account-shibuya',
        onSelectStore: null,
        updatedAtLabel: '18:15',
        canWrite: true,
        readOnly: false,
        createDisabled: false,
        onOpenCreate: onCreate,
      })
      return <div>台帳本文</div>
    }

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell>
          <RegisteredChild />
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    expect(document.documentElement.dataset.storeDevice).toBe('true')
    expect(screen.getByRole('heading', { name: '見本 渋谷店' })).toBeTruthy()
    expect(screen.getByText('18:15 更新').tagName).toBe('SPAN')

    const operatorBtn = screen.getByRole('button', { name: '操作している担当者' })
    expect(operatorBtn.textContent).toContain('担当：高橋')

    fireEvent.click(screen.getByRole('button', { name: '予約を入れる' }))
    expect(onCreate).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'メニューを開く' }))
    const nav = screen.getByRole('navigation', { name: '店舗端末メニュー' })
    expect(within(nav).getByRole('button', { name: '予約台帳' }).getAttribute('aria-current')).toBe('page')
    expect(within(nav).queryByText(/準備中/)).toBeNull()
    expect(within(nav).getByRole('button', { name: /担当を切り替える/ })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: '画面をロック' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: '来店スタンプ' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: 'クーポン' })).toBeTruthy()
    expect(within(nav).queryByText(/設定|配信|売上/)).toBeNull()

    fireEvent.click(within(nav).getByRole('button', { name: 'ログアウト' }))
    // サーバー側のログアウトを確かめてから、ログイン画面へ移る。
    await waitFor(() => expect(mockLogout).toHaveBeenCalledWith('/login', true))
  })

  it('ViewPermissionGate は店舗端末で予約台帳を許可し、設定・配信・名簿などのURL直打ちを遮断する', async () => {
    const identity = makeStaffIdentity()
    rememberStaffIdentity(identity)
    setSessionPermissions(
      ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
      ['/restaurant-test/tables'],
    )

    mockPathname = '/restaurant-test/reservations'
    const { unmount } = render(
      <ViewPermissionGate>
        <div>予約台帳の中身</div>
      </ViewPermissionGate>,
    )
    expect(screen.getByText('予約台帳の中身')).toBeTruthy()
    unmount()

    for (const blocked of ['/settings', '/friends', '/broadcasts', '/analytics']) {
      mockPathname = blocked
      const view = render(
        <ViewPermissionGate>
          <div>開いてはいけない画面</div>
        </ViewPermissionGate>,
      )
      expect(await screen.findByText('この端末ではこの画面を開けません')).toBeTruthy()
      expect(screen.queryByText('開いてはいけない画面')).toBeNull()
      view.unmount()
    }
  })

  it('StyleGate は店舗端末で GET /api/dashboard/style を呼ばずに予約台帳を表示する', () => {
    const identity = makeStaffIdentity()
    rememberStaffIdentity(identity)
    const styleSpy = vi.spyOn(styleApi, 'get')
    mockPathname = '/restaurant-test/reservations'

    render(
      <StyleGate>
        <div>予約台帳の業種通過中身</div>
      </StyleGate>,
    )

    expect(screen.getByText('予約台帳の業種通過中身')).toBeTruthy()
    expect(styleSpy).not.toHaveBeenCalled()
  })
})

describe('今日の予約・右端56px帯・座席表とPC画面の不変性', () => {
  it('店舗端末では月と印刷とつながる先と卓停止を出さず、狭い幅でも今日の確認を data-today-rail に畳める', () => {
    mockSideRail = false
    const identity = makeStaffIdentity()
    rememberStaffIdentity(identity)

    const rows: RestaurantReservation[] = [
      makeReservation(),
      makeReservation({
        id: 'res-ito',
        customer_name: '見本 伊藤',
        table_id: 'table-t3',
        status: 'visited',
        arrived_at: '2026-10-01T08:30:00.000Z',
        starts_at: '2026-10-01T08:30:00.000Z',
        ends_at: '2026-10-01T10:15:00.000Z',
        allergy_note: null,
        allergies: null,
        friend_allergy: null,
        friend_allergy_status: 'none',
      }),
      makeReservation({
        id: 'res-suzuki',
        customer_name: '鈴木 太郎',
        table_id: 'table-t1',
        status: 'pending',
        starts_at: '2026-10-01T09:30:00.000Z',
        ends_at: '2026-10-01T11:30:00.000Z',
      }),
    ]

    render(
      <TodayView
        rows={rows}
        later={[]}
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        day={new Date('2026-10-01T00:00:00+09:00')}
        isToday={false}
        busy={false}
        canWrite
        canManage
        source="all"
        onSource={vi.fn()}
        onDay={vi.fn()}
        onAdd={vi.fn()}
        onOpen={vi.fn()}
        onDetail={vi.fn()}
        onStopTable={vi.fn()}
        onReload={vi.fn()}
        storeId="store-shibuya"
        storeName="見本 渋谷店"
        onView={vi.fn()}
      />,
    )

    const axisGroup = screen.getByRole('group', { name: '予約の軸' })
    expect(within(axisGroup).getByRole('button', { name: '時間×卓' })).toBeTruthy()
    expect(within(axisGroup).getByRole('button', { name: '座席表' })).toBeTruthy()
    expect(within(axisGroup).getByRole('button', { name: '一覧' })).toBeTruthy()
    expect(within(axisGroup).queryByRole('button', { name: '月' })).toBeNull()
    expect(screen.queryByRole('button', { name: '印刷' })).toBeNull()
    expect(screen.queryByText('つながる先')).toBeNull()
    expect(screen.getByText('・承認待ちが 1 件（鈴木さん・LINE）')).toBeTruthy()

    // 1080幅相当（useSideRail=false）でも店舗端末では右端の data-today-rail に畳める
    const side = screen.getByRole('region', { name: '今日の確認' })
    fireEvent.click(within(side).getByRole('button', { name: '今日の確認を畳む' }))
    const foldedRail = screen.getByRole('region', { name: '今日の確認' })
    expect(foldedRail.hasAttribute('data-today-rail')).toBe(true)
    fireEvent.click(within(foldedRail).getByRole('button', { name: '今日の確認を開く' }))
    expect(screen.getByRole('region', { name: '今日の確認' }).hasAttribute('data-today-rail')).toBe(false)

    // 座席表に切り替えると来店中・予約あり・要対応の状態と凡例が出て、卓選択時に「この卓を止める」は出ない
    fireEvent.click(within(axisGroup).getByRole('button', { name: '座席表' }))
    expect(screen.getByRole('list', { name: '卓の状態の見方' })).toBeTruthy()
    const t3Group = document.querySelector('[data-floor-table="table-t3"]')
    const t1Group = document.querySelector('[data-floor-table="table-t1"]')
    const t4Group = document.querySelector('[data-floor-table="table-t4"]')
    expect(t3Group?.getAttribute('data-live-status')).toBe('active')
    expect(t1Group?.getAttribute('data-live-status')).toBe('attention')
    expect(t4Group?.getAttribute('data-live-status')).toBe('reserved')

    fireEvent.click(t4Group!)
    expect(screen.getByRole('button', { name: 'この卓に予約を入れる' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'この卓を止める' })).toBeNull()
  })

  it('store.device の印がない通常のPCスタッフでは月・印刷・つながる先・この卓を止める・コース価格表示を一切変えない', () => {
    const pcIdentity = makeStaffIdentity({
      permissionKeys: ['/restaurant-test/reservations'],
      permissionViewKeys: ['/restaurant-test/tables'],
      role: 'owner',
    })
    rememberStaffIdentity(pcIdentity)

    render(
      <TodayView
        rows={[makeReservation()]}
        later={[]}
        tables={sampleTables}
        courses={[pricedCourse]}
        day={new Date('2026-10-01T00:00:00+09:00')}
        isToday={false}
        busy={false}
        canWrite
        canManage
        source="all"
        onSource={vi.fn()}
        onDay={vi.fn()}
        onAdd={vi.fn()}
        onOpen={vi.fn()}
        onDetail={vi.fn()}
        onStopTable={vi.fn()}
        onReload={vi.fn()}
        storeId="store-shibuya"
        storeName="見本 渋谷店"
        onView={vi.fn()}
      />,
    )

    const axisGroup = screen.getByRole('group', { name: '予約の軸' })
    expect(within(axisGroup).getByRole('button', { name: '月' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '印刷' })).toBeTruthy()
    expect(screen.getByText('つながる先')).toBeTruthy()

    fireEvent.click(within(axisGroup).getByRole('button', { name: '座席表' }))
    expect(screen.queryByRole('list', { name: '卓の状態の見方' })).toBeNull()
    fireEvent.click(document.querySelector('[data-floor-table="table-t4"]')!)
    expect(screen.getByRole('button', { name: 'この卓を止める' })).toBeTruthy()
  })
})

describe('右詳細Drawer・コース価格省略対応・空き卓計算・金額なし空席化・受付Drawer', () => {
  it('詳細Drawerは価格を出さず、伏せ字電話と10秒表示ボタンを出し、availability APIなしで空き卓を出し、金額入力なしで空席にする', async () => {
    vi.spyOn(restaurantTestApi, 'customerHistory').mockResolvedValue({
      success: true,
      data: { visitCount: 3, visits: [{ starts_at: '2026-08-14T10:00:00.000Z' } as never] },
    })
    const availabilitySpy = vi.spyOn(restaurantTestApi, 'seatAvailability')
    const onAssignTable = vi.fn(async () => true)
    const onAttendance = vi.fn(async () => ({}))

    const confirmed = makeReservation({ customer_phone: '***-****-5678' })
    const { rerender } = render(
      <StoreDeviceDetailDrawer
        reservation={confirmed}
        dayReservations={[confirmed]}
        accountId="account-shibuya"
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        busy={false}
        canWrite
        onClose={vi.fn()}
        onCancel={vi.fn()}
        onRestore={vi.fn()}
        onEdit={vi.fn()}
        onAssignTable={onAssignTable}
        onAttendance={onAttendance}
      />,
    )

    await waitFor(() => expect(screen.getByText(/3回/)).toBeTruthy())
    expect(screen.getByText('アレルギー：えび・卵・そば（コースと重なり）')).toBeTruthy()
    expect(screen.getByText('4名 ・ 秋の鹿肉コース')).toBeTruthy()
    expect(screen.queryByText(/8,800/)).toBeNull()
    expect(screen.getByText('***-****-5678')).toBeTruthy()
    expect(screen.getByRole('button', { name: '10秒だけ表示' })).toBeTruthy()

    // 卓を変更する：/api/restaurant-test/availability を呼ばずに当日の予約と卓から空席（T3）を出す
    fireEvent.click(screen.getByRole('button', { name: '卓を変更する' }))
    expect(availabilitySpy).not.toHaveBeenCalled()
    const freeTableBtn = screen.getByRole('button', { name: /T3（4席）/ })
    fireEvent.click(freeTableBtn)
    await waitFor(() => expect(onAssignTable).toHaveBeenCalledWith('res-yamada', 'table-t3', 2))

    // 席に案内（来店にする）
    fireEvent.click(screen.getByRole('button', { name: '席に案内（来店にする）' }))
    await waitFor(() => expect(onAttendance).toHaveBeenCalledWith('res-yamada', 'visited'))

    // 来店中になると「空席にする」に変わり、会計金額窓を開かず checkoutAmount を送らない
    const seated = makeReservation({ status: 'visited', arrived_at: '2026-10-01T10:02:00.000Z' })
    rerender(
      <StoreDeviceDetailDrawer
        reservation={seated}
        dayReservations={[seated]}
        accountId="account-shibuya"
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        busy={false}
        canWrite
        onClose={vi.fn()}
        onCancel={vi.fn()}
        onRestore={vi.fn()}
        onEdit={vi.fn()}
        onAssignTable={onAssignTable}
        onAttendance={onAttendance}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '空席にする' }))
    await waitFor(() => expect(onAttendance).toHaveBeenCalledTimes(2))
    const [, departAction, departPayload] = onAttendance.mock.calls[1] as [
      string,
      string,
      { checkoutAmount?: number; requestId: string },
    ]
    expect(departAction).toBe('depart')
    expect(departPayload.checkoutAmount).toBeUndefined()
    expect(typeof departPayload.requestId).toBe('string')
  })

  it('予約を入れるDrawerは allergy-options API を呼ばず、アレルギー初期未選択のまま確定すると未回答で送信し、コース価格を出さない', async () => {
    const allergyApiSpy = vi.spyOn(api.accountSettings, 'getAllergyOptions')
    vi.spyOn(restaurantTestApi, 'customerSearch').mockResolvedValue({
      success: true,
      data: [{ name: '見本 木村', phone: '***-****-9012', lineUid: 'U-kimura' }],
    })
    vi.spyOn(restaurantTestApi, 'customerHistory').mockResolvedValue({
      success: true,
      data: { visitCount: 2, visits: [] },
    })
    const createSpy = vi.spyOn(restaurantTestApi, 'createReservation').mockResolvedValue({
      success: true,
      data: { id: 'res-new', tableId: 'table-t3', lineNotice: { sent: true, reason: null } },
    })
    const onCreated = vi.fn()

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[
          { weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] },
        ]}
        preset={{ date: '2026-10-01', time: '19:30' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={onCreated}
      />,
    )

    expect(allergyApiSpy).not.toHaveBeenCalled()
    expect(screen.getByText('現在：未選択（未回答）')).toBeTruthy()
    expect(screen.getByRole('button', { name: '秋の鹿肉コース' })).toBeTruthy()
    expect(screen.queryByText(/円/)).toBeNull()

    // 電話番号検索でLINE友だちを選んでも「アレルギーなし（確認済み）」を勝手に選ばない
    fireEvent.change(screen.getByLabelText(/電話番号でLINE友だちを探す/), {
      target: { value: '09000009012' },
    })
    const friendBtn = await screen.findByRole('button', { name: /見本 木村 さま/ })
    expect(within(friendBtn).getByText('***-****-9012').tagName).toBe('SPAN')
    fireEvent.click(friendBtn)
    expect(screen.getByText('現在：未選択（未回答）')).toBeTruthy()

    const lineSwitch = screen.getByRole('switch', { name: 'LINEで確認を送る' })
    expect(lineSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(lineSwitch)
    expect(lineSwitch.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    const [, submittedBody] = createSpy.mock.calls[0]!
    expect(submittedBody.customerName).toBe('見本 木村')
    expect(submittedBody.notifyLine).toBe(true)
    expect('allergies' in submittedBody).toBe(false)
    expect(onCreated).toHaveBeenCalledTimes(1)
  })

  it('内容を直す窓（EditReservationDialog）も price が省略されたコースと allergyAccountId=null でエラーなく動作する', () => {
    const allergyApiSpy = vi.spyOn(api.accountSettings, 'getAllergyOptions')
    render(
      <EditReservationDialog
        accountId="account-shibuya"
        allergyAccountId={null}
        staffRole="staff"
        reservation={makeReservation()}
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        busy={false}
        canWrite
        onClose={vi.fn()}
        onSave={vi.fn(async () => ({ saved: true }))}
        onCancelReservation={vi.fn()}
        onRestore={vi.fn()}
      />,
    )
    expect(allergyApiSpy).not.toHaveBeenCalled()
    expect(screen.queryByText(/NaN/)).toBeNull()
    expect(screen.queryByText(/undefined/)).toBeNull()
  })

  it('閲覧のみの店舗端末では閲覧のみバッジを出し、予約登録・卓変更・変更・取消・来店案内ボタンを一切出さない', () => {
    const viewerIdentity = makeStaffIdentity({
      role: 'staff',
      readOnly: true,
      roleBundle: 'view_only',
      permissionKeys: [],
      permissionViewKeys: ['/restaurant-test/reservations', '/restaurant-test/tables', STORE_DEVICE_PERMISSION_KEY],
    })
    rememberStaffIdentity(viewerIdentity)
    setSessionPermissions(
      [],
      ['/restaurant-test/reservations', '/restaurant-test/tables', STORE_DEVICE_PERMISSION_KEY],
      'viewer',
    )

    function ReadOnlyChild() {
      useRegisterStoreDeviceChrome(true, {
        storeName: '見本 渋谷店',
        stores: [{ id: 'store-shibuya', name: '見本 渋谷店' }],
        selectedStoreId: 'store-shibuya',
        onSelectStore: null,
        updatedAtLabel: '18:15',
        canWrite: false,
        readOnly: true,
        createDisabled: true,
        onOpenCreate: null,
      })
      return (
        <StoreDeviceDetailDrawer
          reservation={makeReservation()}
          dayReservations={[makeReservation()]}
          accountId="account-shibuya"
          tables={sampleTables}
          courses={[priceStrippedCourse]}
          busy={false}
          canWrite={false}
          onClose={vi.fn()}
          onCancel={vi.fn()}
          onRestore={vi.fn()}
          onEdit={vi.fn()}
          onAssignTable={vi.fn(async () => true)}
          onAttendance={vi.fn()}
        />
      )
    }

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell>
          <ReadOnlyChild />
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    expect(screen.getByText('閲覧のみ')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '予約を入れる' })).toBeNull()
    expect(screen.queryByRole('button', { name: '10秒だけ表示' })).toBeNull()
    expect(screen.queryByRole('button', { name: '卓を変更する' })).toBeNull()
    expect(screen.queryByRole('button', { name: '内容を直す' })).toBeNull()
    expect(screen.queryByRole('button', { name: /取消/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /席に案内/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /空席にする/ })).toBeNull()
  })

  it('友だち情報アレルギーの全5状態（内容あり・なし・未回答・登録なし・確かめられません）を言い分け、自動選択しない', async () => {
    expect(formatFriendAllergyStatus('present', ['えび', 'そば'])).toEqual({
      text: '友だち情報のアレルギー：えび・そば',
      tone: 'danger',
    })
    expect(formatFriendAllergyStatus('none', [])).toEqual({
      text: '友だち情報のアレルギー：なし',
      tone: 'normal',
    })
    expect(formatFriendAllergyStatus('unanswered', [])).toEqual({
      text: '友だち情報のアレルギー：未回答',
      tone: 'normal',
    })
    expect(formatFriendAllergyStatus('not_registered', [])).toEqual({
      text: '友だち情報のアレルギー：登録なし',
      tone: 'normal',
    })
    expect(formatFriendAllergyStatus('unreadable', [])).toEqual({
      text: '友だち情報のアレルギーを確かめられません',
      tone: 'caution',
    })
    expect(formatFriendAllergyStatus(undefined, undefined)).toEqual({
      text: '友だち情報のアレルギーを確かめられません',
      tone: 'caution',
    })

    vi.spyOn(restaurantTestApi, 'customerSearch').mockResolvedValue({
      success: true,
      data: [
        {
          name: '見本 海老原',
          phone: '090-****-9012',
          lineUid: 'U-present',
          friendAllergyState: 'present',
          friendAllergyValues: ['えび', 'そば'],
        },
        {
          name: '見本 木村',
          phone: '090-****-9012',
          lineUid: 'U-none',
          friendAllergyState: 'none',
          friendAllergyValues: [],
        },
        {
          name: '見本 不明',
          phone: '090-****-9012',
          lineUid: 'U-unreadable',
          friendAllergyState: 'unreadable',
          friendAllergyValues: [],
        },
      ],
    })
    vi.spyOn(restaurantTestApi, 'customerHistory').mockResolvedValue({
      success: true,
      data: { visitCount: 1, visits: [] },
    })

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '19:30' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    fireEvent.change(screen.getByLabelText(/電話番号でLINE友だちを探す/), {
      target: { value: '9012' },
    })
    expect(await screen.findByText('友だち情報のアレルギー：えび・そば')).toBeTruthy()
    expect(screen.getByText('友だち情報のアレルギー：なし')).toBeTruthy()
    expect(screen.getByText('友だち情報のアレルギーを確かめられません')).toBeTruthy()

    // どの友だち札を選んでもアレルギーの選択肢は自動で選ばれず「現在：未選択（未回答）」のまま
    fireEvent.click(screen.getByRole('button', { name: /見本 海老原 さま/ }))
    expect(screen.getByText('現在：未選択（未回答）')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /見本 木村 さま/ }))
    expect(screen.getByText('現在：未選択（未回答）')).toBeTruthy()
  })

  it('1卓では入らない6名でも T2+T3 結合（6名）が空いていれば時刻と卓候補に出し、サーバーが 409 を返した時は日本語の案内を出して空きを読み直す', async () => {
    const candidatesFor6 = computeStoreDeviceSeatCandidates(
      sampleTables,
      [],
      {
        startsAt: '2026-10-01T10:00:00.000Z',
        endsAt: '2026-10-01T12:00:00.000Z',
        guestCount: 6,
      },
      Date.parse('2026-10-01T09:00:00.000Z'),
    )
    expect(candidatesFor6).toHaveLength(1)
    expect(candidatesFor6[0]).toMatchObject({
      joined: true,
      tableId: 'table-t2',
      tableIds: ['table-t2', 'table-t3'],
      chipLabel: 'T2+T3 結合（6名）',
    })

    const dayReloadSpy = vi.spyOn(restaurantTestApi, 'reservationsDay').mockResolvedValue({
      success: true,
      data: {
        date: '2026-10-01',
        reservations: [
          makeReservation({
            id: 'res-taken-t2',
            table_id: 'table-t2',
            table_ids_json: '["table-t2","table-t3"]',
            starts_at: '2026-10-01T10:30:00.000Z',
            ends_at: '2026-10-01T12:30:00.000Z',
          }),
        ],
        closures: [],
      },
    })
    vi.spyOn(restaurantTestApi, 'openingHours').mockResolvedValue({
      success: true,
      data: {
        storeId: 'store-shibuya',
        hours: [{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }],
        hoursStatus: 'available',
        version: 1,
        updatedBy: null,
        updatedAt: null,
      },
    })
    const createSpy = vi.spyOn(restaurantTestApi, 'createReservation').mockRejectedValue(
      new ApiError(
        409,
        'その卓には、同じ時間に予約か仮押さえが入っています。別の卓を選んでください',
        'table_conflict',
      ),
    )

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '19:30' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    // 6名を選ぶと 1卓(最大4名)では入らないが T2+T3 結合（6名）で 19:30 が満席にならず選べる
    fireEvent.click(screen.getByRole('button', { name: '6名〜' }))
    expect(screen.getByRole('button', { name: '19:30' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '19:30 満席' })).toBeNull()
    expect(screen.getByRole('button', { name: 'T2+T3 結合（6名）' })).toBeTruthy()

    fireEvent.change(screen.getByLabelText(/お名前/), { target: { value: '見本 団体' } })
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1))
    expect(createSpy.mock.calls[0]![1].tableId).toBe('table-t2')
    expect(
      await screen.findByText(
        /その卓には、同じ時間に予約か仮押さえが入っています。別の卓を選んでください（最新の空き状況を読み直しました）/,
      ),
    ).toBeTruthy()
    expect(dayReloadSpy).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', '2026-10-01')
    // 入力済みの氏名はそのまま維持する
    expect((screen.getByLabelText(/お名前/) as HTMLInputElement).value).toBe('見本 団体')
  })
})

describe('店舗端末の担当者ワンタップ切替・未選択ガード・30分ロック・電話10秒表示・内容を直すの番号保護', () => {
  it('担当未選択のときは変更操作の前に担当者選択を出し、有効な人間スタッフだけを候補に出してサーバー検証後に操作を再開する', async () => {
    clearStoreDeviceOperator()
    rememberStaffIdentity(makeStaffIdentity())

    vi.spyOn(api.staff, 'list').mockResolvedValue({
      success: true,
      data: [
        { id: 'staff-ipad', name: '店舗端末', isActive: true, isStoreDevice: true } as unknown as StaffMember,
        { id: 'staff-retired', name: '退職者', isActive: false, isStoreDevice: false } as unknown as StaffMember,
        { id: 'staff-sato', name: '佐藤', isActive: true, isStoreDevice: false } as unknown as StaffMember,
        { id: 'staff-takahashi', name: '高橋', isActive: true, isStoreDevice: false } as unknown as StaffMember,
      ],
    })
    const verifySpy = vi
      .spyOn(restaurantTestApi, 'verifyStoreDeviceOperator')
      .mockResolvedValue({
        success: true,
        data: { operator: { id: 'staff-sato', name: '佐藤', storeId: 'store-shibuya' } },
      })
    const onCreate = vi.fn()

    function RegisteredChild() {
      useRegisterStoreDeviceChrome(true, {
        storeName: '見本 渋谷店',
        stores: [{ id: 'store-shibuya', name: '見本 渋谷店' }],
        selectedStoreId: 'store-shibuya',
        lineAccountId: 'account-shibuya',
        onSelectStore: null,
        updatedAtLabel: '18:15',
        canWrite: true,
        readOnly: false,
        createDisabled: false,
        onOpenCreate: onCreate,
      })
      return <div>台帳本文</div>
    }

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell>
          <RegisteredChild />
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    expect(screen.getByRole('button', { name: '操作している担当者' }).textContent).toContain('担当を選ぶ')
    expect(storeDeviceOperatorHeaders()).toEqual({})

    // 担当未選択のまま「予約を入れる」を押すと、まだ onCreate は呼ばれず担当者選択ダイアログが開く
    fireEvent.click(screen.getByRole('button', { name: '予約を入れる' }))
    expect(onCreate).not.toHaveBeenCalled()

    const dialog = await screen.findByRole('dialog', { name: '担当を切り替える' })
    expect(within(dialog).getByText('予約を入れる前に、操作する担当者を選んでください。')).toBeTruthy()
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /佐藤/ })).toBeTruthy())
    // 端末自身と無効なスタッフは候補に出ない
    expect(within(dialog).queryByRole('button', { name: /店舗端末/ })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /退職者/ })).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: /佐藤/ }))
    await waitFor(() =>
      expect(verifySpy).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'staff-sato'),
    )
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: '操作している担当者' }).textContent).toContain('担当：佐藤')
    expect(storeDeviceOperatorHeaders()).toEqual({ 'X-Store-Device-Operator-Id': 'staff-sato' })
  })

  it('30分無操作（および手動ロック）で予約の中身をDOMから完全に外し、自動読み直しと書きかけ下書きを止めて再ログイン導線だけを出す', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-18T03:00:00.000Z'))
    rememberStaffIdentity(makeStaffIdentity())
    const pollSpy = vi.fn()

    function SimulatedLedgerWithDraft() {
      const [draftName, setDraftName] = useState('書きかけのお客さま名')
      useEffect(() => {
        const id = window.setInterval(() => {
          pollSpy()
        }, 30_000)
        return () => window.clearInterval(id)
      }, [])
      return (
        <div>
          <p>機密の予約一覧：見本 山田さま（えびアレルギー）</p>
          <input
            aria-label="書きかけ入力"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
          />
        </div>
      )
    }

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={STORE_DEVICE_IDLE_LOCK_MS}>
          <SimulatedLedgerWithDraft />
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    expect(screen.getByText(/機密の予約一覧：見本 山田さま/)).toBeTruthy()
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(pollSpy).toHaveBeenCalledTimes(2)

    // 15分後に操作するとタイマーがリセットされ、さらに20分後（合計35分、最後の操作から20分）ではまだロックしない
    act(() => {
      vi.advanceTimersByTime(14 * 60_000)
      fireEvent.pointerDown(window)
      vi.advanceTimersByTime(20 * 60_000)
    })
    expect(screen.getByText(/機密の予約一覧：見本 山田さま/)).toBeTruthy()

    // 最後の操作から30分経過するとロックし、予約DOMが完全に外れ、裏のポーリングも止まる
    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000 + 100)
    })
    expect(screen.getByText('30分間操作がなかったため画面をロックしました')).toBeTruthy()
    expect(screen.queryByText(/機密の予約一覧/)).toBeNull()
    expect(screen.queryByLabelText('書きかけ入力')).toBeNull()
    expect(getStoreDeviceOperator()).toBeNull()

    // ロックした時点の回数を記録し、さらに10分経ってもポーリングが1回も動かないことを確かめる
    const callsAtLock = pollSpy.mock.calls.length
    act(() => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(pollSpy.mock.calls.length).toBe(callsAtLock)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '再ログインして解除' }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mockLogout).toHaveBeenCalledWith('/login', true)
  })

  it('電話番号の「10秒だけ表示」は監査付きAPIから番号を取得して表示し、10秒経過で自動的にDOMから消去して伏せ字に戻す', async () => {
    vi.useFakeTimers()
    vi.spyOn(restaurantTestApi, 'customerHistory').mockResolvedValue({
      success: true,
      data: { visitCount: 1, visits: [] },
    })
    const revealSpy = vi
      .spyOn(restaurantTestApi, 'revealReservationPhone')
      .mockResolvedValue({
        success: true,
        data: { customerPhone: '090-1234-5678', expiresInSeconds: 10 },
      })

    const reservation = makeReservation({ customer_phone: '***-****-5678' })
    render(
      <StoreDeviceDetailDrawer
        reservation={reservation}
        dayReservations={[reservation]}
        accountId="account-shibuya"
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        busy={false}
        canWrite
        onClose={vi.fn()}
        onCancel={vi.fn()}
        onRestore={vi.fn()}
        onEdit={vi.fn()}
      />,
    )

    expect(screen.getByText('***-****-5678')).toBeTruthy()
    expect(screen.queryByText('090-1234-5678')).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '10秒だけ表示' }))
    })
    expect(revealSpy).toHaveBeenCalledWith('account-shibuya', 'res-yamada')
    expect(screen.getByText('090-1234-5678')).toBeTruthy()
    expect(screen.getByText('残り10秒')).toBeTruthy()

    // 9秒後：まだ表示中（残り1秒）
    act(() => {
      vi.advanceTimersByTime(9_000)
    })
    expect(screen.getByText('090-1234-5678')).toBeTruthy()

    // 10秒到達：生の電話番号はDOMから完全に外れ、伏せ字に戻る
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.queryByText('090-1234-5678')).toBeNull()
    expect(screen.getByText('***-****-5678')).toBeTruthy()
    expect(screen.getByRole('button', { name: '10秒だけ表示' })).toBeTruthy()
  })

  it('内容を直す窓（EditReservationDialog）は店舗端末で生の電話番号も伏せ字も入力欄へ先に出さず、未入力のまま保存した時は customerPhone を送らず既存の番号を守る', async () => {
    rememberStaffIdentity(makeStaffIdentity())
    const onSave = vi.fn(async () => ({ saved: true }))

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell>
          <EditReservationDialog
            accountId="account-shibuya"
            allergyAccountId={null}
            staffRole="staff"
            reservation={makeReservation({ customer_phone: '***-****-5678' })}
            tables={sampleTables}
            courses={[priceStrippedCourse]}
            busy={false}
            canWrite
            onClose={vi.fn()}
            onSave={onSave}
            onCancelReservation={vi.fn()}
            onRestore={vi.fn()}
          />
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    const dialog = screen.getByRole('dialog')
    const dialogBody = dialog.querySelector('[data-window-body]') as HTMLElement
    const dialogFooter = dialog.querySelector('[data-window-actions]') as HTMLElement
    expect(within(dialogFooter).getByRole('button', { name: '予約を取り消す' })).toBeTruthy()
    expect(within(dialogFooter).getByRole('button', { name: 'キャンセル' })).toBeTruthy()
    expect(within(dialogFooter).getByRole('button', { name: '保存する' })).toBeTruthy()
    expect(within(dialogBody).queryByRole('button', { name: '保存する' })).toBeNull()

    const phoneField = screen.getByLabelText('電話番号') as HTMLInputElement
    expect(phoneField.value).toBe('')
    expect(phoneField.placeholder).toBe('現在 ***-****-5678')
    expect(screen.getByText('変える時だけ入力してください')).toBeTruthy()

    // 番号欄を触らず名前だけ直して保存すると customerPhone 鍵を送らない（D1の既存番号を上書きしない）
    fireEvent.change(screen.getByLabelText(/お名前/), { target: { value: '見本 山田太郎' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const firstPatch = onSave.mock.calls[0]![0]
    expect(firstPatch.customerName).toBe('見本 山田太郎')
    expect('customerPhone' in firstPatch).toBe(false)

    // 新しい番号を入力して保存したときだけ正規化した customerPhone を送る
    fireEvent.change(phoneField, { target: { value: '080-9999-1111' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
    const secondPatch = onSave.mock.calls[1]![0]
    expect(secondPatch.customerPhone).toBe('08099991111')
  })

  it('予約を入れるDrawerは選択状態の aria-pressed、6名以上の増減、名前未入力の理由表示、飛び込み時の翌日無効理由を保つ', async () => {
    const createSpy = vi.spyOn(restaurantTestApi, 'createReservation')
    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="account-shibuya"
        storeId="store-shibuya"
        tables={sampleTables}
        courses={[priceStrippedCourse]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '18:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '19:30' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    // 選択中状態は aria-pressed で伝わる
    expect(screen.getByRole('button', { name: '電話予約' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '2名' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '4名' }))
    expect(screen.getByRole('button', { name: '4名' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '2名' }).getAttribute('aria-pressed')).toBe('false')

    // 6名〜で増減ステッパーが開き、人数を増減できる
    fireEvent.click(screen.getByRole('button', { name: '6名〜' }))
    fireEvent.click(screen.getByRole('button', { name: '人数を1名増やす' }))
    expect(screen.getAllByText('7名').length).toBeGreaterThanOrEqual(1)
    fireEvent.click(screen.getByRole('button', { name: '人数を1名減らす' }))
    expect(screen.getAllByText('6名').length).toBeGreaterThanOrEqual(1)

    // 電話予約で名前が空のまま確定すると欄が赤くなり理由が出る
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }))
    expect(createSpy).not.toHaveBeenCalled()
    const nameInput = screen.getByLabelText('お名前')
    expect(nameInput.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('お名前を入力してください。')).toBeTruthy()

    // 名前を入力すると赤表示が消える
    fireEvent.change(nameInput, { target: { value: '見本 鈴木' } })
    expect(screen.queryByText('お名前を入力してください。')).toBeNull()

    // 飛び込み来店に切り替えると翌日は選べず、焦点で理由の吹き出しが出る
    fireEvent.click(screen.getByRole('button', { name: /いま来店（飛び込み）/ }))
    const tomorrowBtn = screen.getByRole('button', { name: /^明日/ })
    expect(tomorrowBtn.getAttribute('aria-disabled')).toBe('true')
    act(() => {
      fireEvent.focus(tomorrowBtn)
    })
    expect(screen.getByRole('tooltip').textContent).toBe('飛び込み来店は今日のみ選べます')
  })
})
