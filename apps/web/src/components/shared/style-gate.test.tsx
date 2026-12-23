// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  path: '/restaurant-test/reservations',
  accountId: 'account-1' as string | null,
  status: 'ready' as 'idle' | 'loading' | 'ready' | 'error',
  style: 'restaurant' as string,
  styleSelected: true,
  stale: false,
  replace: vi.fn(),
  reload: vi.fn(),
  requestedAccount: [] as Array<string | null | undefined>,
  search: '',
  accounts: [{ id: 'account-1' }] as Array<{ id: string }>,
  accountsLoading: false,
  stores: [] as Array<{ id: string; line_account_id: string | null }>,
  pastRestaurantReadable: undefined as boolean | undefined,
  storesFail: false,
  storesNotFound: false,
  storesFeatureDisabled: false,
  storeCalls: [] as string[],
  scope: 'all' as 'all' | 'accounts' | null,
}))

vi.mock('next/navigation', () => ({
  usePathname: () => fixture.path,
  useSearchParams: () => new URLSearchParams(fixture.search),
  useRouter: () => ({ replace: fixture.replace, push: vi.fn(), prefetch: vi.fn() }),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.accountId, accounts: fixture.accounts, loading: fixture.accountsLoading }) }))
vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: {
    listStores: (accountId: string) => {
      fixture.storeCalls.push(accountId)
      if (fixture.storesNotFound) return import('@/lib/api').then(({ ApiError }) => Promise.reject(new ApiError(404, 'Not found')))
      if (fixture.storesFeatureDisabled) return import('@/lib/api').then(({ ApiError }) => Promise.reject(new ApiError(403, '機能オフ', 'FEATURE_DISABLED')))
      return fixture.storesFail
        ? Promise.reject(new Error('x'))
        : Promise.resolve({
            success: true,
            data: {
              organization: null,
              stores: fixture.stores,
              ...(fixture.pastRestaurantReadable !== undefined ? { pastRestaurantReadable: fixture.pastRestaurantReadable } : {}),
            },
          })
    },
  },
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffIdentityLoad: () => ({ identity: fixture.scope ? { accountScope: fixture.scope } : null, failed: false, retry: vi.fn() }),
}))
vi.mock('@/v8/style-dashboard/public/style-dashboard/index', () => ({ StyleDashboard: () => <p>機能の中身</p> }))
vi.mock('@/v8/restaurant/dashboard/stores', () => ({ default: () => <p>全店の一覧の中身</p> }))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: (accountId: string | null | undefined) => {
    fixture.requestedAccount.push(accountId)
    return {
      status: accountId ? fixture.status : 'idle',
      stale: fixture.stale,
      reload: fixture.reload,
      error: fixture.status === 'error' ? new Error('x') : null,
      data: fixture.status === 'ready' ? { style: fixture.style, styleSelected: fixture.styleSelected } : null,
    }
  },
}))
vi.mock('@/v8/settings/booking-media/screen', () => ({ default: () => <p>機能の中身</p> }))
vi.mock('@/v8/settings/delivery/delivery', () => ({ default: () => <p>機能の中身</p> }))

import StyleGate, { usePastRestaurantStore } from './style-gate'
import RestaurantTestLayout from '@/app/restaurant-test/layout'
import EcCommerceLayout from '@/app/ec-commerce/layout'
import BookingMediaPage from '@/app/settings/booking-media/page'
import DeliveryPage from '@/app/settings/delivery/page'
import RestaurantDashboard from '@/v8/restaurant/dashboard/entry'

const STYLES = ['standard', 'ec', 'restaurant', 'salon', 'consult', 'lesson'] as const
const NAMES: Record<(typeof STYLES)[number], string> = { standard: '標準', ec: 'EC', restaurant: '飲食店', salon: 'サロン', consult: '面談・相談', lesson: '教室・レッスン' }

function Content() { return <p>機能の中身</p> }

