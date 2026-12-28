// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { STORE_DEVICE_PERMISSION_KEY } from '@line-crm/shared'

const mocks = vi.hoisted(() => ({
  pathname: '/visit-stamps',
  push: vi.fn(),
  replace: vi.fn(),
  listStores: vi.fn(),
  storeContext: vi.fn(),
  checkoutCustomers: vi.fn(),
  customerCoupons: vi.fn(),
  useCustomerCoupon: vi.fn(),
  verifyOperator: vi.fn(),
  staffMe: vi.fn(),
  staffList: vi.fn(),
  cards: vi.fn(),
  grant: vi.fn(),
  wallet: vi.fn(),
  issues: vi.fn(),
  current: vi.fn(),
  issueStaffQr: vi.fn(),
  staffQrStatus: vi.fn(),
  revokeStaffQr: vi.fn(),
  toasts: [] as string[],
}))

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    back: vi.fn(),
    refresh: vi.fn(),
  }),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-shibuya',
    accounts: [{ id: 'account-shibuya', name: '見本 渋谷店', displayName: '見本 渋谷店' }],
    loading: false,
  }),
  useOptionalAccount: () => ({
    selectedAccountId: 'account-shibuya',
    accounts: [{ id: 'account-shibuya', name: '見本 渋谷店', displayName: '見本 渋谷店' }],
    loading: false,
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
      customerCoupons: (...args: unknown[]) => mocks.customerCoupons(...args),
      useCustomerCoupon: (...args: unknown[]) => mocks.useCustomerCoupon(...args),
      verifyStoreDeviceOperator: (...args: unknown[]) => mocks.verifyOperator(...args),
    },
  }
})

vi.mock('@/lib/visit-stamps-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/visit-stamps-api')>()
  return {
    ...actual,
    visitStampsApi: {
      ...actual.visitStampsApi,
      cards: (...args: unknown[]) => mocks.cards(...args),
      grant: (...args: unknown[]) => mocks.grant(...args),
      wallet: (...args: unknown[]) => mocks.wallet(...args),
      current: (...args: unknown[]) => mocks.current(...args),
      issueStaffQr: (...args: unknown[]) => mocks.issueStaffQr(...args),
      staffQrStatus: (...args: unknown[]) => mocks.staffQrStatus(...args),
      revokeStaffQr: (...args: unknown[]) => mocks.revokeStaffQr(...args),
    },
    visitStampMilestoneApi: {
      ...actual.visitStampMilestoneApi,
      wallet: (...args: unknown[]) => mocks.wallet(...args),
      issues: (...args: unknown[]) => mocks.issues(...args),
    },
  }
})

