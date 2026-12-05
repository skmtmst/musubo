// @vitest-environment happy-dom
import React from 'react'
import { join } from 'node:path'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DefaultValueInput from '@/components/friend-fields/default-value-input'
import { isSavedSearchOpAllowed, isSavedSearchValueOptionalOp } from '@line-crm/shared'

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams('id=s-1'),
  savedDetail: vi.fn(),
  savedPreview: vi.fn(),
  savedUpdate: vi.fn(),
  tagsList: vi.fn(),
  tagGroupsList: vi.fn(),
  tagArchive: vi.fn(),
  listStats: vi.fn(),
  friendFieldsList: vi.fn(),
  supportMarksList: vi.fn(),
  scenariosList: vi.fn(),
  formsList: vi.fn(),
  staffList: vi.fn(),
  eventsList: vi.fn(),
  remindersList: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => mocks.params,
  usePathname: () => '/tags/searches/edit',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
const stableAccount = { selectedAccountId: 'acc-1', loading: false }
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccount,
}))
vi.mock('@/lib/use-feature-visibility', () => ({
  useFeatureVisibility: () => ({ status: 'ready', enabled: () => true }),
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
    api: {
      ...actual.api,
      savedSearches: { ...actual.api.savedSearches, detail: mocks.savedDetail, preview: mocks.savedPreview, update: mocks.savedUpdate, list: vi.fn(async () => ({ success: true, summary: { total: 1 }, items: [{ id: 's-1', name: '検索A' }] })) },
      operators: { ...actual.api.operators, list: vi.fn(async () => ({ success: true, data: [] })) },
      tags: { ...actual.api.tags, list: mocks.tagsList, archive: mocks.tagArchive },
      tagGroups: { ...actual.api.tagGroups, list: mocks.tagGroupsList },
      listStats: { ...actual.api.listStats, get: mocks.listStats },
      friendFields: { ...actual.api.friendFields, list: mocks.friendFieldsList },
      supportMarks: { ...actual.api.supportMarks, list: mocks.supportMarksList },
      scenarios: { ...actual.api.scenarios, list: mocks.scenariosList },
      forms: { ...actual.api.forms, list: mocks.formsList },
      staff: { ...actual.api.staff, list: mocks.staffList },
      events: { ...actual.api.events, list: mocks.eventsList },
      reminders: { ...actual.api.reminders, list: mocks.remindersList },
      featureSettings: { ...actual.api.featureSettings, visibility: vi.fn(async () => ({ success: true as const, data: { features: {} } })) },
    },
  }
})

import SavedSearchEditPage from './searches/edit/page'
import TagsTab from '@/v8/tags/tags-tab'

const FIELD_EDIT_SRC = readFileSync(join(__dirname, 'fields/edit/page.tsx'), 'utf8')
const SEARCH_EDIT_SRC = readFileSync(join(__dirname, 'searches/edit/page.tsx'), 'utf8')
const TAGS_SRC = readFileSync(join(__dirname, '../../v8/tags/tags-tab.tsx'), 'utf8')

beforeEach(() => {
  mocks.params = new URLSearchParams('id=s-1')
  mocks.tagsList.mockResolvedValue({
    success: true,
    data: [
      { id: 't-active', name: '稼働タグ', color: '#087a3e', groupId: null, friendCount: 1, createdAt: '2026-01-01T00:00:00Z', lineAccountId: 'acc-1', status: 'active', cleanupReasons: [] },
      { id: 't-arch', name: '保管済みタグ', color: '#64748b', groupId: null, friendCount: 0, createdAt: '2026-01-01T00:00:00Z', lineAccountId: 'acc-1', status: 'archived', cleanupReasons: [] },
    ],
  })
  mocks.tagGroupsList.mockResolvedValue({ success: true, data: [] })
  mocks.listStats.mockResolvedValue({ success: false, error: 'none' })
  mocks.friendFieldsList.mockResolvedValue({ success: true, data: [] })
  mocks.supportMarksList.mockResolvedValue({ success: true, data: [] })
  mocks.scenariosList.mockResolvedValue({ success: true, data: [] })
  mocks.formsList.mockResolvedValue({ success: true, data: [] })
  mocks.staffList.mockResolvedValue({ success: true, data: [] })
  mocks.eventsList.mockResolvedValue({ success: true, data: [] })
  mocks.remindersList.mockResolvedValue({ success: true, data: [] })
  mocks.savedDetail.mockResolvedValue({
    success: true,
    data: {
      id: 's-1', name: '検索A', description: '', isShared: true,
      conditions: {
        all: [{ kind: 'created_at', op: 'between', value: { from: '2026-10-20', to: '2026-10-01' } }],
        any: [],
        list: { columns: ['名前', 'タグ', '担当'], sort: 'recent', limit: 20 },
      },
      matchCount: 10,
      match: { count: 10, calculatedAt: '2026-10-01T03:00:00Z', byChannel: { line: 10, mail: 0 }, error: null },
      revision: 1, updatedAt: '2026-10-01T00:00:00Z',
    },
  })
  mocks.savedPreview.mockResolvedValue({ success: true, data: { count: 10, calculatedAt: '2026-10-01T00:00:00Z' } })
  mocks.savedUpdate.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('属性既定値・保存検索・タグ保管の安全契約', () => {
  it('複数行テキストの既定値入力はtextareaを描画し、禁止パターンを残さない', () => {
    expect(FIELD_EDIT_SRC).not.toContain("defaultValue !== (field.defaultValue ?? '')")
    expect(SEARCH_EDIT_SRC).not.toContain('未接続の条件を削除してください')
    expect(SEARCH_EDIT_SRC).not.toContain('UNSUPPORTED_KINDS')
    expect(SEARCH_EDIT_SRC).not.toContain('最終接触が新しい順')
    expect(SEARCH_EDIT_SRC).not.toContain('最終接触が古い順')
    expect(TAGS_SRC).not.toContain('このタグを削除する')

    const { container } = render(React.createElement(DefaultValueInput, {
      mode: 'longtext',
      value: '複数行の既定値',
      onChange: () => {},
    } as never))
    expect(container.querySelector('textarea')).not.toBeNull()
  })

  it('保存した検索の編集は逆転期間を警告して保存を止め、並び順は友だち追加順と表示する', async () => {
    expect(isSavedSearchOpAllowed('field', 'exists')).toBe(true)
    expect(isSavedSearchValueOptionalOp('exists')).toBe(true)

    render(React.createElement(SavedSearchEditPage))
    const nameInput = await screen.findByDisplayValue('検索A')
    expect(document.body.textContent).toContain('開始日が終了日より後になっています。入れ替えてください。')
    expect(document.body.textContent).toContain('友だち追加の新しい順')
    fireEvent.change(nameInput, { target: { value: '検索A改' } })
    fireEvent.click(screen.getByRole('button', { name: '保存する' }))
    expect(await screen.findByText(/期間の開始日が終了日より後になっています/)).toBeTruthy()
    expect(mocks.savedUpdate).not.toHaveBeenCalled()
  })

  it('タグ一覧は稼働タグの確認窓で保管と表示する', async () => {
    render(React.createElement(TagsTab, { accountId: 'acc-1', canEdit: true, narrow: false, csvOpen: false, onCsvClose: () => {} }))
    expect(await screen.findByText('稼働タグ')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'タグ「稼働タグ」の操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '保管する' }))
    expect(await screen.findByText(/を保管しますか？/)).toBeTruthy()
  })
})