/** 実際の入口（layout・page）で描く。 */
function renderRoute(path: string) {
  fixture.path = path
  if (path === '/settings/booking-media') return render(<BookingMediaPage />)
  if (path === '/settings/delivery') return render(<DeliveryPage />)
  if (path.startsWith('/ec-commerce')) return render(<EcCommerceLayout><Content /></EcCommerceLayout>)
  if (path === '/restaurant-test/dashboard') return render(<RestaurantTestLayout><RestaurantDashboard /></RestaurantTestLayout>)
  if (path.startsWith('/restaurant-test')) return render(<RestaurantTestLayout><Content /></RestaurantTestLayout>)
  return render(<StyleGate><Content /></StyleGate>)
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_RESTAURANT_TEST_ENABLED', 'true')
  vi.stubEnv('NEXT_PUBLIC_GOOGLE_BUSINESS_ENABLED', 'true')
  fixture.accountId = 'account-1'
  fixture.status = 'ready'
  fixture.style = 'restaurant'
  fixture.styleSelected = true
  fixture.stale = false
  fixture.replace.mockClear()
  fixture.reload.mockClear()
  fixture.requestedAccount = []
  fixture.search = ''
  fixture.accounts = [{ id: 'account-1' }]
  fixture.accountsLoading = false
  fixture.stores = []
  fixture.pastRestaurantReadable = undefined
  fixture.storesFail = false
  fixture.storesNotFound = false
  fixture.storesFeatureDisabled = false
  fixture.storeCalls = []
  fixture.scope = 'all'
})
afterEach(() => { cleanup(); vi.unstubAllEnvs() })

const RESTAURANT_ONLY = [
  '/restaurant-test/dashboard', '/restaurant-test/reservations', '/restaurant-test/reservations/waitlist', '/restaurant-test/tables', '/restaurant-test/inventory',
  '/restaurant-test/menu', '/restaurant-test/menu/edit', '/restaurant-test/delivery',
  '/restaurant-test/line-followup', '/restaurant-test/approvals', '/restaurant-test/close-tasks',
  '/settings/booking-media', '/settings/delivery',
]

