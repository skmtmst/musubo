// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { STORE_DEVICE_PERMISSION_KEY } from '@line-crm/shared'
import StoreDeviceShell from '@/components/layout/store-device-shell'
import LineAccountEntryGate from '@/components/line-account-entry-gate'
import { StoreDeviceChromeProvider } from '@/components/shell/store-device-chrome'
import {
  forgetStaffIdentity,
  rememberStaffIdentity,
} from '@/lib/staff-identity-state'
import {
  clearStoreDeviceOperatorAndLock,
  setStoreDeviceLockReason,
  setStoreDevicePendingLogout,
} from '@/lib/store-device-operator-state'
import {
  notifyStoreDeviceServerTouchIfDue,
  resetStoreDeviceServerTouchStateForTest,
  revokeStoreDeviceServerSession,
} from '@/lib/store-device-session-revoke'
import { EditReservationDialog } from './dialogs'
import StoreDeviceIntakeDrawer from './store-device-intake-drawer'
import RestaurantShell from '@/v8/restaurant/booking-kit/shell'
import { restaurantTestApi, type RestaurantReservation } from '@/lib/restaurant-test-api'

const mockLogout = vi.fn(async () => undefined)

vi.mock('next/navigation', () => ({
  usePathname: () => '/restaurant-test/reservations',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    accounts: [{ id: 'acc-1', name: '見本 渋谷店', channelId: 'ch-1', isActive: true }],
    selectedAccountId: 'acc-1',
    selectedAccount: { id: 'acc-1', name: '見本 渋谷店' },
    setSelectedAccountId: vi.fn(),
    clearSelectedAccountId: vi.fn(),
    refreshAccounts: vi.fn(),
    loading: false,
    error: null,
    refreshing: false,
  }),
  useOptionalAccount: () => null,
}))

vi.mock('@/lib/logout', () => ({
  logoutAndGoToLogin: (...args: unknown[]) => mockLogout(...args),
}))

const SAMPLE_RESERVATION: RestaurantReservation = {
  id: 'res-1',
  store_id: 'store-1',
  store_name: '見本 渋谷店',
  source: 'phone',
  external_id: 'ext-1',
  customer_name: '佐藤 健',
  customer_phone: '090-****-1234',
  line_uid: null,
  guest_count: 2,
  starts_at: '2026-10-01T09:00:00.000Z',
  ends_at: '2026-10-01T11:00:00.000Z',
  table_id: 't1',
  table_label: 'T1',
  course_id: null,
  course_name: null,
  status: 'confirmed',
  allergy_note: null,
  allergies: [],
  note: null,
  staff_memo: null,
  cancel_reason: null,
  inbound_email_id: null,
  media_id: null,
  hold_expires_at: null,
  departed_at: null,
  arrived_at: null,
  created_at: '2026-10-01T01:00:00.000Z',
  updated_at: '2026-10-01T01:00:00.000Z',
  customer_version: 1,
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  sessionStorage.setItem('lh_admin_session_fallback', 'test-device-session')
  clearStoreDeviceOperatorAndLock()
  localStorage.setItem('lh_store_device_revoke_target', 'a'.repeat(64))
  resetStoreDeviceServerTouchStateForTest()
  forgetStaffIdentity()
  mockLogout.mockClear()
  localStorage.setItem(
    'lh_staff_permissions',
    JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
  )
  rememberStaffIdentity({
    id: 'staff-device-1',
    name: '渋谷店 iPad',
    role: 'staff',
    readOnly: false,
    permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    permissionViewKeys: [],
  })
})

afterEach(() => {
  cleanup()
  clearStoreDeviceOperatorAndLock()
  resetStoreDeviceServerTouchStateForTest()
  forgetStaffIdentity()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('対象のないロック画面で通信断中に解除を押しても復帰後に自動でログインへ進む', async () => {
  localStorage.removeItem('lh_store_device_revoke_target')
  setStoreDeviceLockReason('manual')
  setStoreDevicePendingLogout(false)
  let online = false
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (!online) throw new TypeError('offline')
    return new Response('{}', {status:401})
  }))
  render(<StoreDeviceChromeProvider><StoreDeviceShell><div data-testid="private-ledger">台帳</div></StoreDeviceShell></StoreDeviceChromeProvider>)
  await act(async () => { fireEvent.click(screen.getByRole('button', {name:/再ログインして解除/})) })
  expect(mockLogout).not.toHaveBeenCalled()
  expect(screen.queryByTestId('private-ledger')).toBeNull()
  online = true
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(mockLogout).toHaveBeenCalledWith('/login', true)
})

