// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FriendListRow from './friend-list-row'
import FriendListTable from './friend-list-table'
import type { FriendListItem } from '@/lib/api'

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => stableRouter }))
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const FRIEND: FriendListItem = {
  id: 'f-1',
  lineUserId: 'U001',
  displayName: '山田太郎',
  pictureUrl: null,
  statusMessage: null,
  isBlocked: false,
  chatStatus: 'unread',
  assigneeStaffId: null,
  assigneeName: null,
  supportMark: null,
  activeScenarios: [],
  tags: [],
  metadata: {},
  latestIncomingMessage: {
    id: 'm-1',
    messageType: 'sticker',
    content: null,
    createdAt: '2026-10-15T01:30:00Z',
  },
  latestOutgoingAt: null,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-15T01:30:00Z',
} as unknown as FriendListItem

describe('友だち一覧の表示契約', () => {
  it('日時はスラッシュ区切りで表示し、内部メッセージ種別stickerを「スタンプ」で表示する', () => {
    render(React.createElement(FriendListRow, {
      friend: FRIEND,
      visibleColumns: new Set(['support', 'scenario', 'latest', 'tags', 'source', 'last']),
    }))
    expect(document.body.textContent).toContain('スタンプ')
    expect(document.body.textContent).not.toContain('[sticker]')
    expect(document.body.textContent).toMatch(/2026\/10\/15/)
  })

  it('表示件数メニューに共通PageSizeSelectを備える', () => {
    render(React.createElement(FriendListTable, {
      friends: [FRIEND],
      total: 1,
      page: 1,
      pageCount: 1,
      pageSize: 20,
      pageSizeOptions: [20, 50, 100],
      onPageChange: vi.fn(),
      onPageSizeChange: vi.fn(),
    }))
    expect(screen.getByRole('button', { name: '表示件数' })).toBeTruthy()
    expect(screen.getAllByText('山田太郎').length).toBeGreaterThan(0)
  })
})
