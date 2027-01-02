// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { STORE_DEVICE_PERMISSION_KEY, type AccountStyle } from '@line-crm/shared'
import { ApiError } from '@/lib/api'
import type { StoreCustomerPass } from '@/lib/restaurant-test-api'

const mocks = vi.hoisted(() => ({
  pathname: '/restaurant-test/reservations/passes',
  search: '',
  push: vi.fn(),
  replace: vi.fn(),
  style: 'restaurant' as AccountStyle,
  pastRestaurantReadable: true,
  listStores: vi.fn(),
  storeContext: vi.fn(),
  checkoutCustomers: vi.fn(),
  customerPasses: vi.fn(),
  useCustomerPass: vi.fn(),
  reverseCustomerPass: vi.fn(),
  verifyOperator: vi.fn(),
  staffMe: vi.fn(),
  staffList: vi.fn(),
  toasts: [] as string[],
}))

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(mocks.search),
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    back: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-shibuya',
    accounts: [{ id: 'account-shibuya', name: 'ビストロ 見本 本店', displayName: 'ビストロ 見本 本店' }],
    loading: false,
  }),
  useOptionalAccount: () => ({
    selectedAccountId: 'account-shibuya',
    accounts: [{ id: 'account-shibuya', name: 'ビストロ 見本 本店', displayName: 'ビストロ 見本 本店' }],
    loading: false,
  }),
}))

vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({
    status: 'ready',
    data: { style: mocks.style, styleSelected: true },
    stale: false,
    error: null,
    reload: vi.fn(),
  }),
}))

vi.mock('@/components/session-lost-notice', () => ({
  default: () => null,
}))

vi.mock('@/components/shared/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/shared/toast')>()
  return {
    ...actual,
    notifyToast: (msg: string) => {
      mocks.toasts.push(msg)
    },
    dismissAllToasts: vi.fn(),
  }
})

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: {
        ...actual.api.staff,
        me: (...args: unknown[]) => mocks.staffMe(...args),
        list: (...args: unknown[]) => mocks.staffList(...args),
      },
    },
  }
})

vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return {
    ...actual,
    restaurantTestApi: {
      ...actual.restaurantTestApi,
      listStores: (...args: unknown[]) => mocks.listStores(...args),
      storeContext: (...args: unknown[]) => mocks.storeContext(...args),
      checkoutCustomers: (...args: unknown[]) => mocks.checkoutCustomers(...args),
      customerPasses: (...args: unknown[]) => mocks.customerPasses(...args),
      useCustomerPass: (...args: unknown[]) => mocks.useCustomerPass(...args),
      reverseCustomerPass: (...args: unknown[]) => mocks.reverseCustomerPass(...args),
      verifyStoreDeviceOperator: (...args: unknown[]) => mocks.verifyOperator(...args),
    },
  }
})

import StoreDeviceShell from '@/components/layout/store-device-shell'
import StyleGate from '@/components/shared/style-gate'
import { StoreDeviceChromeProvider } from '@/components/shell/store-device-chrome'
import { PageChromeProvider } from '@/components/shell/page-chrome'
import ViewPermissionGate from '@/components/view-permission-gate'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import {
  clearStoreDeviceOperatorAndLock,
  setStoreDeviceOperator,
} from '@/lib/store-device-operator-state'
import StoreDeviceDetailDrawer from '@/v8/restaurant/reservations/store-device-detail-drawer'
import { at, reservation } from '@/v8/restaurant/booking-kit/test-data'
import StoreDevicePasses from './store-device-passes'