describe('6つのスタイルで、スタイル専用の画面を URL で直接開く', () => {
  it.each(STYLES)('%s：飲食店の画面は飲食店だけ開き、ほかは案内を出して移らない', async style => {
    fixture.style = style
    for (const path of RESTAURANT_ONLY) {
      renderRoute(path)
      if (style === 'restaurant') {
        expect(screen.getByText('機能の中身'), path).toBeTruthy()
        expect(screen.queryByText('このスタイルでは使えません')).toBeNull()
      } else {
        // 予約台帳は、前に飲食店だったかを確かめてから決める（この店は店舗なし）。
        expect(await screen.findByText('このスタイルでは使えません'), path).toBeTruthy()
        expect(screen.queryByText('機能の中身'), path).toBeNull()
        expect(screen.getByText(new RegExp(`飲食店の店で使う画面です。いまのスタイル（${NAMES[style]}）では使えません。`))).toBeTruthy()
        expect(screen.getByRole('link', { name: 'ダッシュボードへ戻る' }).getAttribute('href')).toBe('/')
      }
      expect(fixture.replace).not.toHaveBeenCalled()
      cleanup()
    }
  })

  // 12/20 Masato承認：Googleビジネスは全業種で使う。
  it.each(STYLES)('%s：Googleビジネスはどの業種でも開ける', style => {
    fixture.style = style
    renderRoute('/restaurant-test/google')
    expect(screen.getByText('機能の中身')).toBeTruthy()
    expect(screen.queryByText('このスタイルでは使えません')).toBeNull()
    expect(fixture.replace).not.toHaveBeenCalled()
  })

  it.each(STYLES)('%s：EC連携は EC を選び終えた店だけ開き、ほかは案内を出して /settings へ移らない', style => {
    fixture.style = style
    renderRoute('/ec-commerce')
    if (style === 'ec') {
      expect(screen.getByText('機能の中身')).toBeTruthy()
    } else {
      expect(screen.queryByText('機能の中身')).toBeNull()
      expect(screen.getByText(`EC連携はECの店で使う画面です。いまのスタイル（${NAMES[style]}）では使えません。`)).toBeTruthy()
    }
    expect(fixture.replace).not.toHaveBeenCalled()
  })

  it('EC を選びかけて「あとで」のままの店は EC連携を開かない', () => {
    fixture.style = 'ec'
    fixture.styleSelected = false
    renderRoute('/ec-commerce')
    expect(screen.queryByText('機能の中身')).toBeNull()
    expect(screen.getByText('このスタイルでは使えません')).toBeTruthy()
    expect(screen.getByText('EC連携はECの店で使う画面です。スタイルを選ぶ前では使えません。')).toBeTruthy()
    expect(screen.queryByText(/いまのスタイル/)).toBeNull()
  })

  it.each(STYLES)('%s：末尾に「/」が付いた URL と下の階層も、同じ門を通す', async style => {
    fixture.style = style
    const paths = [
      '/settings/booking-media/', '/settings/booking-media/sub', '/settings/delivery/', '/settings/delivery/sub',
      '/restaurant-test/reservations/', '/restaurant-test/menu/edit/', '/ec-commerce/', '/ec-commerce/orders/',
    ]
    for (const path of paths) {
      fixture.path = path
      render(<StyleGate><Content /></StyleGate>)
      const open = path.startsWith('/ec-commerce') ? style === 'ec' : style === 'restaurant'
      if (open) {
        expect(screen.getByText('機能の中身'), path).toBeTruthy()
      } else {
        expect(await screen.findByText('このスタイルでは使えません'), path).toBeTruthy()
        expect(screen.queryByText('機能の中身'), path).toBeNull()
      }
      cleanup()
    }
  })

  it('専用ページは URL に頼らず、その画面の門を掛ける', () => {
    fixture.style = 'standard'
    for (const [path, Page] of [['/settings/booking-media', BookingMediaPage], ['/settings/delivery', DeliveryPage]] as const) {
      fixture.path = '/'
      render(<Page />)
      expect(screen.queryByText('機能の中身'), path).toBeNull()
      expect(screen.getByText('このスタイルでは使えません'), path).toBeTruthy()
      cleanup()
    }
    fixture.path = '/'
    render(<EcCommerceLayout><Content /></EcCommerceLayout>)
    expect(screen.queryByText('機能の中身')).toBeNull()
    expect(screen.getByText(/EC連携はECの店で使う画面です/)).toBeTruthy()
  })

  it.each(STYLES)('%s：統括から使う店舗追加・規約・組織はスタイルで止めない', style => {
    fixture.style = style
    for (const path of ['/restaurant-test/stores/new', '/restaurant-test/terms', '/restaurant-test/organization']) {
      renderRoute(path)
      expect(screen.getByText('機能の中身'), path).toBeTruthy()
      cleanup()
    }
  })

  it.each(STYLES)('%s：汎用予約・イベント・NEN などスタイルで決めない画面は門を通る', style => {
    fixture.style = style
    for (const path of ['/booking/bookings', '/booking/menus', '/events', '/nen/members', '/line-notifications']) {
      renderRoute(path)
      expect(screen.getByText('機能の中身'), path).toBeTruthy()
      cleanup()
    }
    expect(fixture.requestedAccount.every(id => id === null)).toBe(true)
  })
})

