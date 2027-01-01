// @vitest-environment happy-dom
import React, { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STORE_DEVICE_PERMISSION_KEY, type StaffMember } from '@line-crm/shared'

const fixture = vi.hoisted(() => ({
  pathname: '/restaurant-test/reservations',
}))

const mockPush = vi.fn()
const mockReplace = vi.fn()

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => fixture.pathname,
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useSearchParams: () => new URLSearchParams(''),
}))

vi.mock('./auth-guard', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div data-gate="auth">{children}</div>,
  useOnboardingAccess: () => false,
}))

vi.mock('@/contexts/account-context', () => ({
  AccountProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOptionalAccount: () => ({
    selectedAccountId: 'account-shibuya',
    selectedAccount: { id: 'account-shibuya', name: '見本 渋谷店' },
    accounts: [{ id: 'account-shibuya', name: '見本 渋谷店' }],
    loading: false,
    error: null,
    refreshing: false,
    setSelectedAccountId: vi.fn(),
    refreshAccounts: vi.fn(),
  }),
  useAccount: () => ({
    selectedAccountId: 'account-shibuya',
    selectedAccount: { id: 'account-shibuya', name: '見本 渋谷店' },
    accounts: [{ id: 'account-shibuya', name: '見本 渋谷店' }],
    loading: false,
    error: null,
    refreshing: false,
    setSelectedAccountId: vi.fn(),
    refreshAccounts: vi.fn(),
  }),
}))

