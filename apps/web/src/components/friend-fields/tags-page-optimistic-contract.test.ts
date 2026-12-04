// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { FolderDotName } from '@/components/shared/folder-dot'

const mocks = vi.hoisted(() => ({
  tagsList: vi.fn(),
  tagUpdate: vi.fn(),
  tagGroupsList: vi.fn(),
  listStats: vi.fn(),
  tagDefinition: vi.fn(),
  tagDependencies: vi.fn(),
  tagUpdateDefinition: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams('id=t-1')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/tags/edit',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => verifiedStaffRole('owner'),
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: {
        ...actual.api.tags,
        list: mocks.tagsList,
        update: mocks.tagUpdate,
        definition: mocks.tagDefinition,
        dependencies: mocks.tagDependencies,
        updateDefinition: mocks.tagUpdateDefinition,
        retroactivePreview: vi.fn(async () => ({ success: true, data: { eligible: 0, alreadyGranted: 0, total: 0 } })),
      },
      tagGroups: { ...actual.api.tagGroups, list: mocks.tagGroupsList },
      listStats: { ...actual.api.listStats, get: mocks.listStats },
    },
  }
})

import TagsTab from '@/v8/tags/tags-tab'
import TagEditV8 from '@/v8/tag-edit/edit'
import { ApiError } from '@/lib/api'

const TAG = {
  id: 't-1', name: 'VIP会員', color: '#087a3e', groupId: 'g-1', friendCount: 3, isStarred: false,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
  lineAccountId: 'acc-1', status: 'active', cleanupReasons: [], version: 2,
}

beforeEach(() => {
  mocks.tagsList.mockResolvedValue({ success: true, data: [TAG] })
  mocks.tagUpdate.mockResolvedValue({ success: true, data: TAG })
  mocks.tagGroupsList.mockResolvedValue({ success: true, data: [{ id: 'g-1', name: 'お得意様', color: '#087a3e', accountId: 'acc-1' }] })
  mocks.listStats.mockResolvedValue({ success: false, error: 'none' })
  mocks.tagDefinition.mockResolvedValue({ success: true, data: { tag: TAG, automation: null } })
  mocks.tagDependencies.mockResolvedValue({ success: true, data: { friendCount: 3, broadcasts: [], scenarios: [], autoReplies: [], forms: [], savedSearches: [], richMenus: [], automations: [] } })
  mocks.tagUpdateDefinition.mockResolvedValue({ success: true, data: { replayed: false, queued: 0 } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('タグ一覧・編集のフォルダ移動・版付き更新・競合処理', () => {
  it('一覧はフォルダ色の丸と全文titleを出し、行メニューからフォルダへ移動できる', async () => {
    render(React.createElement(FolderDotName, { folder: { name: 'お得意様', color: '#087a3e' } }, 'VIP会員'))
    const dot = screen.getByRole('img', { name: 'フォルダ：お得意様' })
    expect(dot.getAttribute('title')).toBe('フォルダ：お得意様')
    cleanup()

    render(React.createElement(TagsTab, { accountId: 'acc-1', canEdit: true, narrow: false, csvOpen: false, onCsvClose: () => {} }))
    expect(await screen.findByText('VIP会員')).toBeTruthy()
    expect(document.querySelector('[aria-label="フォルダを選ぶ"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'タグ「VIP会員」の操作' }))
    expect(await screen.findByRole('menuitem', { name: 'フォルダへ移す' })).toBeTruthy()
  })

  it('編集画面は所属フォルダと表示設定を版付きで保存し、409競合時は競合帯を出す', async () => {
    render(React.createElement(TagEditV8))
    expect(await screen.findByDisplayValue('VIP会員')).toBeTruthy()
    expect(document.body.textContent).toContain('所属フォルダ')

    fireEvent.click(screen.getByRole('switch', { name: '友だち一覧に出す' }))
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(mocks.tagUpdateDefinition).toHaveBeenCalledWith(
      't-1', 'acc-1', 2, expect.objectContaining({ isStarred: true }), expect.any(String),
    ))

    mocks.tagUpdateDefinition.mockRejectedValueOnce(new ApiError(409, 'conflict'))
    fireEvent.click(screen.getByRole('switch', { name: '友だち一覧に出す' }))
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(document.body.textContent).toContain('先に保存しました'))
  })
})