describe('スタイルを確かめられない間は中身を出さない', () => {
  it('読み込み中は中身も案内も出さない', () => {
    fixture.status = 'loading'
    renderRoute('/restaurant-test/reservations')
    expect(screen.queryByText('機能の中身')).toBeNull()
    expect(screen.queryByText('このスタイルでは使えません')).toBeNull()
  })

  it('読み込みに失敗した時と、前に読めた値しかない時は、読み直す口を出す', () => {
    for (const setup of [() => { fixture.status = 'error' }, () => { fixture.stale = true }]) {
      fixture.status = 'ready'
      fixture.stale = false
      setup()
      renderRoute('/settings/booking-media')
      expect(screen.queryByText('機能の中身')).toBeNull()
      expect(screen.getByText('使い方のスタイルを確認できませんでした')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /読み/ }))
      expect(fixture.reload).toHaveBeenCalled()
      fixture.reload.mockClear()
      cleanup()
    }
  })

  it('同じ URL のまま飲食店から標準の店へ切り替えると、中身を消して案内に変える', async () => {
    const view = renderRoute('/restaurant-test/reservations')
    expect(screen.getByText('機能の中身')).toBeTruthy()
    fixture.style = 'standard'
    view.rerender(<RestaurantTestLayout><Content /></RestaurantTestLayout>)
    expect(screen.queryByText('機能の中身')).toBeNull()
    expect(await screen.findByText('このスタイルでは使えません')).toBeTruthy()
  })
})

