// @vitest-environment happy-dom
import React, { createElement } from 'react'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { TextField } from './text-field'
import Select from './select'
import SearchField from './search-field'
import Button from './button'

const mocks = vi.hoisted(() => ({
  useMergedUsers: vi.fn(),
  broadcastsList: vi.fn(),
  foldersList: vi.fn(),
  tagsList: vi.fn(),
  tagGroupsList: vi.fn(),
  listStatsGet: vi.fn(),
  broadcastKpis: vi.fn(),
  broadcastViews: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableRole = verifiedStaffRole('owner')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/users',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  canManageRole: () => true,
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/v8/users', () => ({
  USERS_PAGE_SIZE: 20,
  useMergedUsers: () => mocks.useMergedUsers(),
}))
vi.mock('@/components/users/use-users-summary', () => ({
  useUsersSummary: () => ({ loading: false, error: null, data: { totalPeople: 1, linkedUid: 1, multiAccount: 0, unlinked: 0 } }),
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        list: mocks.broadcastsList,
        kpis: mocks.broadcastKpis,
        savedViews: { ...actual.api.broadcasts.savedViews, list: mocks.broadcastViews },
      },
      folders: { ...actual.api.folders, list: mocks.foldersList },
      tags: { ...actual.api.tags, list: mocks.tagsList },
      tagGroups: { ...actual.api.tagGroups, list: mocks.tagGroupsList },
      listStats: { ...actual.api.listStats, get: mocks.listStatsGet },
    },
  }
})

import UsersV8 from '@/app/users/users-screen'
import BroadcastsListV8 from '@/v8/broadcasts/list'

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')

beforeEach(() => {
  mocks.useMergedUsers.mockReturnValue({
    rows: [],
    total: 0,
    memberTotal: 0,
    page: 1,
    setPage: vi.fn(),
    search: '',
    setSearch: vi.fn(),
    uidFilter: 'all',
    setUidFilter: vi.fn(),
    accountFilter: 'all',
    setAccountFilter: vi.fn(),
    accounts: [{ id: 'acc-1', name: '本店' }],
    accountOptions: [{ id: 'acc-1', name: '本店' }],
    loading: false,
    error: null,
    reload: vi.fn(),
    onlyDups: false,
    setOnlyDups: vi.fn(),
  })
  mocks.broadcastsList.mockResolvedValue({ success: true, data: [], pagination: { total: 0, limit: 20, offset: 0 } })
  mocks.foldersList.mockResolvedValue({ success: true, data: [] })
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
  mocks.tagGroupsList.mockResolvedValue({ success: true, data: [] })
  mocks.listStatsGet.mockResolvedValue({ success: true, data: {} })
  mocks.broadcastKpis.mockResolvedValue({ success: true, data: { total: 0, sent: 0, scheduled: 0, draft: 0 } })
  mocks.broadcastViews.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('V8 の入力・選択・押し口規定', () => {
  it('入力と操作の名前・値・更新先を保つ', () => {
    const change = vi.fn(), save = vi.fn()
    render(createElement('div', null,
      createElement(TextField, { 'aria-label': '名前', value: '初期値', onChange: event => change(event.target.value) }),
      createElement(SearchField, { 'aria-label': '検索', value: '', onChange: () => {} }),
      createElement(Select, { 'aria-label': '状態', value: 'all', options: [{ value: 'all', label: 'すべて' }], onChange: () => {} }),
      createElement(Button, { onClick: save }, '保存する'),
    ))
    expect((screen.getByRole('textbox', { name: '名前' }) as HTMLInputElement).value).toBe('初期値')
    expect(screen.getByRole('searchbox', { name: '検索' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '状態' })).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: '名前' }), { target: { value: '新しい値' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(change).toHaveBeenCalledWith('新しい値')
    expect(save).toHaveBeenCalledOnce()
  })

  it('素の選択欄にも高さ・白背景・右12pxの矢印余白を適用する', () => {
    const globals = read('../../app/globals.css')
    const rule = globals.match(/select:not\(\[multiple\]\):not\(\.appearance-none\)\s*{([^}]*)}/s)?.[1]

    expect(rule).toBeDefined()
    expect(rule).toMatch(/min-height:\s*36px/)
    expect(rule).toMatch(/padding-right:\s*36px/)
    expect(rule).toMatch(/background-color:\s*var\(--color-canvas\)/)
    expect(rule).toMatch(/background-position:\s*right 12px center/)
  })

  it('共有部品の CSS Module はすべて components レイヤーに置く', () => {
    const modules = readdirSync(__dirname).filter((name) => name.endsWith('.module.css'))
    const offenders = modules.filter((name) => !read(`./${name}`).includes('@layer components'))
    expect(offenders).toEqual([])
  })

  it('components loaded before globals still establish the same cascade order', () => {
    expect(read('../../app/globals.css')).toMatch(/^@layer properties,\s*theme,\s*base,\s*components,\s*utilities;/)
    const modules = readdirSync(__dirname).filter(name => name.endsWith('.module.css'))
    for (const name of modules) {
      expect(read(`./${name}`), name).toMatch(/^@layer properties,\s*theme,\s*base,\s*components,\s*utilities;/)
    }
  })

  it('統合ユーザーと一斉配信は共通Select・共通SearchFieldを描画し、素のselect・type=searchを残さない', async () => {
    const usersView = render(createElement(UsersV8))
    expect(screen.getByRole('button', { name: 'UID連携で絞り込む' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '所属アカウントで絞り込む' })).toBeTruthy()
    expect(usersView.container.querySelector('select')).toBeNull()
    cleanup()

    const broadcastsView = render(createElement(BroadcastsListV8))
    const searchInput = await screen.findByRole('searchbox')
    expect(searchInput).toBeTruthy()
    expect(broadcastsView.container.querySelector('select')).toBeNull()
    expect(read('../../v8/broadcasts/list.tsx')).not.toContain('type="search"')
  })
})
