// @vitest-environment happy-dom
import React from 'react'
import { join, resolve } from 'node:path'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describeSavedCondition } from '@/components/friends/saved-search-utils'
import { AttributeKindGuide } from '@/components/friend-fields/attribute-kind-guide'

const mocks = vi.hoisted(() => ({
  params: new URLSearchParams('id=s-1'),
  savedDetail: vi.fn(),
  savedPreview: vi.fn(),
  tagsList: vi.fn(),
  tagGroupsList: vi.fn(),
  listStats: vi.fn(),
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
      savedSearches: { ...actual.api.savedSearches, detail: mocks.savedDetail, preview: mocks.savedPreview, list: vi.fn(async () => ({ success: true, summary: { total: 1 }, items: [{ id: 's-1', name: '見込み客' }] })) },
      operators: { ...actual.api.operators, list: vi.fn(async () => ({ success: true, data: [] })) },
      tags: { ...actual.api.tags, list: mocks.tagsList },
      tagGroups: { ...actual.api.tagGroups, list: mocks.tagGroupsList },
      listStats: { ...actual.api.listStats, get: mocks.listStats },
      friendFields: { ...actual.api.friendFields, list: vi.fn(async () => ({ success: true, data: [] })) },
      supportMarks: { ...actual.api.supportMarks, list: vi.fn(async () => ({ success: true, data: [] })) },
      scenarios: { ...actual.api.scenarios, list: vi.fn(async () => ({ success: true, data: [] })) },
      forms: { ...actual.api.forms, list: vi.fn(async () => ({ success: true, data: [] })) },
      staff: { ...actual.api.staff, list: vi.fn(async () => ({ success: true, data: [] })) },
      events: { ...actual.api.events, list: vi.fn(async () => ({ success: true, data: [] })) },
      reminders: { ...actual.api.reminders, list: vi.fn(async () => ({ success: true, data: [] })) },
      featureSettings: { ...actual.api.featureSettings, visibility: vi.fn(async () => ({ success: true as const, data: { features: {} } })) },
    },
  }
})

import TagsTab from '@/v8/tags/tags-tab'
import SavedSearchEditPage from './searches/edit/page'

