// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { folderDeleteErrorMessage, folderSaveErrorMessage } from './folder-editor-state'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  params: new URLSearchParams(),
  role: 'owner' as 'owner' | 'viewer',
  tagGroupsList: vi.fn(),
  tagGroupsCreate: vi.fn(),
  tagGroupsUpdate: vi.fn(),
  tagGroupsDelete: vi.fn(),
  tagsList: vi.fn(),
  listStats: vi.fn(),
}))

const stableRouter = { push: mocks.push, replace: vi.fn() }
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => mocks.params,
  usePathname: () => '/tags/folders/new',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
const stableAccount = { selectedAccountId: 'acc-1', loading: false }
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccount,
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => mocks.role,
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: mocks.tagsList },
      listStats: { ...actual.api.listStats, get: mocks.listStats },
      featureSettings: {
        ...actual.api.featureSettings,
        visibility: vi.fn(async () => ({ success: true as const, data: { features: {} } })),
      },
      tagGroups: {
        ...actual.api.tagGroups,
        list: mocks.tagGroupsList,
        create: mocks.tagGroupsCreate,
        update: mocks.tagGroupsUpdate,
        delete: mocks.tagGroupsDelete,
      },
    },
  }
})

import FolderPage from '@/v8/tags/folder-page'
import TagsTab from '@/v8/tags/tags-tab'
import { ApiError } from '@/lib/api'

beforeEach(() => {
  mocks.params = new URLSearchParams()
  mocks.role = 'owner'
  mocks.tagGroupsList.mockResolvedValue({ success: true, data: [{ id: 'g-1', name: '既存フォルダ', color: '#087a3e', accountId: 'acc-1' }] })
  mocks.tagGroupsCreate.mockResolvedValue({ success: true, data: { id: 'g-new' } })
  mocks.tagGroupsUpdate.mockResolvedValue({ success: true, data: { id: 'g-1' } })
  mocks.tagGroupsDelete.mockResolvedValue({ success: true, data: {} })
  mocks.tagsList.mockResolvedValue({ success: false, error: 'network' })
  mocks.listStats.mockResolvedValue({ success: false, error: 'none' })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('フォルダ作成・編集とタグ一覧KPIの振る舞い', () => {
  it('編集読み込みの失敗・403権限不足を言い分け、60文字上限とフォルダ削除確認を備える', async () => {
    expect(folderSaveErrorMessage(409)).not.toBe(folderDeleteErrorMessage(409))

    mocks.params = new URLSearchParams('id=g-1')
    mocks.tagGroupsList.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(React.createElement(FolderPage))
    expect(await screen.findByText(/見る権限がありません/)).toBeTruthy()
    cleanup()

    mocks.tagGroupsList.mockResolvedValueOnce({ success: true, data: [{ id: 'g-1', name: '既存フォルダ', color: '#087a3e', accountId: 'acc-1' }] })
    render(React.createElement(FolderPage))
    const input = await screen.findByDisplayValue('既存フォルダ') as HTMLInputElement
    expect(input.maxLength).toBe(60)
    expect(mocks.tagGroupsList).toHaveBeenCalledWith('acc-1')

    fireEvent.click(screen.getByRole('button', { name: '削除する' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('中にあるタグは削除されず、未分類へ戻ります。')
    expect(within(dialog).getByRole('button', { name: '削除する' })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '削除する' }))
    await waitFor(() => expect(mocks.tagGroupsDelete).toHaveBeenCalledWith('g-1', 'acc-1'))
  })

  it('タグ一覧は取得失敗時も指標カード4枚の見出しを残し、画面内にh1を置かない', async () => {
    const { container } = render(React.createElement(TagsTab, {
      onCountChange: () => {},
      onHeadingAction: () => {},
    } as never))
    await waitFor(() => expect(mocks.tagsList).toHaveBeenCalled())
    for (const title of ['未使用', '付けている友だち', '今月付けた回数', '整理の候補']) {
      expect(document.body.textContent).toContain(title)
    }
    expect(container.querySelector('h1')).toBeNull()
  })
})