describe('飲食店から別のスタイルに変えた店の予約台帳', () => {
  it('飲食の店舗が残っている店（飲食店→標準）は、予約台帳を開き、前の予約を確かめるためと案内する', async () => {
    fixture.style = 'standard'
    fixture.stores = [{ id: 'store-1', line_account_id: 'account-1' }]
    renderRoute('/restaurant-test/reservations')
    await waitFor(() => expect(screen.getByText('機能の中身')).toBeTruthy())
    expect(screen.getByText('いまのスタイルは標準です。飲食店だったころの予約を確かめるために開いています。新しい予約はこの画面では入れられません。')).toBeTruthy()
    expect(screen.queryByText('このスタイルでは使えません')).toBeNull()
    expect(fixture.storeCalls).toEqual(['account-1'])
  })

  it('予約台帳以外の飲食の画面は、店舗が残っていても開かない', () => {
    fixture.style = 'standard'
    fixture.stores = [{ id: 'store-1', line_account_id: 'account-1' }]
    for (const path of ['/restaurant-test/tables', '/restaurant-test/menu', '/settings/booking-media']) {
      renderRoute(path)
      expect(screen.queryByText('機能の中身'), path).toBeNull()
      expect(screen.getByText('このスタイルでは使えません'), path).toBeTruthy()
      cleanup()
    }
    expect(fixture.storeCalls).toEqual([])
  })

  it('一度も飲食店だったことのない店（同じ組織の別の店の店舗しかない）は、予約台帳も閉じる', async () => {
    fixture.style = 'standard'
    fixture.stores = [{ id: 'store-2', line_account_id: 'other-account' }, { id: 'store-3', line_account_id: null }]
    renderRoute('/restaurant-test/reservations')
    await waitFor(() => expect(screen.getByText('このスタイルでは使えません')).toBeTruthy())
    expect(screen.queryByText('機能の中身')).toBeNull()
  })

  it('飲食の口が「店舗なし」（404）を返した店は、確かめた結果として閉じる（読み直しを出し続けない）', async () => {
    fixture.style = 'standard'
    fixture.storesNotFound = true
    renderRoute('/restaurant-test/reservations')
    await waitFor(() => expect(screen.getByText('このスタイルでは使えません')).toBeTruthy())
    expect(screen.queryByText('飲食店だったころの予約があるか確認できませんでした')).toBeNull()
  })

  it('内部店舗があってもサーバーが pastRestaurantReadable=false を返した標準の店は、帯を出さず「このスタイルでは使えません」で閉じる', async () => {
    fixture.style = 'standard'
    fixture.stores = [{ id: 'store-1', line_account_id: 'account-1' }]
    fixture.pastRestaurantReadable = false
    renderRoute('/restaurant-test/reservations')
    await waitFor(() => expect(screen.getByText('このスタイルでは使えません')).toBeTruthy())
    expect(screen.queryByText(/飲食店だったころの予約を確かめるために開いています/)).toBeNull()
    expect(screen.queryByText('機能の中身')).toBeNull()
  })

  it('飲食の口が機能オフ（403 FEATURE_DISABLED）を返した標準の店は、確認失敗ではなく「このスタイルでは使えません」で閉じる', async () => {
    fixture.style = 'standard'
    fixture.storesFeatureDisabled = true
    renderRoute('/restaurant-test/reservations')
    await waitFor(() => expect(screen.getByText('このスタイルでは使えません')).toBeTruthy())
    expect(screen.queryByText('飲食店だったころの予約があるか確認できませんでした')).toBeNull()
    expect(screen.queryByText('機能の中身')).toBeNull()
  })

  it('店舗を確かめられない時は開かず、読み直す口を出す', async () => {
    fixture.style = 'standard'
    fixture.storesFail = true
    renderRoute('/restaurant-test/reservations')
    await waitFor(() => expect(screen.getByText('飲食店だったころの予約があるか確認できませんでした')).toBeTruthy())
    expect(screen.queryByText('機能の中身')).toBeNull()
  })

  it('店舗を確かめられなかった後に読み直すと、読み込み中に戻り、続けて押しても1回だけ読み、確かめられたら開く', async () => {
    fixture.style = 'standard'
    fixture.storesFail = true
    fixture.stores = [{ id: 'store-1', line_account_id: 'account-1' }]
    renderRoute('/restaurant-test/reservations')
    const button = await screen.findByRole('button', { name: /読み/ })
    fixture.storesFail = false
    fireEvent.click(button)
    fireEvent.click(button)
    expect(screen.queryByText('飲食店だったころの予約があるか確認できませんでした')).toBeNull()
    expect(screen.queryByText('機能の中身')).toBeNull()
    await waitFor(() => expect(screen.getByText('機能の中身')).toBeTruthy())
    expect(fixture.storeCalls).toEqual(['account-1', 'account-1'])
  })

  it('読み直しを同じ時に2回押しても読みに行くのは1回だけで、確かめられた後の読み直しは何もしない', async () => {
    fixture.storesFail = true
    const { result } = renderHook(() => usePastRestaurantStore('account-1', 'standard'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    fixture.storesFail = false
    const retry = result.current.retry
    act(() => { retry(); retry() })
    expect(result.current.status).toBe('loading')
    await waitFor(() => expect(result.current.status).toBe('ready'))
    act(() => { result.current.retry() })
    expect(result.current.status).toBe('ready')
    expect(fixture.storeCalls).toEqual(['account-1', 'account-1'])
  })

  it('アカウントを切り替えた時は、前のアカウントの結果を出さずに確かめ直す', async () => {
    fixture.style = 'standard'
    fixture.accounts = [{ id: 'account-1' }, { id: 'account-2' }]
    fixture.stores = [{ id: 'store-1', line_account_id: 'account-1' }]
    const view = renderRoute('/restaurant-test/reservations')
    await waitFor(() => expect(screen.getByText('機能の中身')).toBeTruthy())
    fixture.accountId = 'account-2'
    view.rerender(<RestaurantTestLayout><Content /></RestaurantTestLayout>)
    expect(screen.queryByText('機能の中身')).toBeNull()
    expect(await screen.findByText('このスタイルでは使えません')).toBeTruthy()
    expect(fixture.storeCalls).toEqual(['account-1', 'account-2'])
  })

  it('スタイルを切り替えた時も、前のスタイルの結果を出さずに確かめ直す', async () => {
    fixture.style = 'standard'
    fixture.storesFail = true
    const view = renderRoute('/restaurant-test/reservations')
    await screen.findByText('飲食店だったころの予約があるか確認できませんでした')
    fixture.style = 'salon'
    view.rerender(<RestaurantTestLayout><Content /></RestaurantTestLayout>)
    expect(screen.queryByText('飲食店だったころの予約があるか確認できませんでした')).toBeNull()
    await screen.findByText('飲食店だったころの予約があるか確認できませんでした')
    expect(fixture.storeCalls).toEqual(['account-1', 'account-1'])
  })

  it('いまの飲食店は店舗を読みに行かずにそのまま開く', () => {
    renderRoute('/restaurant-test/reservations')
    expect(screen.getByText('機能の中身')).toBeTruthy()
    expect(screen.queryByText(/飲食店だったころ/)).toBeNull()
    expect(fixture.storeCalls).toEqual([])
  })
})

describe('飲食店のダッシュボードは、全店の一覧と店ごとの画面で条件を分ける', () => {
  it.each(STYLES)('%s：全店の一覧は、統括（全アカウントを見られる人）なら選んでいる店のスタイルに関係なく開く', style => {
    fixture.style = style
    fixture.search = 'view=stores'
    renderRoute('/restaurant-test/dashboard')
    expect(screen.getByText('全店の一覧の中身')).toBeTruthy()
    expect(screen.queryByText('このスタイルでは使えません')).toBeNull()
  })

  it('全店の一覧は、担当のアカウントだけを見られる人には開かない', () => {
    fixture.scope = 'accounts'
    fixture.search = 'view=stores'
    renderRoute('/restaurant-test/dashboard')
    expect(screen.queryByText('全店の一覧の中身')).toBeNull()
    expect(screen.getByText('全店の一覧は使えません')).toBeTruthy()
  })

  it('店ごとのダッシュボードは、飲食店だけ開く', () => {
    renderRoute('/restaurant-test/dashboard')
    expect(screen.getByText('機能の中身')).toBeTruthy()
    cleanup()
    fixture.style = 'standard'
    renderRoute('/restaurant-test/dashboard')
    expect(screen.queryByText('機能の中身')).toBeNull()
    expect(screen.getByText('飲食店のダッシュボードは飲食店の店で使う画面です。いまのスタイル（標準）では使えません。')).toBeTruthy()
  })
})

describe('環境で使えない飲食の画面', () => {
  it('飲食店の機能が環境で閉じている時は、店のスタイルも店舗も読みに行かない', () => {
    vi.stubEnv('NEXT_PUBLIC_RESTAURANT_TEST_ENABLED', 'false')
    fixture.style = 'standard'
    for (const path of ['/restaurant-test/reservations', '/restaurant-test/tables', '/settings/booking-media', '/settings/delivery']) {
      renderRoute(path)
      expect(screen.queryByText('機能の中身'), path).toBeNull()
      expect(screen.queryByText('このスタイルでは使えません'), path).toBeNull()
      cleanup()
    }
    expect(fixture.requestedAccount.filter(id => id !== null && id !== undefined)).toEqual([])
    expect(fixture.storeCalls).toEqual([])
  })
})

describe('店を選んでいない時', () => {
  it('アカウントがある時は、読み込み中で止まらず上のバーで店を選ぶ案内を出す', () => {
    fixture.accountId = null
    renderRoute('/restaurant-test/reservations')
    expect(screen.getByText('上のバーでLINE公式アカウントを選んでください')).toBeTruthy()
    expect(screen.queryByText('機能の中身')).toBeNull()
  })

  it('アカウントが1つも無い時は、登録されていないと案内する', () => {
    fixture.accountId = null
    fixture.accounts = []
    renderRoute('/ec-commerce')
    expect(screen.getByText('LINE公式アカウントが登録されていません')).toBeTruthy()
  })

  it('アカウントの一覧を読み込んでいる間は、まだ案内を出さない', () => {
    fixture.accountId = null
    fixture.accountsLoading = true
    renderRoute('/settings/delivery')
    expect(screen.queryByText('上のバーでLINE公式アカウントを選んでください')).toBeNull()
    expect(screen.queryByText('機能の中身')).toBeNull()
  })
})
