// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExternalImportWorkspace, type LineMenu } from '@/v8/rich-menus/external-import'
import { moveTargetingGroup } from '@/v8/rich-menus/targeting-order'

const mocks = vi.hoisted(() => ({
  listPage: vi.fn(),
  reorderPriorities: vi.fn(),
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
        reorderPriorities: mocks.reorderPriorities,
        externalList: mocks.externalList,
        tapSummary: mocks.tapSummary,
      },
    },
  }
})

import RichMenusListV8 from '@/v8/rich-menus/list'

const GROUPS = [
  {
    id: 'g-1', lineAccountId: 'acc-1', name: '優先メニュー1', status: 'published', isDefaultForAll: false,
    priority: 0, targetingPriority: 0, targetMode: 'tag', targetTagId: 't-1', targetTagName: 'VIP', size: 'large', chatBarText: 'メニュー',
    folderId: null, pagesCount: 1, areasCount: 2, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', version: 1,
  },
  {
    id: 'g-2', lineAccountId: 'acc-1', name: '優先メニュー2', status: 'published', isDefaultForAll: false,
    priority: 1, targetingPriority: 1, targetMode: 'tag', targetTagId: 't-2', targetTagName: '新規', size: 'large', chatBarText: 'メニュー',
    folderId: null, pagesCount: 1, areasCount: 2, createdAt: '2026-10-02T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', version: 1,
  },
]

beforeEach(() => {
  mocks.foldersList.mockResolvedValue({ success: true, data: [] })
  mocks.externalList.mockResolvedValue({ success: true, data: { currentDefault: null, lineMenus: [] } })
  mocks.tapSummary.mockResolvedValue({ success: true, data: { totals: {}, measuredDays: 30 } })
  mocks.listPage.mockResolvedValue({
    success: true,
    data: { items: GROUPS, total: 2, facets: { published: 2, draft: 0, scheduled: 0, targeting: 2, folderCounts: { __unfiled__: 2 } } },
  })
  mocks.reorderPriorities.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('リッチメニュー一覧・取り込み・優先順の動作契約', () => {
  it('既定で出す順番で取得し、優先順の案内と全件一括並び替えを備える', async () => {
    render(React.createElement(RichMenusListV8))
    expect(await screen.findByText('優先メニュー1')).toBeTruthy()
    expect(mocks.listPage).toHaveBeenCalledWith('acc-1', expect.objectContaining({ page: 1 }))
    expect(document.body.textContent).toContain('出す順番')
    const pageHelp = document.querySelector('header button[aria-haspopup], header button[aria-label*="説明"]')
    if (pageHelp) fireEvent.click(pageHelp)
    expect(document.body.textContent).toContain('上のメニューが優先されます。')
    expect(document.body.textContent).toContain('いちばん上の1つだけが出ます。')

    const moved = moveTargetingGroup(GROUPS as never, 'g-2', -1)
    expect(moved.map((u) => u.id)).toEqual(['g-2', 'g-1'])
  })

  it('一覧取得失敗時は件数KPIを0件と断定しない', async () => {
    mocks.listPage.mockRejectedValue(new Error('network'))
    render(React.createElement(RichMenusListV8))
    expect((await screen.findAllByText(/読み込めませんでした/)).length).toBeGreaterThan(0)
    expect(document.querySelector('[data-design="KPIs"]')?.textContent).not.toContain('0件')
  })

  it('LINEから読んだ面ごとの動きを取り込み前に日本語で表示する', () => {
    const externalMenu: LineMenu = {
      richMenuId: 'rm-ext-1',
      name: '既存メニュー',
      chatBarText: '開く',
      size: { width: 2500, height: 1686 },
      areasCount: 3,
      areas: [
        { bounds: { x: 0, y: 0, width: 800, height: 800 }, action: { type: 'uri', label: 'A', url: 'https://example.com/shop', text: null, displayText: null, richMenuAliasId: null, supported: true, unsupportedReason: null } },
        { bounds: { x: 800, y: 0, width: 800, height: 800 }, action: { type: 'message', label: 'B', url: null, text: '予約したい', displayText: null, richMenuAliasId: null, supported: true, unsupportedReason: null } },
        { bounds: { x: 1600, y: 0, width: 800, height: 800 }, action: { type: 'camera', label: 'C', url: null, text: null, displayText: null, richMenuAliasId: null, supported: false, unsupportedReason: 'unsupported_or_incomplete_action' } },
      ],
      isCurrentDefault: false,
      adminManaged: false,
      adminInfo: null,
    }
    const onImport = vi.fn()
    render(React.createElement(ExternalImportWorkspace, {
      external: { currentDefault: null, lineMenus: [externalMenu] },
      loading: false,
      error: null,
      onBack: vi.fn(),
      onReload: vi.fn(),
      onImport,
    }))
    expect(document.body.textContent).toContain('URLを開く（https://example.com/shop）')
    expect(document.body.textContent).toContain('メッセージを送る「予約したい」')
    expect(document.body.textContent).toContain('未対応の動き')
    const importBtns = screen.getAllByRole('button', { name: /取り込む/ })
    fireEvent.click(importBtns[importBtns.length - 1]!)
    expect(onImport).toHaveBeenCalledWith(externalMenu)
  })
})
