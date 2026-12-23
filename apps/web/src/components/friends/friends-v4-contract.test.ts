// @vitest-environment happy-dom
import React from 'react'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FRIENDS_TABS } from '@/v8/friends/shared/nav'
import { paginationItems } from '@/components/shared/pagination'
import { PAGE_SIZES } from '@/components/shared/page-size-select'
import NoticeDialog from './notice-dialog'
import SavedSearchDialog from './saved-search-dialog'
import AdvancedSearchDialog from './advanced-search-dialog'

const mocks = vi.hoisted(() => ({
  friendsList: vi.fn(),
  tagsList: vi.fn(),
  savedViewsList: vi.fn(),
  staffList: vi.fn(),
  scenariosList: vi.fn(),
  marksList: vi.fn(),
  fieldsList: vi.fn(),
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
  usePathname: () => '/friends',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => 'owner',
  canManageRole: () => true,
}))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready' as const, features: {}, enabled: () => true }),
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      friends: { ...actual.api.friends, list: mocks.friendsList },
      tags: { ...actual.api.tags, list: mocks.tagsList },
      friendSavedViews: { ...actual.api.friendSavedViews, list: mocks.savedViewsList },
      staff: { ...actual.api.staff, list: mocks.staffList },
      scenarios: { ...actual.api.scenarios, list: mocks.scenariosList },
      supportMarks: { ...actual.api.supportMarks, list: mocks.marksList },
      friendFields: { ...actual.api.friendFields, list: mocks.fieldsList },
      segments: { ...actual.api.segments, count: vi.fn(async () => ({ success: true, data: { count: 3 } })) },
    },
  }
})

import FriendsPage from '@/app/friends/page'

const PAGE_SRC = readFileSync(join(__dirname, '..', '..', 'app', 'friends', 'page.tsx'), 'utf8')
const DETAIL_SRC = readFileSync(join(__dirname, '..', '..', 'app', 'friends', 'detail', 'page.tsx'), 'utf8')
const API_SRC = readFileSync(join(__dirname, '..', '..', 'lib', 'api.ts'), 'utf8')

beforeEach(() => {
  mocks.friendsList.mockResolvedValue({
    success: true,
    data: {
      total: 1,
      items: [{
        id: 'f-1', lineUserId: 'U1', displayName: '山田太郎', pictureUrl: null, statusMessage: null,
        isBlocked: false, chatStatus: 'unread', assigneeStaffId: null, assigneeName: null,
        supportMark: null, activeScenarios: [], tags: [], metadata: {},
        latestIncomingMessage: null, latestOutgoingAt: null,
        createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
      }],
    },
  })
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
  mocks.savedViewsList.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
  mocks.staffList.mockResolvedValue({ success: true, data: [] })
  mocks.scenariosList.mockResolvedValue({ success: true, data: [] })
  mocks.marksList.mockResolvedValue({ success: true, data: [] })
  mocks.fieldsList.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('友だち一覧V8の実描画・タブ・ページング・ダイアログ契約', () => {
  it('主タブの正本・標準件数・省略ページングが定義どおりに動く', () => {
    expect(FRIENDS_TABS.some((t) => t.key === 'duplicates' && t.label === '重複検出')).toBe(true)
    expect(FRIENDS_TABS.some((t) => t.key === 'uid-migration' && t.label === 'UID移行' && t.href === '/friends/migrations?tab=uid')).toBe(true)
    expect(PAGE_SIZES.length).toBeGreaterThanOrEqual(3)
    expect(paginationItems(5, 10)).toEqual([1, 'ellipsis', 5, 'ellipsis', 10])
  })

  it('友だち一覧画面はx6QsVz・検索欄・詳細条件・CSV書き出し・絞り込みチップを描画する', async () => {
    const { container } = render(React.createElement(FriendsPage))
    expect(await screen.findByPlaceholderText('名前・LINE名・タグ・メモで探す')).toBeTruthy()
    expect(container.querySelector('[data-design-node="x6QsVz"]')).not.toBeNull()
    expect(document.body.textContent).toContain('CSVで書き出す')
    expect(document.body.textContent).toContain('重複検出')
    expect(document.body.textContent).toContain('UID移行')
    expect(document.body.textContent).toContain('タグ：すべて')

    expect(PAGE_SRC).not.toContain("import Header from '@/components/layout/header'")
    expect(PAGE_SRC).not.toContain('<Header')
    expect(PAGE_SRC).not.toContain('<MergedTabs')
    expect(PAGE_SRC).not.toContain('友だち管理のマニュアルは準備中です')
    expect(PAGE_SRC).not.toContain('window.alert')
    expect(PAGE_SRC).not.toContain('window.confirm')
    expect(DETAIL_SRC).not.toContain('すべて確認済みにする')
    expect(API_SRC).not.toContain('JSON.stringify({ metadata })')
  })

  it('通知・保存検索・詳細検索の独自ダイアログはアクセシブルなdialogロールで描画される', async () => {
    render(React.createElement(NoticeDialog, {
      notice: { title: 'お知らせ', body: '確認メッセージ' },
      onClose: vi.fn(),
    } as never))
    const notice = screen.getByRole('dialog')
    expect(notice.getAttribute('aria-modal')).toBe('true')
    cleanup()

    render(React.createElement(SavedSearchDialog, {
      open: true,
      accountId: 'acc-1',
      onClose: vi.fn(),
      onSelect: vi.fn(),
    } as never))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    cleanup()

    render(React.createElement(AdvancedSearchDialog, {
      open: true,
      accountId: 'acc-1',
      initialCondition: null,
      tags: [],
      fields: [],
      fieldNames: [],
      marks: [],
      scenarios: [],
      staff: [],
      forms: [],
      events: [],
      reminders: [],
      onClose: vi.fn(),
      onApply: vi.fn(),
      onSave: vi.fn(),
    } as never))
    expect(document.body.textContent).toContain('この条件で表示')
    expect(document.body.textContent).toContain('現在の条件に一致')
  })
})
