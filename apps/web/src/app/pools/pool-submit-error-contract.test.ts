// @vitest-environment happy-dom
/*
 * 新規プール作成の送信失敗と、プール所属アカウントの読込・追加失敗の振る舞いを実描画で確かめる。
 */
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  poolsList: vi.fn(),
  poolsCreate: vi.fn(),
  accountsList: vi.fn(),
  accountsAdd: vi.fn(),
  lineAccountsList: vi.fn(),
  routerPush: vi.fn(),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: fx.routerPush, replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/pools',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: ({ children, href, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; prefetch?: boolean }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('@/lib/pools-availability', () => ({ isPoolsFeatureAvailable: async () => true }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1' }) }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      pools: {
        ...actual.api.pools,
        list: fx.poolsList,
        create: fx.poolsCreate,
        accounts: {
          ...actual.api.pools.accounts,
          list: fx.accountsList,
          add: fx.accountsAdd,
        },
      },
      lineAccounts: {
        ...actual.api.lineAccounts,
        list: fx.lineAccountsList,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import PoolCreateV8 from '@/v8/settings/pools/create'
import PoolsV8 from '@/v8/settings/pools/pools'

beforeEach(() => {
  vi.clearAllMocks()
  fx.lineAccountsList.mockResolvedValue({
    success: true,
    data: [{ id: 'acc-1', name: '本店' }, { id: 'acc-2', name: '渋谷店' }],
  })
  fx.poolsList.mockResolvedValue({
    success: true,
    data: [{ id: 'p1', name: 'メイン', slug: 'main', isMain: true, updatedAt: '2026-10-01T00:00:00Z', confirmationRevision: 1 }],
  })
  fx.accountsList.mockResolvedValue({ success: true, data: [{ id: 'm1', lineAccountId: 'acc-1' }] })
  fx.accountsAdd.mockResolvedValue({ success: true, data: {} })
})

afterEach(cleanup)

describe('新規プール作成の送信失敗', () => {
  it('APIが例外を投げても送信中のまま固まらず、生の例外を出さずに失敗を伝えて遷移しない', async () => {
    fx.poolsCreate.mockRejectedValueOnce(new ApiError(500, 'raw_internal_exception'))
    render(React.createElement(PoolCreateV8))
    await screen.findByText('本店')
    fireEvent.change(screen.getByRole('textbox', { name: /プール名/ }), { target: { value: '渋谷エリア' } })
    fireEvent.change(screen.getByRole('textbox', { name: /URLに使う名前/ }), { target: { value: 'shibuya' } })
    const submit = screen.getByRole('button', { name: /保存してURLを発行/ }) as HTMLButtonElement
    fireEvent.click(submit)
    await waitFor(() => expect(submit.disabled).toBe(false))
    expect(document.body.textContent).not.toContain('raw_internal_exception')
    expect(document.body.textContent).toContain('もう一度お試しください')
    expect(fx.routerPush).not.toHaveBeenCalled()
  })

  it('400系のAPIエラーは利用者に伝わる理由を出し、success:false でも遷移しない', async () => {
    fx.poolsCreate.mockRejectedValueOnce(new ApiError(400, '同じURL名がすでに使われています'))
    render(React.createElement(PoolCreateV8))
    await screen.findByText('本店')
    fireEvent.change(screen.getByRole('textbox', { name: /プール名/ }), { target: { value: '渋谷エリア' } })
    fireEvent.change(screen.getByRole('textbox', { name: /URLに使う名前/ }), { target: { value: 'shibuya' } })
    fireEvent.click(screen.getByRole('button', { name: /保存してURLを発行/ }))
    expect(await screen.findByText('同じURL名がすでに使われています')).toBeTruthy()
    expect(fx.routerPush).not.toHaveBeenCalled()

    fx.poolsCreate.mockResolvedValueOnce({ success: false, error: '保存に失敗しました' })
    fireEvent.click(screen.getByRole('button', { name: /保存してURLを発行/ }))
    await waitFor(() => expect(fx.poolsCreate).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('保存に失敗しました')).toBeTruthy()
    expect(fx.routerPush).not.toHaveBeenCalled()
  })
})

describe('プール所属アカウントの読み込み・追加失敗', () => {
  it('所属一覧の取得失敗は「所属アカウントなし」と見せず、失敗の案内を出す', async () => {
    fx.accountsList.mockRejectedValueOnce(new Error('network_down'))
    render(React.createElement(PoolsV8))
    await screen.findByText(/所属アカウントを読み込めませんでした/)
    expect(screen.queryByText('所属アカウントなし')).toBeNull()
    expect(document.body.textContent).not.toContain('network_down')
  })

  it('アカウント追加が失敗したら生のAPIエラーを出さず運用の言葉で案内する', async () => {
    fx.accountsAdd.mockResolvedValueOnce({ success: false, error: 'raw_add_error' })
    render(React.createElement(PoolsV8))
    await screen.findByText('本店')
    fireEvent.click(screen.getByRole('button', { name: /アカウントを追加/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '渋谷店' }))
    await screen.findByText(/このアカウントをプールに追加できませんでした/)
    expect(document.body.textContent).not.toContain('raw_add_error')
  })
})
