// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const mocks = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'viewer',
  canAccess: true,
  foldersList: vi.fn(),
  eventsList: vi.fn(),
  commonVarsList: vi.fn(),
  templatesList: vi.fn(),
  templatesSummary: vi.fn(),
  accountsList: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/events',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => verifiedStaffRole(mocks.role),
  canManageRole: () => mocks.role === 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => mocks.canAccess }))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    eventsApi: { ...actual.eventsApi, list: mocks.eventsList },
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: mocks.foldersList },
      commonVars: { ...actual.api.commonVars, list: mocks.commonVarsList },
      templates: { ...actual.api.templates, list: mocks.templatesList },
      lineAccounts: { ...actual.api.lineAccounts, list: mocks.accountsList },
    },
  }
})

import EventsListV8 from '@/v8/events/list'
import CommonVarsList from '@/v8/common-vars/list'

const SRC = join(__dirname, '..', '..')

beforeEach(() => {
  mocks.role = 'owner'
  mocks.canAccess = true
  mocks.foldersList.mockResolvedValue({ success: true, data: [{ id: 'fld-1', name: '通常', kind: 'event', color: '#2f6fde', sortOrder: 0 }] })
  mocks.eventsList.mockResolvedValue({
    success: true,
    data: { items: [], summary: { total: 0, open: 0, draft: 0, full: 0, upcoming: 0 } },
  })
  mocks.commonVarsList.mockResolvedValue({ success: true, data: [] })
  mocks.templatesList.mockResolvedValue({ success: true, data: [] })
  mocks.accountsList.mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店' }] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('フォルダ欄の共通幅・権限・専用種別の契約', () => {
  it('ListPageのフォルダ列幅とリマインダの折り返しCSSを保つ', () => {
    const templateCss = readFileSync(join(SRC, 'components/templates/page-templates.module.css'), 'utf8')
    const styles = templateCss
    expect(templateCss).toMatch(/\.folders \{[^}]*width: var\(--tpl-folder-width\)/)
    expect(styles).toContain('flex-shrink: 0')

    const css = readFileSync(join(SRC, 'app/reminders/list-v8.module.css'), 'utf8')
    expect(css).toMatch(/grid-template-columns:\s*200px minmax\(0, 1fr\)/)
    expect(css).toMatch(/@container[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s)

    const richMenus = readFileSync(join(SRC, 'app/rich-menus/page.tsx'), 'utf8')
    expect(richMenus).not.toContain('lg:grid-cols-[16rem_minmax(0,1fr)]')
  })

  it('イベント一覧はevent種別のフォルダを取得し、管理者にはフォルダ追加を許可し閲覧のみでは権限ロックにする', async () => {
    render(React.createElement(EventsListV8))
    await waitFor(() => expect(mocks.foldersList).toHaveBeenCalledWith('event', 'acc-1'))
    const ownerAddBtn = await screen.findByRole('button', { name: /フォルダを追加/ })
    expect(ownerAddBtn.getAttribute('aria-disabled')).not.toBe('true')
    cleanup()

    mocks.role = 'viewer'
    mocks.canAccess = false
    render(React.createElement(EventsListV8))
    await waitFor(() => expect(mocks.foldersList).toHaveBeenCalledWith('event', 'acc-1'))
    const viewerAddBtn = screen.queryByRole('button', { name: /^フォルダを追加$/ })
    expect(viewerAddBtn === null || viewerAddBtn.getAttribute('aria-disabled') === 'true').toBe(true)
  })

  it('共通情報一覧は共通フォルダ欄を描画し、権限があるときフォルダ追加操作を提供する', async () => {
    render(React.createElement(CommonVarsList))
    await waitFor(() => expect(mocks.foldersList).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: /フォルダを追加/ })).toBeTruthy()
  })
})