describe('店舗共用端末の画面ロック・タブ間同期・編集窓フック順の守り', () => {
  it('EditReservationDialog は同じインスタンスで reservation が null→あり→null と切り替わってもフック数エラーにならない', () => {
    const props = {
      accountId: 'acc-1',
      tables: [],
      courses: [],
      busy: false,
      canWrite: true,
      onClose: vi.fn(),
      onSave: vi.fn(),
      onCancelReservation: vi.fn(),
      onRestore: vi.fn(),
    }

    const { rerender } = render(
      <EditReservationDialog {...props} reservation={null} />,
    )
    expect(screen.queryByRole('dialog')).toBeNull()

    expect(() => {
      rerender(
        <EditReservationDialog {...props} reservation={SAMPLE_RESERVATION} />,
      )
    }).not.toThrow()
    expect(screen.getByRole('dialog')).toBeTruthy()

    expect(() => {
      rerender(
        <EditReservationDialog {...props} reservation={null} />,
      )
    }).not.toThrow()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ロック時にサーバーのログアウト口を呼び、localStorage と storage イベントで別タブも同時にロックする', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { sessionTarget: 'a'.repeat(64) } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell>
          <div data-testid="secret-ledger">佐藤 健 さまの予約台帳</div>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )
    expect(screen.getByTestId('secret-ledger')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'メニューを開く' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /画面をロック/ }))
    })

    // ロックと同時に POST /api/auth/logout が呼ばれ、予約台帳がDOMから外れる
    expect(screen.queryByTestId('secret-ledger')).toBeNull()
    expect(
      fetchSpy.mock.calls.some(
        ([url, init]) =>
          String(url).includes('/api/auth/logout?sessionTarget=')
          && (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toBe(true)
    expect(localStorage.getItem('lh_store_device_locked')).toBe('manual')
  })

  it('別タブでロックされた storage イベントや、最後の操作から30分超で画面を開いた時に即ロックし、オフライン時ロックは復旧時に先にサーバーセッションを消す', async () => {
    let online = false
    const fetchSpy = vi.fn(async (url:string) => {
      if (!online) throw new TypeError('Failed to fetch')
      if(url.endsWith('/api/auth/session')) return new Response('{}',{status:401})
      return new Response(JSON.stringify({ success: true, data: { sessionTarget: 'a'.repeat(64) } }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    // 最後の操作時刻が31分前の状態で新しいタブを開いた場合、最初からロック画面になる
    const staleLastActive = Date.now() - 31 * 60_000
    localStorage.setItem('lh_store_device_last_active_at', String(staleLastActive))

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <div data-testid="secret-ledger">佐藤 健 さまの予約台帳</div>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    // オフラインでログアウト通信が失敗しても、画面の中身は即座に隠れる
    expect(screen.queryByTestId('secret-ledger')).toBeNull()
    expect(screen.getByText(/30分間操作がなかったため画面をロックしました/)).toBeTruthy()
    expect(localStorage.getItem('lh_store_device_pending_logout')).toBe('1')

    // オフラインのまま「再ログインして解除」を押しても、サーバー側の失効が完了するまでログインへ飛ばず保留する
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /再ログインして解除/ }))
    })
    expect(mockLogout).not.toHaveBeenCalled()

    // 通信が戻ったら先に POST /api/auth/logout でサーバーのセッションを消してから再ログインへ移る
    online = true
    const logoutCallsBeforeOnline = fetchSpy.mock.calls.length
    await act(async () => {
      window.dispatchEvent(new Event('online'))
    })
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(logoutCallsBeforeOnline)
    expect(localStorage.getItem('lh_store_device_pending_logout')).toBeNull()
    expect(mockLogout).toHaveBeenCalledWith('/login', true)
  })

  it('別タブからの storage イベントと戻るボタンの bfcache 復元（pageshow persisted）でも前の予約画面を残さない', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ success: true, data: { sessionTarget: 'a'.repeat(64) } }), { status: 200 })),
    )

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell>
          <div data-testid="secret-ledger">佐藤 健 さまの予約台帳</div>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )
    expect(screen.getByTestId('secret-ledger')).toBeTruthy()

    // 別タブでロックが書かれた storage イベントで同時にロック画面へ切り替わる
    localStorage.setItem('lh_store_device_locked', 'manual')
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'lh_store_device_locked',
          newValue: 'manual',
        }),
      )
    })
    expect(screen.queryByTestId('secret-ledger')).toBeNull()

    // ロック解除後にログアウト済み状態で bfcache（persisted: true）から戻っても予約画面を出さない
    cleanup()
    clearStoreDeviceOperatorAndLock()
    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell>
          <div data-testid="secret-ledger">佐藤 健 さまの予約台帳</div>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )
    expect(screen.getByTestId('secret-ledger')).toBeTruthy()

    localStorage.removeItem('lh_staff_permissions')
    await act(async () => {
      const pageShow = new Event('pageshow')
      Object.defineProperty(pageShow, 'persisted', { value: true })
      window.dispatchEvent(pageShow)
    })
    expect(screen.queryByTestId('secret-ledger')).toBeNull()
  })

  it('店舗端末では RestaurantShell が snapshot ではなく reservationsLedger を呼び、受付Drawer は customerHistory を呼ばずに候補の visitCount を使う', async () => {
    const snapshotSpy = vi.spyOn(restaurantTestApi, 'snapshot').mockResolvedValue({
      success: true,
      data: {
        environment: 'staging_test',
        integrationPolicy: 'inbound_only',
        organization: { id: 'org-1', account_id: 'acc-1', tenant_id: null, tenant_name: null, name: '見本', status: 'active' },
        stores: [],
        memberships: [],
        approvals: [],
        reservations: [],
        reservationTotal: 0,
        tables: [],
        inventory: [],
        menuItems: [],
        connectors: [],
        reviews: [],
        posts: [],
        lineFlows: [],
      },
    })
    const ledgerSpy = vi.spyOn(restaurantTestApi, 'reservationsLedger').mockResolvedValue({
      success: true,
      data: {
        environment: 'staging_test',
        integrationPolicy: 'inbound_only',
        organization: { id: 'org-1', account_id: 'acc-1', tenant_id: null, tenant_name: null, name: '見本', status: 'active' },
        stores: [],
        memberships: [],
        approvals: [],
        reservations: [],
        reservationTotal: 0,
        tables: [],
        inventory: [],
        menuItems: [],
        connectors: [],
        reviews: [],
        posts: [],
        lineFlows: [],
      },
    })

    await act(async () => {
      render(
        <RestaurantShell boardId="ipad-test" title="予約台帳" description="" bare pageChrome={false}>
          {() => <div>中身</div>}
        </RestaurantShell>,
      )
    })
    expect(ledgerSpy).toHaveBeenCalled()
    expect(snapshotSpy).not.toHaveBeenCalled()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const searchSpy = vi.spyOn(restaurantTestApi, 'customerSearch').mockResolvedValue({
      success: true,
      data: [
        {
          name: '見本 佐藤',
          phone: '090-****-4321',
          lineUid: 'U_SATO',
          friendAllergyState: 'none',
          friendAllergyValues: [],
          visitCount: 4,
        },
      ],
    })
    const historySpy = vi.spyOn(restaurantTestApi, 'customerHistory').mockResolvedValue({
      success: true,
      data: { visitCount: 4, visits: [] },
    })

    render(
      <StoreDeviceIntakeDrawer
        open
        accountId="acc-1"
        storeId="store-1"
        tables={[]}
        courses={[]}
        currentDayYmd="2026-10-01"
        currentDayReservations={[]}
        currentOpeningHours={[{ weekday: 4, periods: [{ opensAt: '17:00', closesAt: '23:00' }] }]}
        preset={{ date: '2026-10-01', time: '18:00' }}
        busy={false}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />,
    )

    fireEvent.change(screen.getByLabelText(/電話番号でLINE友だちを探す/), {
      target: { value: '4321' },
    })
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    expect(searchSpy).toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /見本 佐藤 さま/ }))
    })
    expect(historySpy).not.toHaveBeenCalled()
    expect(screen.getByText(/来店4回/)).toBeTruthy()
  })

  it('人が画面を触った時だけ5分に1回まで GET /api/auth/session?touch=1 を送り、無操作放置・ロック中・通信断では延ばしたり溜めて連打したりしない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T09:00:00.000Z'))

    let online = true
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => online,
    })

    const fetchSpy = vi.fn(async (url:string) => {
      if (!online) throw new TypeError('Failed to fetch')
      if(url.endsWith('/api/auth/session')) return new Response('{}',{status:401})
      return new Response(JSON.stringify({ success: true, data: { sessionTarget: 'a'.repeat(64) } }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const countTouchCalls = () =>
      fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/auth/session?touch=1')).length

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <button type="button">日付を切り替える</button>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    // 1. 描画だけ・人が一度も触っていない間は 10 分経っても操作あり通知を送らない
    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(countTouchCalls()).toBe(0)

    // 2. 人が触った瞬間に1回送り、その後5分以内の連続タッチでは送らない
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '日付を切り替える' }))
    })
    expect(countTouchCalls()).toBe(1)

    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000)
      fireEvent.pointerDown(screen.getByRole('button', { name: '日付を切り替える' }))
      vi.advanceTimersByTime(2 * 60_000)
      fireEvent.pointerDown(screen.getByRole('button', { name: '日付を切り替える' }))
    })
    expect(countTouchCalls()).toBe(1)

    // 最初の送信から5分が経過した時点で、途中にあった人間操作の分が1回だけ送られ、その後放置している間は二度と送られない
    await act(async () => {
      vi.advanceTimersByTime(61_000)
    })
    expect(countTouchCalls()).toBe(2)

    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(countTouchCalls()).toBe(2)

    // 3. 通信断の間に何度触っても溜めず、通信が戻った瞬間に連打もしない
    online = false
    for (let i = 0; i < 8; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(30_000)
        fireEvent.pointerDown(screen.getByRole('button', { name: '日付を切り替える' }))
      })
    }
    expect(countTouchCalls()).toBe(2)

    online = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      vi.advanceTimersByTime(60_000)
    })
    expect(countTouchCalls()).toBe(2)

    // 通信復旧後に再び人が触ると1回だけ送られる
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '日付を切り替える' }))
    })
    expect(countTouchCalls()).toBe(3)

    // 4. ロックした後はイベントが発火しても操作あり通知を送らない
    fireEvent.click(screen.getByRole('button', { name: 'メニューを開く' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /画面をロック/ }))
    })
    const afterLockCount = countTouchCalls()
    await act(async () => {
      vi.advanceTimersByTime(6 * 60_000)
      fireEvent.pointerDown(document.body)
    })
    expect(countTouchCalls()).toBe(afterLockCount)
  })

  it('店舗端末では LineAccountEntryGate が禁止された follower-import 口を呼ばず、そのまま予約画面を通す', () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 403 }))
    vi.stubGlobal('fetch', fetchSpy)

    render(
      <LineAccountEntryGate accountId="acc-1">
        <div data-testid="ipad-ledger-ready">予約台帳本体</div>
      </LineAccountEntryGate>,
    )

    expect(screen.getByTestId('ipad-ledger-ready')).toBeTruthy()
    expect(
      fetchSpy.mock.calls.some(([url]) => String(url).includes('/follower-import')),
    ).toBe(false)
  })

  it('WT1: ロック状態（manual / idle）の間は notifyStoreDeviceServerTouchIfDue の直接呼び出しも予約済みの後追いタイマーも touch=1 を送らない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T09:00:00.000Z'))

    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const countTouchCalls = () =>
      fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/auth/session?touch=1')).length

    // 1. ロック中に直接呼ばれても 0 回
    setStoreDeviceLockReason('manual')
    await act(async () => {
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    setStoreDeviceLockReason('idle')
    await act(async () => {
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(0)

    // 2. 解除中に後追いタイマーが予約された後、タイマー発火前にロックされた場合も 0 回（追加送信なし）
    setStoreDeviceLockReason(null)
    await act(async () => {
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(1)

    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000)
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(1)

    // cancelPendingStoreDeviceServerTouch を経由せずロック印だけ立った状態でも、発火時の canSendStoreDeviceServerTouch が止める
    setStoreDeviceLockReason('manual')
    await act(async () => {
      vi.advanceTimersByTime(4 * 60_000)
    })
    expect(countTouchCalls()).toBe(1)
  })

  it('WT4: focusin イベントは画面内の無操作ロックタイマーだけ延ばし、サーバーへの GET /api/auth/session?touch=1 は送らない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T09:00:00.000Z'))

    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const countTouchCalls = () =>
      fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/auth/session?touch=1')).length

    render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <input aria-label="予約検索欄" />
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    await act(async () => {
      vi.advanceTimersByTime(20 * 60_000)
    })
    const input = screen.getByLabelText('予約検索欄')
    await act(async () => {
      fireEvent.focusIn(input)
    })
    expect(countTouchCalls()).toBe(0)

    // focusin から 20 分後（初回から 40 分後）でもローカルの無操作ロックには入らず、その間も touch=1 は 0 回のまま
    await act(async () => {
      vi.advanceTimersByTime(20 * 60_000)
    })
    expect(screen.queryByLabelText('予約検索欄')).not.toBeNull()
    expect(countTouchCalls()).toBe(0)
  })

  it('WT5: 後追いの touch=1 タイマー予約中にセッション失効や StoreDeviceShell の解除・ロックが起きたら保留タイマーを取り消す', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T09:00:00.000Z'))

    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    const countTouchCalls = () =>
      fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/auth/session?touch=1')).length

    // (a) lockReason が null のまま revokeStoreDeviceServerSession() が呼ばれた場合でも、予約済み後追い touch=1 を取り消す
    await act(async () => {
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(1)
    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000)
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(1)

    await act(async () => {
      await revokeStoreDeviceServerSession()
    })
    await act(async () => {
      vi.advanceTimersByTime(4 * 60_000)
    })
    expect(countTouchCalls()).toBe(1)

    // (b) StoreDeviceShell 内で後追いタイマーが予約された後、アンマウント（またはロック切替）したら保留タイマーを取り消す
    resetStoreDeviceServerTouchStateForTest()
    fetchSpy.mockClear()
    vi.setSystemTime(new Date('2026-10-01T10:00:00.000Z'))

    const view = render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <button type="button">席を選ぶ</button>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '席を選ぶ' }))
    })
    expect(countTouchCalls()).toBe(1)

    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000)
      fireEvent.pointerDown(screen.getByRole('button', { name: '席を選ぶ' }))
    })
    expect(countTouchCalls()).toBe(1)

    // lockReason は null のままアンマウントしても、5分経過後に古いタイマーが touch=1 を送らない
    view.unmount()
    await act(async () => {
      vi.advanceTimersByTime(4 * 60_000)
    })
    expect(countTouchCalls()).toBe(1)
  })

  it('WT6: 最初の touch=1 通信が応答待ち（in-flight）のまま5分を超えても、完了するまで二重に touch=1 を送らない', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T09:00:00.000Z'))

    let resolveFirstTouch!: (response: Response) => void
    let callIndex = 0
    const fetchSpy = vi.fn((url: RequestInfo | URL) => {
      if (String(url).includes('/api/auth/session?touch=1')) {
        callIndex += 1
        if (callIndex === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstTouch = resolve
          })
        }
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }))
    })
    vi.stubGlobal('fetch', fetchSpy)
    const countTouchCalls = () =>
      fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/auth/session?touch=1')).length

    await act(async () => {
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(1)

    // 1回目の fetch がまだ未完了のまま 6 分（minIntervalMs の 5 分超）進めて再度操作通知を呼んでも二重送信しない
    await act(async () => {
      vi.advanceTimersByTime(6 * 60_000)
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(1)

    // 1回目が完了したあと、さらに 6 分進めて人間操作が来れば 2 回目が送られる
    await act(async () => {
      resolveFirstTouch(new Response(JSON.stringify({ success: true }), { status: 200 }))
      await Promise.resolve()
    })
    await act(async () => {
      vi.advanceTimersByTime(6 * 60_000)
      notifyStoreDeviceServerTouchIfDue(Date.now())
    })
    expect(countTouchCalls()).toBe(2)
  })

  it('初回オフライン起動・26分無操作後の瞬断タッチ・29分59秒と30分00秒の無操作ロック境界・オフラインロック後の即失効を一貫して守る', async () => {
    vi.useFakeTimers()
    const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
    vi.setSystemTime(new Date(baseMs))
    localStorage.removeItem('lh_store_device_revoke_target')

    let online = false
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => online,
    })

    const calls: string[] = []
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      calls.push(url)
      if (!online) throw new TypeError('offline')
      return new Response(
        JSON.stringify({ success: true, data: { sessionTarget: 'd'.repeat(64) } }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchSpy)
    const touchCalls = () => calls.filter((u) => u.includes('/api/auth/session?touch=1'))
    const logoutCalls = () => calls.filter((u) => u.includes('/api/auth/logout?sessionTarget=' + 'd'.repeat(64)))

    const { container } = render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <button type="button">予約を確認</button>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )

    // 初回マウント時はオフラインのため照合値はまだ取得できていないが、オンライン復帰で自動補完される
    expect(localStorage.getItem('lh_store_device_revoke_target')).toBeNull()
    online = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
    })
    expect(localStorage.getItem('lh_store_device_revoke_target')).toBe('d'.repeat(64))

    // t=0: 最初の操作で touch=1 が1回送られる
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '予約を確認' }))
    })
    expect(touchCalls()).toHaveLength(1)

    // t=26分: 26分無操作の直後に触った瞬間、Wi-Fi が一瞬オフラインだったケース
    await act(async () => {
      vi.advanceTimersByTime(26 * 60_000)
    })
    online = false
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '予約を確認' }))
    })
    expect(touchCalls()).toHaveLength(1)

    // 2秒後（t=26分02秒）にオンラインへ戻ると、5分後を待たず即座に elapsedMs=2000 で1回だけ通知される
    await act(async () => {
      vi.advanceTimersByTime(2_000)
      online = true
      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
    })
    expect(touchCalls()).toHaveLength(2)
    expect(touchCalls()[1]).toContain('elapsedMs=2000')

    // 最後の人間操作（t=26分00秒）から 29分59秒後（t=55分59秒）ではロックしない
    await act(async () => {
      vi.advanceTimersByTime(29 * 60_000 + 57_000)
    })
    expect(container.querySelector('[data-store-device-locked="true"]')).toBeNull()
    expect(screen.queryByRole('button', { name: '予約を確認' })).not.toBeNull()

    // オフラインのまま最後の1秒（合計30分00秒＝t=56分00秒）に達した瞬間、必ず無操作ロックが効き中身が消える
    online = false
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    expect(container.querySelector('[data-store-device-locked="true"]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: '予約を確認' })).toBeNull()

    // 通信が戻った瞬間に保持済みの sessionTarget で即座にサーバーセッションも失効させる
    online = true
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(logoutCalls().length).toBeGreaterThanOrEqual(1)
    expect(touchCalls()).toHaveLength(2)
  })

  it('スリープ復帰・時計巻き戻し・初回から通信断のまま30分無操作ロック→復帰の各境界で安全にロックし touch=1 を漏らさない', async () => {
    vi.useFakeTimers()
    const baseMs = Date.parse('2026-10-01T09:00:00.000Z')
    vi.setSystemTime(new Date(baseMs))

    // (1) 時計巻き戻し: t=0 で操作後、実時間20分経過した時点で壁時計を15分戻しても、さらに実時間10分（計30分）で必ずロックする
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })))
    const view1 = render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <button type="button">台帳ボタン1</button>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '台帳ボタン1' }))
    })
    await act(async () => {
      vi.advanceTimersByTime(20 * 60_000)
    })
    // 端末の時計が15分過去へ巻き戻る（壁時計上はまだ5分しか経っていないように見える）
    vi.setSystemTime(new Date(baseMs + 5 * 60_000))
    await act(async () => {
      vi.advanceTimersByTime(10 * 60_000)
    })
    expect(view1.container.querySelector('[data-store-device-locked="true"]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: '台帳ボタン1' })).toBeNull()
    view1.unmount()

    // (2) スリープ復帰: JSタイマーが止まったまま壁時計だけ35分進み visibilitychange / focus が発火したら即ロックし touch=1 を送らない
    cleanup()
    localStorage.clear()
    clearStoreDeviceOperatorAndLock()
    resetStoreDeviceServerTouchStateForTest()
    localStorage.setItem('lh_staff_permissions', JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]))
    localStorage.setItem('lh_store_device_revoke_target', 'e'.repeat(64))
    const sleepBase = Date.parse('2026-10-01T11:00:00.000Z')
    vi.setSystemTime(new Date(sleepBase))

    const sleepCalls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      sleepCalls.push(String(input))
      return new Response(
        JSON.stringify({ success: true, data: { sessionTarget: 'e'.repeat(64) } }),
        { status: 200 },
      )
    }))

    const view2 = render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <button type="button">台帳ボタン2</button>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )
    // スリープ突入: タイマーを進めずシステム時刻だけ35分先へジャンプして復帰イベント発火
    vi.setSystemTime(new Date(sleepBase + 35 * 60_000))
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(view2.container.querySelector('[data-store-device-locked="true"]')).not.toBeNull()
    expect(sleepCalls.filter((u) => u.includes('touch=1'))).toHaveLength(0)
    expect(sleepCalls.some((u) => u.includes('/api/auth/logout?sessionTarget=' + 'e'.repeat(64)))).toBe(true)
    view2.unmount()

    // (3) 初回起動からずっとオフラインのまま30分ロックまで到達し、その後に通信が復旧した場合
    cleanup()
    localStorage.clear()
    clearStoreDeviceOperatorAndLock()
    resetStoreDeviceServerTouchStateForTest()
    localStorage.setItem('lh_staff_permissions', JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]))
    const offlineBase = Date.parse('2026-10-01T13:00:00.000Z')
    vi.setSystemTime(new Date(offlineBase))

    let online = false
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => online,
    })
    let sessionStatus = 401
    const offlineCalls: Array<{ url: string; method: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      offlineCalls.push({ url, method: init?.method ?? 'GET' })
      if (!online) throw new TypeError('offline')
      if (url.endsWith('/api/auth/session')) {
        return sessionStatus === 401
          ? new Response('{}', { status: 401 })
          : new Response(JSON.stringify({ success: true, data: { sessionTarget: 'f'.repeat(64) } }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }))

    const view3 = render(
      <StoreDeviceChromeProvider>
        <StoreDeviceShell idleTimeoutMs={30 * 60_000}>
          <button type="button">台帳ボタン3</button>
        </StoreDeviceShell>
      </StoreDeviceChromeProvider>,
    )
    // 初回からオフラインのため sessionTarget は未取得
    expect(localStorage.getItem('lh_store_device_revoke_target')).toBeNull()
    // オフライン中に一度操作したあと、オフラインのまま30分経過してロックへ入る
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole('button', { name: '台帳ボタン3' }))
    })
    await act(async () => {
      vi.advanceTimersByTime(30 * 60_000)
    })
    expect(view3.container.querySelector('[data-store-device-locked="true"]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: '台帳ボタン3' })).toBeNull()
    expect(screen.getByText(/ログアウトの完了を待っています/)).toBeTruthy()
    expect(offlineCalls.filter((c) => c.url.includes('touch=1'))).toHaveLength(0)

    // 通信復帰時にサーバー側セッションも既に30分失効済み（401）なら、照合なしPOSTを送らず待機表示を解除する
    online = true
    sessionStatus = 401
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(screen.queryByText(/ログアウトの完了を待っています/)).toBeNull()
    expect(offlineCalls.filter((c) => c.method === 'POST')).toHaveLength(0)
    expect(offlineCalls.filter((c) => c.url.includes('touch=1'))).toHaveLength(0)
    view3.unmount()
  })
})
