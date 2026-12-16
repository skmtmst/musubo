// @vitest-environment happy-dom
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { flushListUrlState } from '@/components/shared/list-url-state'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const attention = vi.hoisted(() => vi.fn())
const accountFolders = vi.hoisted(() => vi.fn())
const accounts = vi.hoisted(() => vi.fn())
const checkConnection = vi.hoisted(() => vi.fn())
const importState = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
const select = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))

vi.mock('@/lib/api/helpers/styles', () => ({ hqStyleApi: { attention } }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    fetchApi: checkConnection,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: accounts, accountEntry: importState },
      lineAccountFolders: { ...actual.api.lineAccountFolders, list: accountFolders },
      tenants: { ...actual.api.tenants, me: vi.fn(async () => ({ success: true, data: { name: '然 -NEN-' } })) },
    },
  }
})
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/hq/platform-notices', () => ({ default: () => null }))
vi.mock('@/lib/staff-role', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => role.value,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [], setSelectedAccountId: select, refreshAccounts: async () => {} }),
}))

import HqHomeV8 from './home'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const makeAccount = (id: string, name: string, order: number) => ({
  id,
  revision: 1,
  channelId: `200000000${order}`,
  name,
  displayName: name,
  basicId: `@basic${order}`,
  isActive: true,
  country: null,
  role: null,
  displayOrder: order,
  archivedAt: null,
  tags: [],
  stats: { friendCount: 10 - order, activeScenarios: 0, messagesThisMonth: 0, staffCount: 1 },
  connection: { status: 'ok', checkedAt: new Date().toISOString(), tokenExpired: false, issues: [] },
})

beforeEach(() => {
  forgetSessionSnapshot()
  flushListUrlState()
  role.value = verifiedStaffRole('owner')
  attention.mockResolvedValue({ success: true, data: { items: [] } })
  accountFolders.mockResolvedValue({ success: true, data: { folders: [], total: 0, unclassifiedCount: 0 } })
  accounts.mockResolvedValue({
    success: true,
    data: [makeAccount('acc-1', '銀座本店', 1), makeAccount('acc-2', '渋谷支店', 2)],
  })
  checkConnection.mockResolvedValue({ success: true })
  importState.mockReset()
  push.mockReset()
})

afterEach(cleanup)

describe('統括アカウント一覧「入る」ボタンのスピナーと連動防止', () => {
  it('カード内の「入る」を押すと押したカードだけ「移動中…」スピナーになり、他カードは連動せず、二度押しされない', async () => {
    const hold = deferred<{ success: boolean; data: { destination: string; canResume: boolean } }>()
    importState.mockReturnValueOnce(hold.promise)

    render(<HqHomeV8 />)
    const enter1 = await screen.findByRole('button', { name: '銀座本店 へ入る' })
    const enter2 = await screen.findByRole('button', { name: '渋谷支店 へ入る' })

    fireEvent.click(enter1)
    fireEvent.click(enter1)

    expect(importState).toHaveBeenCalledTimes(1)
    expect(enter1.getAttribute('aria-busy')).toBe('true')
    expect(enter1.textContent).toContain('移動中…')
    expect(enter1.textContent).not.toContain('保存しています…')

    // 2枚目の「入る」は連動して回らない
    expect(enter2.getAttribute('aria-busy')).toBeNull()
    expect(enter2.textContent).toContain('入る')
    expect(enter2.textContent).not.toContain('移動中…')

    await act(async () => {
      hold.resolve({ success: true, data: { destination: 'dashboard', canResume: false } })
      await hold.promise
    })

    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/')
    })
  })
})
