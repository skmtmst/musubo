// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  grouped: vi.fn(),
  accounts: [{ id: 'acc-1', name: '公式A', isActive: true }],
  summary: { stats: { uniquePeople: 10 }, loading: false, error: false, reload: vi.fn() },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/users',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: mocks.accounts, loading: false }),
}))
vi.mock('@/components/users/use-users-summary', () => ({
  useUsersSummary: () => mocks.summary,
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: async () => ({ success: true, data: mocks.accounts }) },
      usersGrouped: { ...actual.api.usersGrouped, list: mocks.grouped },
    },
  }
})

import UsersV8 from './users-screen'

beforeEach(() => {
  mocks.grouped.mockResolvedValue({
    success: true,
    data: { rows: [], items: [], total: 0, page: 1, pageSize: 50 },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('UID絞り込みはAPIと画面を通して全件へかかる', () => {
  it('実APIクライアントはuidパラメータをURLに付与する', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ success: true, data: { rows: [], total: 0, page: 1, pageSize: 50 } }), { status: 200 }),
    )
    const actualMod = await vi.importActual<typeof import('@/lib/api')>('@/lib/api')
    await actualMod.api.usersGrouped.list({ uid: 'linked', page: 1 })
    expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('uid=linked'), expect.anything())
    await actualMod.api.usersGrouped.list({ uid: 'unlinked', page: 1 })
    expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('uid=unlinked'), expect.anything())
  })

  it('画面でUID絞り込みを変えるとuid付きかつ1ページ目で再取得する', async () => {
    render(React.createElement(UsersV8))
    await waitFor(() => expect(mocks.grouped).toHaveBeenCalled())
    const uidSelect = screen.getByRole('button', { name: 'UID連携で絞り込む' })
    fireEvent.click(uidSelect)
    fireEvent.click(within(await screen.findByRole('option', { name: '連携済み' })).getByText('連携済み'))
    await waitFor(() => expect(mocks.grouped).toHaveBeenCalledWith(expect.objectContaining({ uid: 'linked', page: 1 })))
  })
})
