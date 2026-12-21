// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const crumbsSpy = vi.hoisted(() => ({
  usePageCrumbs: vi.fn(),
  searchGet: vi.fn(),
  searchList: vi.fn(),
  searchPreview: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('id=sv-1'),
  usePathname: () => '/tags/searches/edit',
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: vi.fn(),
  usePageCrumbs: crumbsSpy.usePageCrumbs,
  usePageFullWidth: vi.fn(),
  usePageSettingsNavInline: vi.fn(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '店舗A' }, loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  const empty = async () => ({ success: true, data: [] })
  return {
    ...actual,
    api: {
      ...actual.api,
      savedSearches: {
        ...actual.api.savedSearches,
        detail: crumbsSpy.searchGet,
        list: crumbsSpy.searchList,
        preview: crumbsSpy.searchPreview,
      },
      tags: { ...actual.api.tags, list: empty },
      friendFields: { ...actual.api.friendFields, list: empty },
      supportMarks: { ...actual.api.supportMarks, list: empty },
      scenarios: { ...actual.api.scenarios, list: empty },
      forms: { ...actual.api.forms, list: empty },
      operators: { ...actual.api.operators, list: empty },
    },
  }
})

import Breadcrumb from './breadcrumb'
import styles from './breadcrumb.module.css'
import FieldEditor from '@/v8/tags/field-editor'
import SearchEditV8 from '@/v8/tag-edit/search-edit'

beforeEach(() => {
  crumbsSpy.usePageCrumbs.mockReset()
  crumbsSpy.searchGet.mockReset().mockResolvedValue({
    success: true,
    data: {
      id: 'sv-1',
      name: '常連の検索',
      isShared: true,
      conditions: { all: [{ kind: 'name', op: 'contains', value: '山田' }], any: [] },
      usage: { broadcasts: 0, scenarios: 0, autoReplies: 0, reminders: 0 },
      revision: 1,
      updatedAt: '2026-10-01T00:00:00.000Z',
    },
  })
  crumbsSpy.searchList.mockReset().mockResolvedValue({ success: true, items: [], summary: { total: 1 } })
  crumbsSpy.searchPreview.mockReset().mockResolvedValue({ success: true, data: { matched: 3, sample: [] } })
})

afterEach(cleanup)

describe('パンくずの表示と戻り先', () => {
  it('現在地は省略表示クラスと全文titleを持ち、親階層はリンクとして描く', () => {
    render(
      React.createElement(Breadcrumb, {
        items: [{ label: 'タグ', href: '/tags' }, { label: 'とても長い項目名でも崩れない' }],
      }),
    )
    const parentLink = screen.getByRole('link', { name: 'タグ' })
    expect(parentLink.getAttribute('href')).toBe('/tags')
    expect(parentLink.className).toContain(styles.link)

    const current = screen.getByText('とても長い項目名でも崩れない')
    expect(current.getAttribute('aria-current')).toBe('page')
    expect(current.getAttribute('title')).toBe('とても長い項目名でも崩れない')
    expect(current.className).toContain(styles.current)
  })

  it('情報欄編集は店舗と統括でそれぞれのパンくず戻り先を渡す', () => {
    const baseProps = {
      mode: 'create' as const,
      folders: [],
      foldersState: 'ready' as const,
      siblings: [],
      siblingsReady: true,
      saving: false,
      backHref: '/tags?tab=fields',
      onCancel: vi.fn(),
      onSubmit: vi.fn(),
    }

    render(React.createElement(FieldEditor, baseProps))
    expect(crumbsSpy.usePageCrumbs).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ href: '/tags?tab=fields' })]),
    )
    cleanup()
    crumbsSpy.usePageCrumbs.mockClear()

    render(
      React.createElement(FieldEditor, {
        ...baseProps,
        host: { title: '統括の項目を作る', footer: () => null },
      }),
    )
    expect(crumbsSpy.usePageCrumbs).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ href: '/hq/friend-attributes?tab=fields' })]),
    )
  })

  it('保存した検索の編集は一覧タブへのパンくずとキャンセル戻り先を持つ', async () => {
    render(React.createElement(SearchEditV8))
    await waitFor(() => {
      expect(crumbsSpy.usePageCrumbs).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ label: '保存した検索', href: '/tags?tab=searches' })]),
      )
    })
    const cancelLink = await screen.findByRole('link', { name: 'キャンセル' })
    expect(cancelLink.getAttribute('href')).toBe('/tags?tab=searches')
  })
})