import StoreDeviceShell from '@/components/layout/store-device-shell'
import { StoreDeviceChromeProvider } from '@/components/shell/store-device-chrome'
import { PageChromeProvider } from '@/components/shell/page-chrome'
import ViewPermissionGate from '@/components/view-permission-gate'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import {
  clearStoreDeviceOperatorAndLock,
  setStoreDeviceOperator,
} from '@/lib/store-device-operator-state'
import { forgetUnsettledWrites } from '@/v8/visit-stamps/unsettled-writes'
import { forgetCouponUnsettledWrites } from '@/lib/store-device-checkout'
import VisitStampsV8 from '@/v8/visit-stamps/visit-stamps'
import CouponsListV8 from '@/v8/coupons/list'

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
    name: '渋谷店 iPad',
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

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearStoreDeviceOperatorAndLock()
  forgetUnsettledWrites()
  forgetCouponUnsettledWrites()
  mocks.toasts.length = 0
  mocks.push.mockReset()
  mocks.replace.mockReset()
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true })

  mocks.listStores.mockResolvedValue({
    success: true,
    data: {
      organization: null,
      stores: [{ id: 'store-shibuya', name: '見本 渋谷店', code: 'SHIBUYA', status: 'active' }],
    },
  })
  mocks.storeContext.mockResolvedValue({
    success: true,
    data: { selectedStore: { id: 'store-shibuya', name: '見本 渋谷店' } },
  })
  mocks.checkoutCustomers.mockResolvedValue({
    success: true,
    data: [
      {
        friendId: 'friend-yamada',
        displayName: '山田 見本',
        customerName: '山田 見本',
        maskedPhone: '***-****-5678',
        reservationId: 'res-yamada',
        tableLabel: 'T4',
        startsAt: '2026-10-01T10:00:00.000Z',
        status: 'visited',
      },
    ],
  })
  mocks.cards.mockResolvedValue({
    success: true,
    milestoneEnabled: true,
    data: [
      {
        id: 'card-shibuya',
        name: '見本 来店スタンプ',
        accountIds: ['account-shibuya'],
        active: true,
        version: 1,
        rewardRule: 'milestone',
        settings: {
          mode: 'amount',
          amountUnit: 1000,
          maxPerVisit: 5,
          firstVisitBonus: 0,
          expiryMonths: 6,
          timezone: 'Asia/Tokyo',
          slotCount: 10,
          stackingOrder: 'bonus_then_multipliers',
          expiryBasis: 'last_visit',
          expiryReminder: 'none',
          completion: 'repeat',
          receiptBonus: 0,
          instructions: 'お会計時にスタッフへお声がけください',
          stampInterval: { mode: 'none' },
          multipliers: [],
          rankMultipliers: [],
          rewards: [
            { id: 'r-5', name: '季節のデザート1品', stamps: 5 },
            { id: 'r-10', name: 'コース1,000円引き', stamps: 10 },
          ],
        },
      },
    ],
  })
  mocks.wallet.mockResolvedValue({
    success: true,
    data: {
      wallet: {
        cardId: 'card-shibuya',
        friendId: 'friend-yamada',
        balance: 3,
        earnedTotal: 13,
        expiresAt: '2027-04-01T00:00:00.000Z',
        rewardRule: 'milestone',
        issuedCardId: 'issue-2',
        ordinal: 2,
        issuedStatus: 'open',
        progress: 3,
        slotCount: 10,
        rewardGroups: [
          {
            stamps: 5,
            status: 'unreached',
            rewards: [{ id: 'r-5', name: '季節のデザート1品', stamps: 5 }],
          },
          {
            stamps: 10,
            status: 'unreached',
            rewards: [{ id: 'r-10', name: 'コース1,000円引き', stamps: 10 }],
          },
        ],
      },
      entries: [],
    },
  })
  mocks.issues.mockResolvedValue({
    success: true,
    data: {
      items: [
        {
          cardId: 'card-shibuya',
          editionId: 'ed-1',
          issuedCardId: 'issue-1',
          ordinal: 1,
          progress: 10,
          slotCount: 10,
          balance: 10,
          expiresAt: '2027-02-01T00:00:00.000Z',
          issuedAt: '2026-08-01T00:00:00.000Z',
          status: 'closed',
          revision: 1,
          rewardGroups: [
            {
              stamps: 5,
              status: 'used',
              selectedRewardId: 'r-5',
              redemptionId: 'red-1',
              rewards: [{ id: 'r-5', name: '季節のデザート1品', stamps: 5 }],
            },
            {
              stamps: 10,
              status: 'available',
              selectedRewardId: null,
              redemptionId: null,
              rewards: [{ id: 'r-10', name: 'コース1,000円引き', stamps: 10 }],
            },
          ],
        },
      ],
      nextCursor: null,
    },
  })
  mocks.customerCoupons.mockResolvedValue({
    success: true,
    data: {
      usable: [
        {
          id: 'coupon-drink',
          receiptId: 'rcpt-1',
          state: 'usable',
          title: '乾杯ドリンク1杯サービス',
          kindLabel: 'プレゼント',
          countLabel: '1回限り',
          benefit: '乾杯ドリンク1杯無料',
          beforePrice: '',
          conditions: 'ディナータイムのみ',
          code: '',
          instructions: 'お会計時にご提示ください',
          imageUrl: '',
          periodShort: '12/31 まで',
          periodLong: '2026/09/01 〜 2026/12/31',
          startShort: '9/1',
          daysLeft: 91,
          usedCount: 0,
          remainingUses: 1,
          lastUsedAt: null,
          receivedAt: '2026-09-15T10:00:00+09:00',
        },
      ],
      past: [],
    },
  })
  mocks.staffList.mockResolvedValue({
    success: true,
    data: [{ id: 'operator-takahashi', name: '高橋', isActive: true, isStoreDevice: false }],
  })
  mocks.verifyOperator.mockResolvedValue({
    success: true,
    data: { operator: { id: 'operator-takahashi', name: '高橋', storeId: 'store-shibuya' } },
  })
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  clearStoreDeviceOperatorAndLock()
})

