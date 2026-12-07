// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listPage: vi.fn(),
  foldersList: vi.fn(),
  externalList: vi.fn(),
  tapSummary: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/rich-menus',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '公式A' }, loading: false }),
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
    fetchApi: vi.fn(async () => ({ success: true, data: [] })),
    api: {
      ...actual.api,
      folders: { ...actual.api.folders, list: mocks.foldersList },
      richMenuGroups: {
        ...actual.api.richMenuGroups,
        listPage: mocks.listPage,
        externalList: mocks.externalList,
        tapSummary: mocks.tapSummary,
      },
    },
  }
})

import RichMenusListV8 from '@/v8/rich-menus/list'

// 作る画面の右列380px固定幅はhappy-domで計算できないためCSSを直接検査する。
const CREATE_CSS = readFileSync(join(__dirname, './new/create-v8.module.css'), 'utf8')

beforeEach(() => {
  mocks.foldersList.mockResolvedValue({ success: true, data: [] })
  mocks.externalList.mockResolvedValue({ success: true, data: { currentDefault: null, lineMenus: [] } })
  mocks.tapSummary.mockResolvedValue({ success: true, data: { totals: {}, measuredDays: 30 } })
  mocks.listPage.mockResolvedValue({
    success: true,
    data: { items: [], total: 0, facets: { published: 0, draft: 0, scheduled: 0, targeting: 0, folderCounts: { __unfiled__: 0 } } },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('リッチメニューの数の帯と作成右列幅', () => {
  it('一覧の数の帯は共通KpiBandで1本の帯として描画される', async () => {
    const { container } = render(React.createElement(RichMenusListV8))
    await waitFor(() => expect(mocks.listPage).toHaveBeenCalled())
    expect(container.querySelector('[data-design="KPIs"]')).not.toBeNull()
    expect(screen.getByRole('heading', { name: 'リッチメニュー' })).toBeTruthy()
  })

  it('作る画面の右の列は380pxを保つ', () => {
    expect(CREATE_CSS).toMatch(/\.grid \{[^}]*minmax\(0, 1fr\) 380px/)
  })
})