function setupStoreDeviceIdentity(readOnly = false) {
  window.localStorage.setItem(
    'lh_staff_permissions',
    JSON.stringify(readOnly ? [] : ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
  )
  window.localStorage.setItem(
    'lh_staff_view_permissions',
    JSON.stringify(
      readOnly
        ? ['/restaurant-test/reservations', '/restaurant-test/tables', STORE_DEVICE_PERMISSION_KEY]
        : ['/restaurant-test/tables'],
    ),
  )
  const identity = {
    id: 'staff-store-device',
    tenantId: 'tenant-1',
    name: '本店 iPad',
    email: null,
    role: 'staff' as const,
    hqRole: null,
    readOnly,
    isActive: true,
    accountScope: 'accounts' as const,
    permissionKeys: readOnly ? [] : ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    permissionViewKeys: readOnly
      ? ['/restaurant-test/reservations', '/restaurant-test/tables', STORE_DEVICE_PERMISSION_KEY]
      : ['/restaurant-test/tables'],
    viewPermissionKeys: readOnly
      ? ['/restaurant-test/reservations', '/restaurant-test/tables', STORE_DEVICE_PERMISSION_KEY]
      : ['/restaurant-test/tables'],
    notificationPreferences: {},
    inviteStatus: 'active' as const,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    assignedLineAccountId: 'account-shibuya',
    canAccessDescendantAccounts: false,
    scopedLineAccountIds: ['account-shibuya'],
  }
  rememberStaffIdentity(identity)
  mocks.staffMe.mockResolvedValue({ success: true, data: identity })
}

function setupAdminIdentity(readOnly = false) {
  window.localStorage.setItem('lh_staff_role', 'owner')
  const identity = {
    id: 'staff-owner',
    tenantId: 'tenant-1',
    name: '見本 オーナー',
    email: 'owner@example.test',
    role: 'owner' as const,
    hqRole: null,
    readOnly,
    isActive: true,
    accountScope: 'all' as const,
    permissionKeys: [],
    permissionViewKeys: [],
    viewPermissionKeys: [],
    notificationPreferences: {},
    inviteStatus: 'active' as const,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    assignedLineAccountId: null,
    canAccessDescendantAccounts: true,
    scopedLineAccountIds: [],
  }
  rememberStaffIdentity(identity)
  mocks.staffMe.mockResolvedValue({ success: true, data: identity })
}

function makePass(over: Partial<StoreCustomerPass> = {}): StoreCustomerPass {
  return {
    id: 'ent-lunch-1',
    name: '日替わりランチ 11回券',
    remaining: 5,
    valid_from: '2026-11-01T00:00:00.000Z',
    expires_at: '2027-04-30T14:59:59.000Z',
    status: 'active',
    billing_status: 'paid',
    version: 1,
    unusableReason: null,
    uses: [
      {
        id: 'op-use-1',
        entitlement_id: 'ent-lunch-1',
        created_at: '2026-12-28T03:15:00.000Z',
        operator_staff_id: 'operator-takahashi',
        remaining_before: 6,
        remaining_after: 5,
      },
    ],
    ...over,
  }
}

function renderInStoreShell(ui: React.ReactNode = <StoreDevicePasses />) {
  return render(
    <PageChromeProvider>
      <StoreDeviceChromeProvider>
        <ViewPermissionGate>
          <StoreDeviceShell>{ui}</StoreDeviceShell>
        </ViewPermissionGate>
      </StoreDeviceChromeProvider>
    </PageChromeProvider>,
  )
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearStoreDeviceOperatorAndLock()
  mocks.pathname = '/restaurant-test/reservations/passes'
  mocks.search = ''
  mocks.style = 'restaurant'
  mocks.pastRestaurantReadable = true
  mocks.toasts.length = 0
  mocks.push.mockReset()
  mocks.replace.mockReset()
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true })

  mocks.listStores.mockImplementation(async () => ({
    success: true,
    data: {
      organization: null,
      pastRestaurantReadable: mocks.pastRestaurantReadable,
      stores: [
        { id: 'store-shibuya', line_account_id: 'account-shibuya', name: 'ビストロ 見本 本店', code: 'MAIN', status: 'active' },
        { id: 'store-hanare', line_account_id: 'account-shibuya', name: 'ビストロ 見本 離れ', code: 'ANNEX', status: 'active' },
      ],
    },
  }))
  mocks.storeContext.mockResolvedValue({
    success: true,
    data: { selectedStore: { id: 'store-shibuya', name: 'ビストロ 見本 本店' } },
  })
  mocks.checkoutCustomers.mockResolvedValue({
    success: true,
    data: [
      {
        friendId: 'friend-taro',
        displayName: '見本 太郎',
        customerName: '見本 太郎',
        maskedPhone: '***-****-1234',
        reservationId: 'res-taro',
        tableLabel: 'T2',
        startsAt: '2026-12-28T09:00:00.000Z',
        status: 'visited',
      },
      {
        friendId: 'friend-hanako',
        displayName: '見本 花子',
        customerName: '見本 花子',
        maskedPhone: '***-****-5678',
        reservationId: 'res-hanako',
        tableLabel: 'T5',
        startsAt: '2026-12-28T10:00:00.000Z',
        status: 'visited',
      },
    ],
  })
  mocks.customerPasses.mockResolvedValue({
    success: true,
    data: [
      makePass(),
      makePass({
        id: 'ent-dinner-expired',
        name: '季節のディナー 4回券',
        remaining: 2,
        expires_at: '2026-11-30T14:59:59.000Z',
        unusableReason: 'expired',
        uses: [],
      }),
    ],
  })
  mocks.useCustomerPass.mockResolvedValue({
    success: true,
    data: {
      replayed: false,
      operation: {
        id: 'op-use-2',
        original_id: null,
        store_id: 'store-shibuya',
        friend_id: 'friend-taro',
        entitlement_id: 'ent-lunch-1',
        kind: 'use',
        remaining_before: 5,
        remaining_after: 4,
        created_at: '2026-12-28T04:00:00.000Z',
      },
    },
  })
  mocks.reverseCustomerPass.mockResolvedValue({
    success: true,
    data: {
      replayed: false,
      operation: {
        id: 'op-rev-1',
        original_id: 'op-use-1',
        store_id: 'store-shibuya',
        friend_id: 'friend-taro',
        entitlement_id: 'ent-lunch-1',
        kind: 'reverse',
        remaining_before: 5,
        remaining_after: 6,
        created_at: '2026-12-28T04:05:00.000Z',
      },
    },
  })
  mocks.staffList.mockResolvedValue({
    success: true,
    data: [{ id: 'operator-takahashi', name: '見本 スタッフ', isActive: true, isStoreDevice: false }],
  })
  mocks.verifyOperator.mockResolvedValue({
    success: true,
    data: { operator: { id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' } },
  })
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  clearStoreDeviceOperatorAndLock()
  vi.clearAllMocks()
})

