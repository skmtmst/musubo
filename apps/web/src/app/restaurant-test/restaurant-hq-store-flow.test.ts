// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  redirect: vi.fn(),
  push: vi.fn(),
  pageTitles: [] as string[],
  crumbs: [] as Array<Array<{ label: string; href?: string }>>,
  selectedAccountId: 'account-1' as string | null,
  clearSelectedAccountId: vi.fn(),
  snapshot: vi.fn(),
  termsAgreement: vi.fn(),
  clearStoreSelection: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: state.redirect,
  useRouter: () => ({ push: state.push, replace: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/restaurant-test/dashboard',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: (title: string) => { state.pageTitles.push(title) },
  usePageCrumbs: (items: Array<{ label: string; href?: string }>) => { state.crumbs.push(items) },
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: state.selectedAccountId,
    selectedAccount: state.selectedAccountId ? { id: state.selectedAccountId, name: '銀座店' } : null,
    accounts: [],
    loading: false,
    clearSelectedAccountId: state.clearSelectedAccountId,
  }),
}))
vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
  useStaffIdentity: () => ({ id: 'u1', name: '統括オーナー', role: 'owner', accountScope: 'all', assignedLineAccountId: null }),
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      hqBilling: { ...actual.api.hqBilling, summary: vi.fn(async () => ({ success: false, data: null })) },
    },
  }
})
vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return {
    ...actual,
    restaurantTestApi: {
      ...actual.restaurantTestApi,
      snapshot: state.snapshot,
      termsAgreement: state.termsAgreement,
      clearStoreSelection: state.clearStoreSelection,
    },
  }
})
vi.mock('@/v8/restaurant/booking-kit/use-table-definition', () => ({
  useTableDefinition: () => ({ begin: () => 1, accept: () => {}, tableDefinition: undefined }),
}))

import RestaurantIndex from './page'
import RestaurantStores from './stores/page'
import RestaurantShell from '@/v8/restaurant/booking-kit/shell'
import { SidebarAccountMenu } from '@/components/hq/account-menu'
import TermsV8 from '@/v8/restaurant/terms/terms'
import StoreNewV8 from '@/v8/restaurant/store-new/store-new'
import { restaurantTestApi } from '@/lib/restaurant-test-api'

beforeEach(() => {
  state.redirect.mockClear()
  state.push.mockClear()
  state.pageTitles = []
  state.crumbs = []
  state.selectedAccountId = 'account-1'
  state.clearSelectedAccountId.mockClear()
  state.snapshot.mockResolvedValue({
    data: {
      organization: null,
      stores: [],
      memberships: [], tables: [], menuItems: [], reservations: [], reservationTotal: 0,
      inventory: [], approvals: [], connectors: [], reviews: [], posts: [], lineFlows: [],
    },
  })
  state.termsAgreement.mockResolvedValue({ data: { agreedVersion: null, agreedAt: null } })
  state.clearStoreSelection.mockResolvedValue({ success: true })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('飲食店向けHQと店舗追加動線', () => {
  it('店舗一覧と追加の重複入口を統括へ転送する', () => {
    RestaurantIndex()
    expect(state.redirect).toHaveBeenLastCalledWith('/hq')
    RestaurantStores()
    expect(state.redirect).toHaveBeenLastCalledWith('/hq')
    expect(state.redirect).toHaveBeenCalledTimes(2)
  })

  it('公開bootstrapを持たず、空組織では統括からの店舗登録を案内する', async () => {
    expect('bootstrap' in restaurantTestApi).toBe(false)
    render(React.createElement(
      RestaurantShell,
      {
        boardId: 'TEST',
        title: 'テスト',
        description: '説明',
      } as Omit<React.ComponentProps<typeof RestaurantShell>, 'children'>,
      (() => React.createElement('div', null, '本体')) as unknown as React.ReactNode,
    ))
    expect(await screen.findByText('統括から店舗を登録してください。')).toBeTruthy()
    expect(document.body.textContent).not.toContain('テスト領域を作る')
  })

  it('統括へ戻る操作はセッション解除APIを呼んで /hq へ遷移し、URLへstoreを付けない', async () => {
    expect(typeof restaurantTestApi.selectStore).toBe('function')
    expect(typeof restaurantTestApi.clearStoreSelection).toBe('function')
    render(React.createElement(SidebarAccountMenu, { hq: false }))
    const trigger = screen.getByRole('button')
    fireEvent.click(trigger)
    const back = await screen.findByRole('menuitem', { name: /統括に戻る/ })
    fireEvent.click(back)
    await waitFor(() => expect(state.clearStoreSelection).toHaveBeenCalledWith('account-1'))
    await waitFor(() => expect(state.push).toHaveBeenCalledWith('/hq'))
    expect(state.push.mock.calls.every(([url]) => !String(url).includes('?store='))).toBe(true)
  })

  it('店舗追加と利用規約はページタイトルを登録し、店舗未選択でも利用規約同意から進める', async () => {
    state.selectedAccountId = null
    render(React.createElement(TermsV8))
    expect(state.pageTitles).toContain('利用規約')
    expect(state.crumbs.some((list) => list.some((c) => c.label === '店舗を追加' && c.href === '/restaurant-test/stores/new'))).toBe(true)
    cleanup()

    render(React.createElement(StoreNewV8))
    expect(state.pageTitles).toContain('店舗を追加')
    expect(await screen.findByRole('region', { name: '利用規約' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('チャネルアクセストークン（長期）')
    expect(document.body.textContent).not.toContain('ベーシックIDを入力')
    expect(document.body.textContent).not.toContain('一意制約')
  })
})