function renderInStoreShell(ui: React.ReactNode) {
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

describe('店舗共用端末の来店スタンプ押印・クーポン消込画面', () => {
  it('左上の≡メニューに予約台帳・来店スタンプ・クーポンの3項目だけを出し、設定や配信の画面はViewPermissionGateで遮断する', async () => {
    setupStoreDeviceIdentity()
    mocks.pathname = '/visit-stamps'

    renderInStoreShell(<VisitStampsV8 />)

    fireEvent.click(await screen.findByRole('button', { name: 'メニューを開く' }))
    const nav = await screen.findByRole('navigation', { name: '店舗端末メニュー' })
    expect(within(nav).getByRole('button', { name: '予約台帳' })).toBeTruthy()
    expect(within(nav).getByRole('button', { name: '来店スタンプ' }).getAttribute('aria-current')).toBe('page')
    expect(within(nav).getByRole('button', { name: 'クーポン' })).toBeTruthy()
    expect(within(nav).queryByText(/設定|配信|売上/)).toBeNull()

    fireEvent.click(within(nav).getByRole('button', { name: 'クーポン' }))
    expect(mocks.push).toHaveBeenCalledWith('/coupons')

    cleanup()
    mocks.pathname = '/coupons/edit'
    renderInStoreShell(<div>編集画面</div>)
    expect(await screen.findByText('この端末ではこの画面を開けません')).toBeTruthy()
  })

  it('来店スタンプ画面は設定や取消を出さず、共通のgrantPlacementNoteの文言で知らせ、通信途絶時は自動再送せず同じrequestIdで確かめる', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '高橋', storeId: 'store-shibuya' })
    mocks.pathname = '/visit-stamps'

    renderInStoreShell(<VisitStampsV8 />)

    // 設定タブや取消入口・会計金額入力は一切出ない
    const customerBtn = await screen.findByRole('button', { name: /山田 見本/ })
    expect(screen.queryByText('カードの設定')).toBeNull()
    expect(screen.queryByText('店員の暗証番号')).toBeNull()
    expect(screen.queryByText(/取り消/)).toBeNull()

    // QR を出すを押しても「会計の金額で」の切替は出ず個数指定のみ
    fireEvent.click(screen.getByRole('button', { name: /QR を出す/ }))
    const qrDialog = await screen.findByRole('dialog', { name: /QR を出す/ })
    expect(within(qrDialog).queryByText('会計の金額で')).toBeNull()
    fireEvent.click(within(qrDialog).getByRole('button', { name: 'キャンセル' }))

    // お客さまを選んで3個にする（前のカードの特典文言はお客さま画面と同じ言い方）
    fireEvent.click(customerBtn)
    await screen.findByText(/2枚目/)
    expect(await screen.findByText('前のカードで使える特典 1件')).toBeTruthy()
    expect(screen.queryByText(/ほかカードの特典/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '1個ふやす' }))
    fireEvent.click(screen.getByRole('button', { name: '1個ふやす' }))

    // 1回目は通信断（結果不明）にする → 自動再送せず、確かめるボタンで同じ requestId を使う
    mocks.grant.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const pressBtn = screen.getByRole('button', { name: /スタンプを押す|押印を足す/ })
    fireEvent.click(pressBtn)
    fireEvent.click(pressBtn) // 二重押ししても1回しか飛ばない
    await waitFor(() => expect(mocks.grant).toHaveBeenCalledTimes(1))
    const firstRequestId = (mocks.grant.mock.calls[0]?.[1] as { requestId: string }).requestId
    expect(firstRequestId).toBeTruthy()
    expect(mocks.toasts).toEqual([])

    // 結果不明の案内から再確認すると同じ requestId で送信され、どのカードに何個付いたかの共通文が出る
    mocks.grant.mockResolvedValueOnce({
      success: true,
      data: {
        cardId: 'card-shibuya',
        friendId: 'friend-yamada',
        balance: 2,
        earnedTotal: 16,
        expiresAt: null,
        grantedTo: [
          { ordinal: 1, count: 1, current: false },
          { ordinal: 2, count: 2, current: true },
        ],
      },
    })
    const retryBtn = await screen.findByRole('button', { name: /確かめる/ })
    await act(async () => {
      fireEvent.click(retryBtn)
    })
    await waitFor(() => expect(mocks.grant).toHaveBeenCalledTimes(2))
    const secondRequestId = (mocks.grant.mock.calls[1]?.[1] as { requestId: string }).requestId
    expect(secondRequestId).toBe(firstRequestId)
    expect(mocks.toasts).toContain('3 個 押しました。1枚目のカードに1個、今のカード（2枚目）に2個付きました。')
  })

  it('クーポン画面は作成・停止・取消を出さず、確認後に同じrequestIdで1回だけ使用し、通信断中は使用操作をロックする', async () => {
    setupStoreDeviceIdentity()
    setStoreDeviceOperator({ id: 'operator-takahashi', name: '高橋', storeId: 'store-shibuya' })
    mocks.pathname = '/coupons'

    renderInStoreShell(<CouponsListV8 />)

    const customerBtn = await screen.findByRole('button', { name: /山田 見本/ })
    expect(screen.queryByText('公開を止める')).toBeNull()
    expect(screen.queryByText('一斉配信で使う')).toBeNull()

    fireEvent.click(customerBtn)
    await screen.findByText('乾杯ドリンク1杯サービス')
    expect(screen.queryByText('取り消す')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'このクーポンを使う' }))
    const confirmDialog = await screen.findByRole('dialog', { name: /このクーポンを使用済みにしますか/ })

    // 1回目は通信断（結果不明）→ 二重押ししても1回だけ送信し、自動再送しない
    mocks.useCustomerCoupon.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const confirmBtn = within(confirmDialog).getByRole('button', { name: '使う' })
    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)
    await waitFor(() => expect(mocks.useCustomerCoupon).toHaveBeenCalledTimes(1))
    const firstReqId = (mocks.useCustomerCoupon.mock.calls[0]?.[2] as { requestId: string }).requestId

    // 確かめる操作で同じ requestId が再送される
    mocks.useCustomerCoupon.mockResolvedValueOnce({
      success: true,
      data: {
        message: 'クーポンの使用を記録しました',
        replayed: true,
        usedAt: '2026-10-01 18:15:00',
        coupon: null,
      },
    })
    const verifyBtn = await screen.findByRole('button', { name: /確かめる/ })
    await act(async () => {
      fireEvent.click(verifyBtn)
    })
    await waitFor(() => expect(mocks.useCustomerCoupon).toHaveBeenCalledTimes(2))
    const secondReqId = (mocks.useCustomerCoupon.mock.calls[1]?.[2] as { requestId: string }).requestId
    expect(secondReqId).toBe(firstReqId)
    expect(mocks.toasts).toContain('クーポンの使用を記録しました')

    // オフラインになると書き込みボタンは理由付きで押せなくなる
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false })
    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    await screen.findByText(/通信が切れています/)
    const offlineUseBtn = screen.getByRole('button', { name: 'このクーポンを使う' })
    expect(
      offlineUseBtn.hasAttribute('disabled') || offlineUseBtn.getAttribute('aria-disabled') === 'true',
    ).toBe(true)
  })

  it('担当者未選択のときは押印・クーポン消込の前に担当者選択を求めてサーバー検証後に実行し、電話番号下4桁検索も動く', async () => {
    setupStoreDeviceIdentity()
    clearStoreDeviceOperatorAndLock()
    mocks.pathname = '/visit-stamps'

    renderInStoreShell(<VisitStampsV8 />)

    const searchField = await screen.findByRole('textbox', { name: 'お名前・電話番号で探す' })
    expect(searchField.getAttribute('placeholder')).toBe('名前・電話番号')
    fireEvent.change(searchField, { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: '探す' }))
    expect(await screen.findByText(/2文字以上/)).toBeTruthy()

    fireEvent.change(searchField, { target: { value: '5678' } })
    fireEvent.click(screen.getByRole('button', { name: '探す' }))
    await waitFor(() =>
      expect(mocks.checkoutCustomers).toHaveBeenCalledWith('account-shibuya', {
        storeId: 'store-shibuya',
        q: '5678',
      }),
    )

    fireEvent.click(await screen.findByRole('button', { name: /山田 見本/ }))
    await screen.findByText(/2枚目/)

    mocks.grant.mockResolvedValueOnce({
      success: true,
      data: {
        cardId: 'card-shibuya',
        friendId: 'friend-yamada',
        balance: 4,
        earnedTotal: 14,
        expiresAt: null,
        grantedTo: [{ ordinal: 2, count: 1, current: true }],
      },
    })

    // 担当未選択のまま押すと grant は呼ばれず、担当者選択ダイアログが出る
    fireEvent.click(screen.getByRole('button', { name: /スタンプを押す/ }))
    expect(mocks.grant).not.toHaveBeenCalled()
    const picker = await screen.findByRole('dialog', { name: '担当を切り替える' })
    fireEvent.click(await within(picker).findByRole('button', { name: '高橋' }))

    await waitFor(() =>
      expect(mocks.verifyOperator).toHaveBeenCalledWith(
        'account-shibuya',
        'store-shibuya',
        'operator-takahashi',
      ),
    )
    await waitFor(() => expect(mocks.grant).toHaveBeenCalledTimes(1))
    expect(mocks.toasts).toContain('1 個 押しました。')
  })
})

it('共用端末でも未発行の友だちの前のカードはなしにする', async () => {
 setupStoreDeviceIdentity()
 setStoreDeviceOperator({id:'operator-takahashi',name:'高橋',storeId:'store-shibuya'})
 mocks.pathname='/visit-stamps'
 mocks.wallet.mockResolvedValue({success:true,data:{wallet:{cardId:'card-shibuya',friendId:'friend-yamada',balance:0,earnedTotal:0,expiresAt:null,rewardRule:'milestone',progress:0,slotCount:10,rewardGroups:[]}}})
 mocks.issues.mockRejectedValue(new Error('カードが見つかりません'))
 renderInStoreShell(<VisitStampsV8 />)
 fireEvent.click(await screen.findByRole('button',{name:/山田 見本/}))
 expect(await screen.findByText('前のカード：なし')).toBeTruthy()
 expect(mocks.issues).not.toHaveBeenCalled()
})