describe('店舗用iPadの回数券利用画面', () => {
  it('失効した券は「残り 0 回」と出し、失効前の回数も分かる', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })
    mocks.customerPasses.mockResolvedValue({ success: true, data: [makePass({ id: 'ent-revoked', remaining: 3, status: 'revoked', unusableReason: 'revoked' })] })
    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))
    expect(await screen.findByText('残り 0 回（失効前は 3 回）')).toBeTruthy()
    expect(screen.queryByText('残り 3 回')).toBeNull()
  })

  it('予約詳細から遷移でき、使える券・使えない理由・期限後の取消不可注意を出して［1回使う］と uses.id からの［取り消す］ができる', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })

    // 予約詳細ドロワーの導線を確認
    const drawerView = render(
      <StoreDeviceDetailDrawer
        reservation={reservation('res-taro', {
          store_id: 'store-shibuya',
          customer_name: '見本 太郎',
          line_uid: 'U-taro',
          starts_at: at(0, 18),
          ends_at: at(0, 20),
        })}
        dayReservations={[]}
        accountId="account-shibuya"
        tables={[]}
        courses={[]}
        busy={false}
        canWrite
        onClose={() => {}}
        onCancel={() => {}}
        onRestore={() => {}}
        onEdit={() => {}}
      />,
    )
    const passLink = await screen.findByRole('link', { name: '回数券を確認・使う' })
    expect(passLink.getAttribute('href')).toContain('/restaurant-test/reservations/passes?')
    expect(passLink.getAttribute('href')).toContain('storeId=store-shibuya')
    expect(passLink.getAttribute('href')).toContain('reservationId=res-taro')
    cleanup()

    // 回数券利用画面を開く
    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))

    // 使える券と使えない券（期限切れの理由）が両方出る
    expect(await screen.findByRole('heading', { name: '日替わりランチ 11回券' })).toBeTruthy()
    expect(screen.getByText('残り 5 回')).toBeTruthy()
    expect(screen.getByRole('heading', { name: '季節のディナー 4回券' })).toBeTruthy()
    expect(screen.getByText(/有効期限（2026\/11\/30）を過ぎているため使えません/)).toBeTruthy()

    // ［1回使う］→ 確かめる窓に前後残数と期限切れ後取消不可の1行が出る
    fireEvent.click(screen.getByRole('button', { name: '1回使う' }))
    const useDialog = await screen.findByRole('dialog', { name: '回数券を 1 回使いますか？' })
    expect(useDialog.textContent).toContain('残り 5 回 → 使用後 4 回')
    expect(useDialog.textContent).toContain('有効期限を過ぎたあとは、使用の取り消しができません。')

    mocks.customerPasses.mockResolvedValueOnce({
      success: true,
      data: [makePass({ remaining: 4 })],
    })
    await act(async () => {
      fireEvent.click(within(useDialog).getByRole('button', { name: '1回使う' }))
    })
    expect(mocks.useCustomerPass).toHaveBeenCalledTimes(1)
    expect(mocks.useCustomerPass).toHaveBeenCalledWith(
      'account-shibuya',
      'ent-lunch-1',
      { storeId: 'store-shibuya', friendId: 'friend-taro' },
      expect.any(String),
    )
    expect(await screen.findByText('残り 4 回')).toBeTruthy()

    // 間違えた時の［取り消す］は uses[].id（op-use-1）を使う
    fireEvent.click(screen.getByRole('button', { name: '取り消す' }))
    const revDialog = await screen.findByRole('dialog', { name: '回数券の使用を取り消しますか？' })
    expect(revDialog.textContent).toContain('残り 4 回 → 取り消し後 5 回')
    await act(async () => {
      fireEvent.click(within(revDialog).getByRole('button', { name: '取り消す' }))
    })
    expect(mocks.reverseCustomerPass).toHaveBeenCalledWith(
      'account-shibuya',
      'ent-lunch-1',
      'op-use-1',
      { storeId: 'store-shibuya', friendId: 'friend-taro' },
      expect.any(String),
    )
  })

  it('確認ボタンを連打しても POST は 1 回しか送らない', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })

    let resolveUse!: (value: unknown) => void
    mocks.useCustomerPass.mockImplementationOnce(
      () => new Promise((resolve) => { resolveUse = resolve }),
    )

    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))
    fireEvent.click(await screen.findByRole('button', { name: '1回使う' }))
    const dialog = await screen.findByRole('dialog', { name: '回数券を 1 回使いますか？' })
    const confirmBtn = within(dialog).getByRole('button', { name: '1回使う' })

    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)

    expect(mocks.useCustomerPass).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveUse({
        success: true,
        data: { replayed: false, operation: { id: 'op-use-2', remaining_before: 5, remaining_after: 4 } },
      })
    })
  })

  it('通信失敗時は同じ Idempotency-Key を保持して［もう一度］で再送し、画面再読込時は勝手に再送せず先に一覧と使用記録を読み直す', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })

    mocks.useCustomerPass.mockRejectedValueOnce(new TypeError('Failed to fetch'))

    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))
    fireEvent.click(await screen.findByRole('button', { name: '1回使う' }))
    const dialog = await screen.findByRole('dialog', { name: '回数券を 1 回使いますか？' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '1回使う' }))
    })
    expect(mocks.useCustomerPass).toHaveBeenCalledTimes(1)
    const firstKey = mocks.useCustomerPass.mock.calls[0]?.[3] as string
    expect(firstKey).toBeTruthy()
    expect(within(dialog).getByRole('alert').textContent).toContain('通信に失敗したため')

    // ［もう一度］を押すと全く同じ Idempotency-Key で再送する
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'もう一度' }))
    })
    expect(mocks.useCustomerPass).toHaveBeenCalledTimes(2)
    expect(mocks.useCustomerPass.mock.calls[1]?.[3]).toBe(firstKey)

    // 次に、通信中断のまま画面全体が再読込されたケースを検証する
    cleanup()
    mocks.useCustomerPass.mockClear()
    mocks.customerPasses.mockClear()
    window.sessionStorage.setItem(
      'lh_store_pass_interrupted_v1',
      JSON.stringify({
        accountId: 'account-shibuya',
        storeId: 'store-shibuya',
        friendId: 'friend-taro',
        friendName: '見本 太郎',
        passName: '日替わりランチ 11回券',
        action: 'use',
      }),
    )

    renderInStoreShell()
    await waitFor(() => expect(mocks.customerPasses).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-taro'))
    expect(await screen.findByText(/最新の回数券一覧と使用記録を先に読み直しました/)).toBeTruthy()
    // 勝手に新しいキーで POST 再送していないこと
    expect(mocks.useCustomerPass).not.toHaveBeenCalled()
  })

  it('409 の 3 種類（使えない・元の枚数を超える・別の操作のキー）を別々の言葉と［一覧を読み直す］で案内する', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })

    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))
    await screen.findByRole('heading', { name: '日替わりランチ 11回券' })

    // 1. store_pass_unavailable
    mocks.useCustomerPass.mockRejectedValueOnce(new ApiError(409, 'unavailable', 'store_pass_unavailable'))
    fireEvent.click(screen.getByRole('button', { name: '1回使う' }))
    let dialog = await screen.findByRole('dialog', { name: '回数券を 1 回使いますか？' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '1回使う' })) })
    expect(within(dialog).getByRole('alert').textContent).toContain('この回数券は現在使えません')
    fireEvent.click(within(dialog).getByRole('button', { name: '一覧を読み直す' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 2. store_pass_restore_limit
    mocks.reverseCustomerPass.mockRejectedValueOnce(new ApiError(409, 'restore_limit', 'store_pass_restore_limit'))
    fireEvent.click(await screen.findByRole('button', { name: '取り消す' }))
    dialog = await screen.findByRole('dialog', { name: '回数券の使用を取り消しますか？' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' })) })
    expect(within(dialog).getByRole('alert').textContent).toContain('購入時の元の枚数を超えるため')
    expect(within(dialog).getByRole('alert').textContent).toContain('管理画面の友だち詳細')
    fireEvent.click(within(dialog).getByRole('button', { name: '一覧を読み直す' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // 3. idempotency_conflict
    mocks.useCustomerPass.mockRejectedValueOnce(new ApiError(409, 'conflict', 'idempotency_conflict'))
    fireEvent.click(await screen.findByRole('button', { name: '1回使う' }))
    dialog = await screen.findByRole('dialog', { name: '回数券を 1 回使いますか？' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '1回使う' })) })
    expect(within(dialog).getByRole('alert').textContent).toContain('同じ操作番号が別の操作で使われているため')
    fireEvent.click(within(dialog).getByRole('button', { name: '一覧を読み直す' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('読み込み失敗を「券なし」に見せず、［もう一度読み込む］で回復できる', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })
    mocks.customerPasses.mockRejectedValueOnce(new ApiError(500, '読み込みエラー'))

    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBeTruthy()
    expect(screen.queryByText('この店舗で持っている回数券はありません。')).toBeNull()
    expect(screen.queryByText('現在使える回数券はありません。')).toBeNull()

    fireEvent.click(within(alert).getByRole('button', { name: 'もう一度読み込む' }))
    expect(await screen.findByRole('heading', { name: '日替わりランチ 11回券' })).toBeTruthy()
  })

  it('お客さまを切り替えた瞬間に前の人の券を消し、遅れて届いた前の人の応答も出さない', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })

    let taroCallCount = 0
    let resolveLateTaro!: (value: unknown) => void
    let resolveHanako!: (value: unknown) => void
    mocks.customerPasses.mockImplementation((_acc: string, _store: string, friendId: string) => {
      if (friendId === 'friend-taro') {
        taroCallCount += 1
        if (taroCallCount === 1) {
          return Promise.resolve({
            success: true,
            data: [makePass({ id: 'ent-taro', name: '太郎さま専用 ランチ回数券' })],
          })
        }
        return new Promise((resolve) => { resolveLateTaro = resolve })
      }
      return new Promise((resolve) => { resolveHanako = resolve })
    })

    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))
    expect(await screen.findByRole('heading', { name: '太郎さま専用 ランチ回数券' })).toBeTruthy()

    // 花子さまへ切り替えた瞬間、花子さまの応答が届く前でも太郎さまの券は画面から消えている
    fireEvent.click(screen.getByRole('button', { name: /見本 花子/ }))
    expect(screen.queryByRole('heading', { name: '太郎さま専用 ランチ回数券' })).toBeNull()

    // もう一度太郎さま→すぐ花子さまへ切り替え、太郎さまの遅れた応答が後から届いても花子さまの画面に出ない
    fireEvent.click(screen.getByRole('button', { name: /見本 太郎/ }))
    fireEvent.click(screen.getByRole('button', { name: /見本 花子/ }))
    await act(async () => {
      resolveHanako({
        success: true,
        data: [makePass({ id: 'ent-hanako', name: '花子さま専用 ディナー回数券' })],
      })
    })
    expect(await screen.findByRole('heading', { name: '花子さま専用 ディナー回数券' })).toBeTruthy()

    await act(async () => {
      resolveLateTaro({
        success: true,
        data: [makePass({ id: 'ent-taro-late', name: '遅れて届いた太郎さまの回数券' })],
      })
    })
    expect(screen.queryByRole('heading', { name: '遅れて届いた太郎さまの回数券' })).toBeNull()
    expect(screen.getByRole('heading', { name: '花子さま専用 ディナー回数券' })).toBeTruthy()
  })

  it('閲覧のみの権限では［1回使う］［取り消す］に理由を添えてロックし、押しても送信しない', async () => {
    setupStoreDeviceIdentity(true)
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })

    renderInStoreShell()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))
    await screen.findByRole('heading', { name: '日替わりランチ 11回券' })

    const useBtn = screen.getByRole('button', { name: '1回使う' })
    const revBtn = screen.getByRole('button', { name: '取り消す' })
    expect(useBtn.getAttribute('aria-disabled')).toBe('true')
    expect(revBtn.getAttribute('aria-disabled')).toBe('true')

    fireEvent.click(useBtn)
    fireEvent.click(revBtn)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(mocks.useCustomerPass).not.toHaveBeenCalled()
    expect(mocks.reverseCustomerPass).not.toHaveBeenCalled()
  })

  it('飲食店から別スタイルへ変更した店でも、過去の予約・保有券がある場合は StyleGate を通って回数券を利用できる', async () => {
    setupAdminIdentity(false)
    mocks.style = 'ec'
    mocks.pastRestaurantReadable = true

    render(
      <PageChromeProvider>
        <StyleGate>
          <StoreDevicePasses />
        </StyleGate>
      </PageChromeProvider>,
    )

    expect(await screen.findByText(/飲食店だったころの予約を確かめるために開いています/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /見本 太郎/ }))
    expect(await screen.findByRole('heading', { name: '日替わりランチ 11回券' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '1回使う' }))
    const dialog = await screen.findByRole('dialog', { name: '回数券を 1 回使いますか？' })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: '1回使う' }))
    })
    expect(mocks.useCustomerPass).toHaveBeenCalledTimes(1)
  })

  it('予約IDが一致した時だけ自動選択し、複数予約の重複排除・取消予約・検索結果1件や中断印では別人を自動選択しない', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '見本 スタッフ', storeId: 'store-shibuya' })

    // (1) 同じ友だちの2件目の予約（res-taro-2）から遷移し、日別一覧には res-taro-1 しか無く、名前検索の先頭に同名の別人（friend-other-taro）が1件だけ返るケース
    mocks.search = 'storeId=store-shibuya&reservationId=res-taro-2&date=2026-12-28&q=%E8%A6%8B%E6%9C%AC%20%E5%A4%AA%E9%83%8E'
    mocks.checkoutCustomers.mockImplementation(async (_acc: string, params: { date?: string; q?: string }) => {
      if (params.q) {
        return {
          success: true,
          data: [
            {
              friendId: 'friend-other-taro',
              displayName: '見本 太郎',
              customerName: '見本 太郎（別人）',
              maskedPhone: '***-****-9999',
              reservationId: null,
              tableLabel: null,
              startsAt: null,
              status: null,
            },
          ],
        }
      }
      return {
        success: true,
        data: [
          {
            friendId: 'friend-taro',
            displayName: '見本 太郎',
            customerName: '見本 太郎',
            maskedPhone: '***-****-1234',
            reservationId: 'res-taro-1',
            tableLabel: 'T2',
            startsAt: '2026-12-28T09:00:00.000Z',
            status: 'visited',
          },
        ],
      }
    })

    renderInStoreShell()
    await waitFor(() => expect(mocks.checkoutCustomers).toHaveBeenCalled())
    // 予約IDが一致しない場合は誰の回数券も自動で読み込まない
    await new Promise((r) => setTimeout(r, 30))
    expect(mocks.customerPasses).not.toHaveBeenCalled()
    expect(await screen.findByText(/予約のお客さまを自動で特定できませんでした/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: '左の一覧からお客さまを選んでください' })).toBeTruthy()

    // 左の検索欄で1件だけ結果が出ても自動で選ばず、人が押して初めて選ばれる
    fireEvent.change(screen.getByLabelText('お名前・電話番号で探す'), { target: { value: '見本 太郎' } })
    fireEvent.click(screen.getByRole('button', { name: '探す' }))
    const searchCandidate = await screen.findByRole('button', { name: /9999/ })
    expect(searchCandidate.getAttribute('aria-pressed')).toBe('false')
    expect(mocks.customerPasses).not.toHaveBeenCalled()

    fireEvent.click(searchCandidate)
    await waitFor(() => expect(mocks.customerPasses).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-other-taro'))
    cleanup()

    // (2) 中断印の friendId が日別一覧に無いときも、名前検索の先頭の別人へフォールバックしない
    mocks.customerPasses.mockClear()
    mocks.search = ''
    window.sessionStorage.setItem(
      'lh_store_pass_interrupted_v1',
      JSON.stringify({
        accountId: 'account-shibuya',
        storeId: 'store-shibuya',
        friendId: 'friend-walkin-taro',
        friendName: '見本 太郎',
        passName: '日替わりランチ 11回券',
        action: 'use',
      }),
    )
    renderInStoreShell()
    await waitFor(() => expect(mocks.customerPasses).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-walkin-taro'))
    expect(mocks.customerPasses).not.toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-other-taro')
    cleanup()

    // (3) 予約詳細から来て reservationId が一致した時だけ、その予約の本人を自動選択する
    mocks.customerPasses.mockClear()
    mocks.search = 'storeId=store-shibuya&reservationId=res-taro-1&date=2026-12-28&q=%E8%A6%8B%E6%9C%AC%20%E5%A4%AA%E9%83%8E'
    renderInStoreShell()
    await waitFor(() => expect(mocks.customerPasses).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-taro'))
  })

  it('手動でお客さまを選んだ後は遅れて届いた自動検索や担当者選択コールバックで上書きせず、確認の窓を開いた後に人が変われば窓を閉じる', async () => {
    setupStoreDeviceIdentity()
    // 初期は担当者未選択にして、担当者選択待ちの間の顧客切り替えも検証する
    clearStoreDeviceOperatorAndLock()

    mocks.search = 'storeId=store-shibuya&reservationId=res-taro&date=2026-12-20&q=%E8%A6%8B%E6%9C%AC%20%E5%A4%AA%E9%83%8E'
    const todayCustomers = [
      {
        friendId: 'friend-taro',
        displayName: '見本 太郎',
        customerName: '見本 太郎',
        maskedPhone: '***-****-1234',
        reservationId: 'res-taro',
        tableLabel: 'T2',
        startsAt: '2026-12-20T09:00:00.000Z',
        status: 'visited',
      },
      {
        friendId: 'friend-hanako',
        displayName: '見本 花子',
        customerName: '見本 花子',
        maskedPhone: '***-****-5678',
        reservationId: 'res-hanako',
        tableLabel: 'T5',
        startsAt: '2026-12-20T10:00:00.000Z',
        status: 'visited',
      },
    ]

    let resolveSlowDeepLink!: (value: unknown) => void
    mocks.checkoutCustomers.mockImplementation((_acc: string, params: { date?: string }) => {
      // 予約詳細の指定日の自動引き当て通信だけを遅延させ、左の当日一覧は即座に返す
      if (params.date === '2026-12-20') {
        return new Promise((resolve) => { resolveSlowDeepLink = resolve })
      }
      return Promise.resolve({ success: true, data: todayCustomers })
    })

    renderInStoreShell()

    // 自動引き当てが完了する前に、スタッフが左一覧から「見本 花子」を手動で選ぶ
    const hanakoBtn = await screen.findByRole('button', { name: /見本 花子/ })
    fireEvent.click(hanakoBtn)
    await waitFor(() => expect(mocks.customerPasses).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-hanako'))
    expect(await screen.findByRole('heading', { name: '日替わりランチ 11回券' })).toBeTruthy()

    // 予約詳細の遅い自動取得が到着しても、手動選択した花子さまを維持する
    await act(async () => {
      resolveSlowDeepLink({ success: true, data: todayCustomers })
    })
    expect(mocks.customerPasses).not.toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-taro')
    expect(screen.getByRole('heading', { name: /見本 花子/ })).toBeTruthy()

    // 担当未選択のまま花子さまで［1回使う］を押し、担当者選択窓が出ている間に太郎さまへ切り替えてから担当者を選んでも、花子さまの確認窓は開かない
    fireEvent.click(screen.getByRole('button', { name: '1回使う' }))
    const opDialog = await screen.findByRole('dialog', { name: '担当を切り替える' })
    fireEvent.click(screen.getByRole('button', { name: /見本 太郎/ }))
    await waitFor(() => expect(mocks.customerPasses).toHaveBeenCalledWith('account-shibuya', 'store-shibuya', 'friend-taro'))
    fireEvent.click(await within(opDialog).findByRole('button', { name: /見本 スタッフ/ }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '担当を切り替える' })).toBeNull())
    expect(screen.queryByRole('dialog', { name: '回数券を 1 回使いますか？' })).toBeNull()

    // 太郎さまで確認の窓を開いた後（または通信失敗窓が開いている間）に花子さまへ切り替えたら、太郎さまの確認窓は即座に閉じる
    fireEvent.click(screen.getByRole('button', { name: '1回使う' }))
    const confirmDlg = await screen.findByRole('dialog', { name: '回数券を 1 回使いますか？' })
    expect(confirmDlg.textContent).toContain('見本 太郎')
    mocks.useCustomerPass.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await act(async () => {
      fireEvent.click(within(confirmDlg).getByRole('button', { name: '1回使う' }))
    })
    expect(screen.getByRole('dialog', { name: '回数券を 1 回使いますか？' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /見本 花子/ }))
    expect(screen.queryByRole('dialog', { name: '回数券を 1 回使いますか？' })).toBeNull()
  })

  it('iPad予約詳細ドロワーの［回数券を確認・使う］は他の行のボタンと同じく右端スロットに並ぶ', async () => {
    setupStoreDeviceIdentity()
    render(
      <StoreDeviceDetailDrawer
        reservation={reservation('res-taro', {
          store_id: 'store-shibuya',
          customer_name: '見本 太郎',
          customer_phone: '***-****-1234',
          line_uid: 'U-taro',
          table_id: 'table-2',
          table_label: 'T2',
          starts_at: at(0, 18),
          ends_at: at(0, 20),
        })}
        dayReservations={[]}
        accountId="account-shibuya"
        tables={[{ id: 'table-2', store_id: 'store-shibuya', code: 'T2', label: 'T2', seat_type: 'table', min_capacity: 1, max_capacity: 4, floor_x: 0, floor_y: 0, join_group: null, is_active: 1 }]}
        courses={[]}
        busy={false}
        canWrite
        onAssignTable={async () => true}
        onClose={() => {}}
        onCancel={() => {}}
        onRestore={() => {}}
        onEdit={() => {}}
      />,
    )

    const changeTableBtn = await screen.findByRole('button', { name: '卓を変更する' })
    const revealPhoneBtn = screen.getByRole('button', { name: '10秒だけ表示' })
    const passLink = screen.getByRole('link', { name: '回数券を確認・使う' })

    // 卓変更・電話表示と同じく dd の先頭ではなく末尾側（左に先頭要素がある状態）に配置され、space-between で右端にそろう
    expect(changeTableBtn.parentElement?.tagName).toBe('DD')
    expect(changeTableBtn.previousElementSibling).not.toBeNull()
    expect(revealPhoneBtn.parentElement?.tagName).toBe('DD')
    expect(revealPhoneBtn.previousElementSibling).not.toBeNull()
    expect(passLink.parentElement?.tagName).toBe('DD')
    expect(passLink.previousElementSibling).not.toBeNull()
  })
})