vi.mock('./shell/app-top-bar', () => ({ default: () => <header data-top-bar="">通常トップバー</header> }))
vi.mock('./layout/sidebar', () => ({ default: () => <nav data-sidebar="">通常サイドバー</nav> }))
vi.mock('./session-lost-notice', () => ({ default: () => null }))
vi.mock('./ops/impersonation-notice', () => ({ default: () => null }))
vi.mock('./unfamiliar-login-notice', () => ({ default: () => null }))
vi.mock('./shared/command-palette', () => ({ default: () => null }))
vi.mock('./shared/hover-prefetch', () => ({ default: () => null }))
vi.mock('./shared/row-entrance-settle', () => ({ default: () => null }))
vi.mock('./hq/platform-notices', () => ({ default: () => null }))
vi.mock('./ops/ops-shell', () => ({ default: ({ children }: { children: React.ReactNode }) => <div data-ops-shell="">{children}</div> }))
vi.mock('./shell/new-version-notice', () => ({
  default: () => null,
  NewVersionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/v8/onboarding/public/guide-overlay/index', () => ({
  GuideHost: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/v8/musubot', () => ({
  MusubotHost: () => null,
  showsMusubot: () => true,
}))
vi.mock('./line-account-entry-gate', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

function makeStaffMember(overrides: Partial<StaffMember> = {}): StaffMember {
  return {
    id: 'staff-1',
    tenantId: 'tenant-1',
    name: '見本 スタッフ',
    email: 'staff@example.com',
    role: 'owner',
    readOnly: false,
    isActive: true,
    permissionKeys: [],
    permissionViewKeys: [],
    notificationPreferences: {},
    inviteStatus: 'active',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    assignedLineAccountId: null,
    canAccessDescendantAccounts: true,
    accountScope: 'all',
    scopedLineAccountIds: [],
    ...overrides,
  }
}

function makeStoreDeviceMember(overrides: Partial<StaffMember> = {}): StaffMember {
  return makeStaffMember({
    id: 'staff-device-1',
    name: '渋谷店 iPad',
    email: null,
    role: 'staff',
    permissionKeys: ['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY],
    permissionViewKeys: ['/restaurant-test/tables'],
    assignedLineAccountId: 'account-shibuya',
    canAccessDescendantAccounts: false,
    accountScope: 'accounts',
    scopedLineAccountIds: ['account-shibuya'],
    ...overrides,
  })
}

function createGate<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('店舗共用端末の外枠の遅延読み込みと保護', () => {
  beforeEach(() => {
    vi.resetModules()
    fixture.pathname = '/restaurant-test/reservations'
    mockPush.mockReset()
    mockReplace.mockReset()
    window.localStorage.clear()
    window.sessionStorage.clear()
    delete document.documentElement.dataset.storeDevice
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ success: true, data: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
  })

  afterEach(async () => {
    cleanup()
    vi.doUnmock('./layout/store-device-shell')
    vi.doUnmock('./shell/store-device-chrome')
    const { forgetStaffIdentity } = await import('@/lib/staff-identity-state')
    const { clearStoreDeviceOperatorAndLock } = await import('@/lib/store-device-operator-state')
    forgetStaffIdentity()
    clearStoreDeviceOperatorAndLock()
    window.localStorage.clear()
    window.sessionStorage.clear()
    delete document.documentElement.dataset.storeDevice
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('普通の端末では店舗共用端末の外枠を読み込まず、通常の外枠と本文だけを描画する', async () => {
    const loadStoreDeviceShell = vi.fn(async () => {
      throw new Error('普通の端末では store-device-shell を読み込んではいけない')
    })
    const loadStoreDeviceChrome = vi.fn(async () => {
      throw new Error('普通の端末では store-device-chrome を読み込んではいけない')
    })
    vi.doMock('./layout/store-device-shell', () => loadStoreDeviceShell())
    vi.doMock('./shell/store-device-chrome', () => loadStoreDeviceChrome())

    const { rememberStaffIdentity } = await import('@/lib/staff-identity-state')
    rememberStaffIdentity(makeStaffMember({ role: 'owner' }))
    window.localStorage.setItem('lh_staff_role', 'owner')
    window.localStorage.setItem('lh_staff_permissions', JSON.stringify(['/friends']))
    window.localStorage.setItem('lh_staff_view_permissions', JSON.stringify([]))

    fixture.pathname = '/friends'
    const { default: AppShell } = await import('./app-shell')
    render(
      <AppShell>
        <p data-page="">友だち一覧の本文</p>
      </AppShell>,
    )

    await act(async () => {
      await Promise.resolve()
    })

    expect(loadStoreDeviceShell).not.toHaveBeenCalled()
    expect(loadStoreDeviceChrome).not.toHaveBeenCalled()
    expect(document.querySelector('[data-sidebar]')).not.toBeNull()
    expect(document.querySelector('[data-top-bar]')).not.toBeNull()
    expect(screen.getByText('友だち一覧の本文')).toBeTruthy()
    expect(document.querySelector('[data-store-device-shell]')).toBeNull()
  })

  it('店舗共用端末では外枠が読み終わるまで通常画面も中身（金額・電話番号）も出さず、読み込み後に権限を守って表示する', async () => {
    const actualShellModule = await vi.importActual<typeof import('./layout/store-device-shell')>(
      './layout/store-device-shell',
    )
    const shellGate = createGate<typeof import('./layout/store-device-shell')>()
    const loadStoreDeviceShell = vi.fn(() => shellGate.promise)
    vi.doMock('./layout/store-device-shell', () => loadStoreDeviceShell())

    const { rememberStaffIdentity } = await import('@/lib/staff-identity-state')
    rememberStaffIdentity(makeStoreDeviceMember())
    window.localStorage.setItem('lh_staff_role', 'staff')
    window.localStorage.setItem(
      'lh_staff_permissions',
      JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
    )
    window.localStorage.setItem(
      'lh_staff_view_permissions',
      JSON.stringify(['/restaurant-test/tables']),
    )

    let childMountedCount = 0
    function SensitiveReservationContent() {
      useEffect(() => {
        childMountedCount += 1
      }, [])
      return (
        <div data-reservation-ledger="">
          <span>見本 山田</span>
          <span>090-1234-5678</span>
          <span>¥8,800</span>
        </div>
      )
    }

    const { default: AppShell } = await import('./app-shell')
    const view = render(
      <AppShell>
        <SensitiveReservationContent />
      </AppShell>,
    )

    await act(async () => {
      await Promise.resolve()
    })

    // 読み込み中は外枠の取得だけが始まり、通常の管理画面・予約本文・金額・電話番号は一切マウントしない
    expect(loadStoreDeviceShell).toHaveBeenCalledTimes(1)
    expect(childMountedCount).toBe(0)
    expect(document.querySelector('[data-reservation-ledger]')).toBeNull()
    expect(document.body.textContent).not.toContain('090-1234-5678')
    expect(document.body.textContent).not.toContain('¥8,800')
    expect(document.querySelector('[data-sidebar]')).toBeNull()
    expect(document.querySelector('[data-top-bar]')).toBeNull()
    expect(screen.queryByRole('main', { name: '管理画面の内容' })).toBeNull()
    expect(document.querySelector('[data-list-state="loading"]')).not.toBeNull()

    // 読み込み完了後は店舗端末の外枠が表示され、その中ではじめて予約台帳の中身が出る
    await act(async () => {
      shellGate.resolve(actualShellModule)
      await shellGate.promise
    })

    await waitFor(() => {
      expect(document.querySelector('[data-store-device-shell="true"]')).not.toBeNull()
    })
    expect(screen.getByLabelText('店舗端末ヘッダー')).toBeTruthy()
    expect(document.querySelector('[data-sidebar]')).toBeNull()
    expect(document.querySelector('[data-top-bar]')).toBeNull()
    expect(childMountedCount).toBe(1)
    expect(document.querySelector('[data-reservation-ledger]')).not.toBeNull()

    // 権限の守りはそのまま：許可されていないURL（/friends）では中身を出さず遮断する
    fixture.pathname = '/friends'
    view.rerender(
      <AppShell>
        <div data-forbidden-friends="">友だち名簿 090-9999-0000</div>
      </AppShell>,
    )
    expect(await screen.findByText('この端末ではこの画面を開けません')).toBeTruthy()
    expect(document.querySelector('[data-forbidden-friends]')).toBeNull()
    expect(document.body.textContent).not.toContain('090-9999-0000')
  })

  it('店舗共用端末で一時的な通信失敗により外枠を読めなかったときは画面全体を読み込み直さず、その場の再試行で復帰する', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const actualShellModule = await vi.importActual<typeof import('./layout/store-device-shell')>(
      './layout/store-device-shell',
    )
    let attempts = 0
    const loadStoreDeviceShell = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('Temporary network failure')
      }
      return actualShellModule
    })
    vi.doMock('./layout/store-device-shell', () => loadStoreDeviceShell())

    const { rememberStaffIdentity } = await import('@/lib/staff-identity-state')
    rememberStaffIdentity(makeStoreDeviceMember())
    window.localStorage.setItem('lh_staff_role', 'staff')
    window.localStorage.setItem(
      'lh_staff_permissions',
      JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
    )

    let childMountedCount = 0
    function SensitiveReservationContent() {
      useEffect(() => {
        childMountedCount += 1
      }, [])
      return <div data-reservation-ledger="">予約台帳 090-1234-5678 ¥8,800</div>
    }

    const { default: AppShell } = await import('./app-shell')
    render(
      <AppShell>
        <SensitiveReservationContent />
      </AppShell>,
    )

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('画面を読み込めませんでした')
    const retryButton = screen.getByRole('button', { name: 'もう一度読み込む' })
    expect(retryButton).toBeTruthy()
    expect(loadStoreDeviceShell).toHaveBeenCalledTimes(1)

    // 失敗中も通常の管理画面や予約本文・金額・電話番号は一切出さない
    expect(childMountedCount).toBe(0)
    expect(document.querySelector('[data-sidebar]')).toBeNull()
    expect(document.querySelector('[data-top-bar]')).toBeNull()
    expect(document.body.textContent).not.toContain('090-1234-5678')
    expect(document.body.textContent).not.toContain('¥8,800')

    // 「もう一度読み込む」を押すと外枠を再取得して復帰する
    fireEvent.click(retryButton)

    await waitFor(() => {
      expect(document.querySelector('[data-store-device-shell="true"]')).not.toBeNull()
    })
    expect(reload).not.toHaveBeenCalled()
    expect(loadStoreDeviceShell).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('画面を読み込めませんでした')).toBeNull()
    expect(screen.getByLabelText('店舗端末ヘッダー')).toBeTruthy()
    expect(childMountedCount).toBe(1)
    expect(document.querySelector('[data-reservation-ledger]')).not.toBeNull()
  })

  it('配備後に外枠の部品ファイルが毎回 ChunkLoadError で失敗するときは自動再読込せず、未保存確認を通して画面ごと読み込み直す', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const loadStoreDeviceShell = vi.fn(async () => {
      const chunkError = new Error('Loading chunk store-device-shell failed.')
      chunkError.name = 'ChunkLoadError'
      throw chunkError
    })
    vi.doMock('./layout/store-device-shell', () => loadStoreDeviceShell())

    const { rememberStaffIdentity } = await import('@/lib/staff-identity-state')
    const { UNSAVED_ACTION_EVENT } = await import('@/lib/unsaved-action')
    rememberStaffIdentity(makeStoreDeviceMember())
    window.localStorage.setItem('lh_staff_role', 'staff')
    window.localStorage.setItem(
      'lh_staff_permissions',
      JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
    )

    const { default: AppShell } = await import('./app-shell')
    render(
      <AppShell>
        <div data-reservation-ledger="">予約台帳</div>
      </AppShell>,
    )

    await screen.findByRole('alert')
    const retryButton = screen.getByRole('button', { name: 'もう一度読み込む' })
    // 初回失敗だけでは自動で読み込み直さない（無限ループ防止）
    expect(reload).not.toHaveBeenCalled()
    expect(loadStoreDeviceShell).toHaveBeenCalledTimes(1)

    // 未保存の入力保護が働いているときは黙って読み込み直さず確認へ委ねる
    let pendingReload: (() => void) | null = null
    const holdUnsaved = (event: Event) => {
      event.preventDefault()
      pendingReload = (event as CustomEvent<{ run: () => void }>).detail.run
    }
    window.addEventListener(UNSAVED_ACTION_EVENT, holdUnsaved)
    try {
      fireEvent.click(retryButton)
      expect(reload).not.toHaveBeenCalled()
      expect(loadStoreDeviceShell).toHaveBeenCalledTimes(1)
      expect(pendingReload).not.toBeNull()

      pendingReload?.()
      expect(reload).toHaveBeenCalledTimes(1)
      expect(loadStoreDeviceShell).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(UNSAVED_ACTION_EVENT, holdUnsaved)
    }
  })

  it('店舗共用端末で通信が切れている間に ChunkLoadError になったときは画面全体を読み込み直さずその場で再取得する', async () => {
    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => false,
    })
    let attempts = 0
    const loadStoreDeviceShell = vi.fn(async () => {
      attempts += 1
      const chunkError = new Error('Loading chunk store-device-shell failed.')
      chunkError.name = 'ChunkLoadError'
      throw chunkError
    })
    vi.doMock('./layout/store-device-shell', () => loadStoreDeviceShell())

    const { rememberStaffIdentity } = await import('@/lib/staff-identity-state')
    rememberStaffIdentity(makeStoreDeviceMember())
    window.localStorage.setItem('lh_staff_role', 'staff')
    window.localStorage.setItem(
      'lh_staff_permissions',
      JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
    )

    const { default: AppShell } = await import('./app-shell')
    render(
      <AppShell>
        <div data-reservation-ledger="">予約台帳</div>
      </AppShell>,
    )

    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    await waitFor(() => expect(attempts).toBe(2))
    expect(reload).not.toHaveBeenCalled()
    expect(await screen.findByRole('alert')).toBeTruthy()
  })

  it('外枠の読み込み完了後に画面本体の描画が失敗したときは、外枠の通信失敗にせず外側のエラー境界へそのまま渡す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { rememberStaffIdentity } = await import('@/lib/staff-identity-state')
    rememberStaffIdentity(makeStoreDeviceMember())
    window.localStorage.setItem('lh_staff_role', 'staff')
    window.localStorage.setItem(
      'lh_staff_permissions',
      JSON.stringify(['/restaurant-test/reservations', STORE_DEVICE_PERMISSION_KEY]),
    )

    class OuterErrorBoundary extends React.Component<
      { children: React.ReactNode },
      { message: string | null }
    > {
      state = { message: null as string | null }
      static getDerivedStateFromError(error: Error) {
        return { message: error.message }
      }
      render() {
        if (this.state.message) {
          return <div data-outer-error="">{this.state.message}</div>
        }
        return this.props.children
      }
    }

    function BrokenReservationScreen(): React.ReactElement {
      throw new Error('画面本体の描画不具合')
    }

    const { default: AppShell } = await import('./app-shell')
    render(
      <OuterErrorBoundary>
        <AppShell>
          <BrokenReservationScreen />
        </AppShell>
      </OuterErrorBoundary>,
    )

    const caught = await screen.findByText('画面本体の描画不具合')
    expect(caught.getAttribute('data-outer-error')).toBe('')
    expect(document.querySelector('[data-store-device-load-error]')).toBeNull()
  })
})