const root = resolve(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

beforeEach(() => {
  mocks.params = new URLSearchParams('id=s-1')
  mocks.tagsList.mockResolvedValue({
    success: true,
    data: [{
      id: 't-dup', name: '重複タグ', color: '#087a3e', groupId: null, friendCount: 2,
      createdAt: '2026-01-01T00:00:00Z', lineAccountId: 'acc-1', status: 'active',
      cleanupReasons: ['duplicate_name'],
    }],
  })
  mocks.tagGroupsList.mockResolvedValue({ success: true, data: [] })
  mocks.listStats.mockResolvedValue({ success: false, error: 'none' })
  mocks.savedDetail.mockResolvedValue({
    success: true,
    data: {
      id: 's-1', name: '見込み客', description: '', isShared: true,
      conditions: {
        all: [{ kind: 'name', op: 'contains', value: '田中' }],
        any: [],
        list: { columns: ['名前', 'タグ', '担当'], sort: 'recent', limit: 20 },
      },
      matchCount: 14,
      match: { count: 14, calculatedAt: '2026-10-01T03:00:00Z', byChannel: { line: 14, mail: 0 }, error: null },
      revision: 1, updatedAt: '2026-10-01T00:00:00Z',
    },
  })
  mocks.savedPreview.mockResolvedValue({
    success: true,
    data: { count: 14, calculatedAt: '2026-10-01T03:00:00Z' },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('タグの分類説明・重複候補・変更前後条件の振る舞い', () => {
  it('分類案内は情報欄の作成先を持ち、一覧は重複名の整理候補を行に表示する', async () => {
    const { container } = render(React.createElement(AttributeKindGuide, { current: 'mark' }))
    expect(container.querySelector('a[href="/tags/fields/new"]')).not.toBeNull()
    cleanup()

    render(React.createElement(TagsTab, { onCountChange: () => {}, onHeadingAction: () => {} } as never))
    expect(await screen.findByText('重複タグ')).toBeTruthy()
    expect(document.body.textContent).toContain('名前が重なっている')
  })

  it('保存した検索の編集は計算時点と変更前後の条件差を表示する', async () => {
    render(React.createElement(SavedSearchEditPage))
    expect(await screen.findByDisplayValue('見込み客')).toBeTruthy()
    expect(await screen.findByText(/に数えた数/)).toBeTruthy()
    const valInput = screen.getByDisplayValue('田中')
    fireEvent.change(valInput, { target: { value: '鈴木' } })
    expect(await screen.findByText(/変えたあとの条件はまだ数えていません/)).toBeTruthy()
    expect(document.body.textContent).toContain('変える前：')
    expect(document.body.textContent).toContain('変えたあと：')
  })

  it('条件の言語化は編集画面が作れる演算子をすべて正しく説明する', () => {
    expect(describeSavedCondition({ kind: 'field', key: 'age', op: 'gte', value: '20' }, [], { fields: { age: '年齢' } }))
      .toBe('年齢 が次以上「20」')
    expect(describeSavedCondition({ kind: 'field', key: 'age', op: 'lt', value: '65' }, [], { fields: { age: '年齢' } }))
      .toBe('年齢 がより小さい「65」')
    expect(describeSavedCondition({ kind: 'field', key: 'pet', op: 'contains', value: '犬' }, [], { fields: { pet: 'ペット' } }))
      .toBe('ペット が次を含む「犬」')
    expect(describeSavedCondition({ kind: 'field', key: 'pet', op: 'exists' }, [], { fields: { pet: 'ペット' } }))
      .toBe('ペット が登録あり')
    expect(describeSavedCondition({ kind: 'field', key: 'pet', op: 'not_exists' }, [], { fields: { pet: 'ペット' } }))
      .toBe('ペット が未登録')
    expect(describeSavedCondition({ kind: 'tag', op: 'not_has', value: 't1' }))
      .toBe('タグ を含まない「選択済みのタグ」')
    expect(describeSavedCondition({ kind: 'tag', op: 'has', value: 't1' }))
      .toBe('タグ を含む「選択済みのタグ」')
    expect(describeSavedCondition({ kind: 'field', key: 'f', op: 'not_equals', value: 'x' }))
      .toBe('選択済みの友だち情報 が次と異なる「x」')
    expect(describeSavedCondition({ kind: 'name', op: 'eq', value: '田中' })).toBe('名前が「田中」')
    expect(describeSavedCondition({ kind: 'status_message', op: 'contains', value: '連絡' }))
      .toBe('ステータスメッセージに「連絡」を含む')
    expect(describeSavedCondition({ kind: 'event_booking', op: 'not_exists' })).toBe('イベント予約がない')
    expect(describeSavedCondition({ kind: 'memo', op: 'not_exists' })).toBe('メモがない')
    expect(describeSavedCondition({ kind: 'memo', op: 'eq', value: '要対応' })).toBe('メモが「要対応」')
    expect(describeSavedCondition({ kind: 'assignee', op: 'ne', value: 's1' }))
      .toBe('担当者が「選択済みの担当者」以外')
  })

  it('新しいタイトルバーや準備中表記を増やさない', () => {
    expect(read('components/friend-fields/attribute-kind-guide.tsx')).not.toContain('PageHeader')
    for (const file of [
      'components/friend-fields/tag-editor-v4.tsx',
      'app/tags/fields/new/page.tsx',
      'app/tags/fields/edit/page.tsx',
      'v8/tags/mark-editor.tsx',
      'app/tags/searches/edit/page.tsx',
      'components/friend-fields/attribute-kind-guide.tsx',
      'components/friend-fields/tags-page-v4.tsx',
    ]) {
      expect(read(file), `${file} に禁止語`).not.toContain('準備中')
    }
  })
})
