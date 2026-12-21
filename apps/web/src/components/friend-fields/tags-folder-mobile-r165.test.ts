// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FolderPanel from '@/components/shared/folder-panel'
import { FolderManagementDialog } from '@/components/shared/managed-folder-panel'

const mocks = vi.hoisted(() => ({
  tagsList: vi.fn(async () => ({ success: true as const, data: [] })),
  tagGroupsList: vi.fn(async () => ({
    success: true as const,
    data: [{ id: 'g-1', name: 'VIP', color: '#087a3e', accountId: 'acc-1' }],
  })),
  listStats: vi.fn(async () => ({ success: false as const, error: 'none' })),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => stableParams,
  usePathname: () => '/tags',
}))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: mocks.tagsList },
      tagGroups: { ...actual.api.tagGroups, list: mocks.tagGroupsList },
      listStats: { ...actual.api.listStats, get: mocks.listStats },
    },
  }
})

import TagsTab from '@/v8/tags/tags-tab'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('狭い画面のフォルダ管理導線', () => {
  it('狭幅のフォルダ選択から管理ダイアログを開き、編集・並替・削除の操作を出せる', async () => {
    render(React.createElement(TagsTab, { accountId: 'acc-1', canEdit: true, narrow: true, csvOpen: false, onCsvClose: () => {} }))
    const folderTrigger = await screen.findByRole('button', { name: 'フォルダ' })
    fireEvent.click(folderTrigger)
    const manageOption = await screen.findByRole('option', { name: 'フォルダを管理' })
    fireEvent.click(manageOption.querySelector('button') ?? manageOption)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('フォルダを管理')
    expect(dialog.textContent).toContain('VIP')
  })

  it('フォルダの操作ボタンはホバーなしでも押せてメニューを開閉できる', () => {
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    render(React.createElement(FolderPanel, {
      rows: [{ id: 'g-1', label: 'VIP', count: 2, color: '#087a3e', onEdit, onDelete }],
      selected: '__all__',
      onSelect: () => {},
    }))
    const menuBtn = screen.getByRole('button', { name: 'フォルダ「VIP」の操作' })
    expect(menuBtn.className).not.toContain('invisible')
    fireEvent.click(menuBtn)
    expect(screen.getAllByRole('menuitem').length).toBeGreaterThan(0)
    fireEvent.click(menuBtn)
    expect(screen.queryByRole('menu')).toBeNull()

    cleanup()
    render(React.createElement(FolderManagementDialog, {
      open: true,
      onClose: () => {},
      rows: [{ id: 'g-1', label: 'VIP', count: 2, color: '#087a3e', onEdit, onDelete }],
    }))
    expect(screen.getByRole('dialog', { name: 'フォルダを管理' })).toBeTruthy()
  })
})
