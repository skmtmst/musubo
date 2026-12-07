// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { describeTagDiff } from '@/v8/tag-edit/conflict-diff'

const mocks = vi.hoisted(() => ({
  narrow: false,
  role: 'owner' as 'owner' | 'viewer',
  tagId: 'tag-1',
  tagsList: vi.fn(),
  tagGroupsList: vi.fn(),
  listStats: vi.fn(),
  tagDetail: vi.fn(),
  tagDependencies: vi.fn(),
  tagUpdate: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => new URLSearchParams(`id=${mocks.tagId}`),
  usePathname: () => '/tags',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => mocks.narrow }))
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, loading: false }
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccount,
}))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => verifiedStaffRole(mocks.role),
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
        definition: mocks.tagDetail,
        dependencies: mocks.tagDependencies,
        updateDefinition: mocks.tagUpdate,
        retroactivePreview: vi.fn(async () => ({ success: true, data: { eligible: 0, alreadyGranted: 0, total: 0 } })),
      },
      tagGroups: { ...actual.api.tagGroups, list: mocks.tagGroupsList },
      listStats: { ...actual.api.listStats, get: mocks.listStats },
      featureSettings: {
        ...actual.api.featureSettings,
        visibility: vi.fn(async () => ({ success: true as const, data: { features: { friend_fields: true, support_marks: true, saved_searches: true } } })),
      },
    },
  }
})

import { flushListUrlState } from '@/components/shared/list-url-state'
import TagsList from '@/v8/tags/list'
import TagEditV8 from '@/v8/tag-edit/edit'
import { ApiError } from '@/lib/api'

const SAMPLE_TAG = {
  id: 'tag-1', name: 'VIP会員', color: '#087a3e', groupId: null, friendCount: 3,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
  lineAccountId: 'acc-1', status: 'active', cleanupReasons: [], version: 2,
}

beforeEach(() => {
  window.history.replaceState(null, '', '/tags')
  flushListUrlState()
  mocks.narrow = false
  mocks.role = 'owner'
  mocks.tagId = 'tag-1'
  mocks.tagsList.mockResolvedValue({ success: true, data: [SAMPLE_TAG] })
  mocks.tagGroupsList.mockResolvedValue({ success: true, data: [] })
  mocks.listStats.mockResolvedValue({ success: false, error: 'none' })
  mocks.tagDetail.mockResolvedValue({ success: true, data: { tag: SAMPLE_TAG, definition: null } })
  mocks.tagDependencies.mockResolvedValue({ success: true, data: { broadcasts: [], scenarios: [], autoReplies: [], forms: [], savedSearches: [], richMenus: [], automations: [] } })
  mocks.tagUpdate.mockReset()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('タグ画面の板IDと状態描画', () => {
  it('一覧は広幅でI1E7Bt、狭幅でaPeD8、空・失敗状態でU0aKDを描画する', async () => {
    const wide = render(React.createElement(TagsList))
    expect(await screen.findByText('VIP会員')).toBeTruthy()
    expect(wide.container.querySelector('[data-design-node="I1E7Bt"]')).not.toBeNull()
    cleanup()

    mocks.narrow = true
    const narrow = render(React.createElement(TagsList))
    expect(await screen.findByText('VIP会員')).toBeTruthy()
    expect(narrow.container.querySelector('[data-design-node="aPeD8"]')).not.toBeNull()
    cleanup()

    mocks.narrow = false
    mocks.tagsList.mockResolvedValueOnce({ success: true, data: [] })
    const empty = render(React.createElement(TagsList))
    await waitFor(() => expect(empty.container.querySelector('[data-design-node="U0aKD"]')).not.toBeNull())
  })

  it('タグ編集は閲覧のみでfkGURと帯を出し、409競合でxn95qの競合帯と差分比較を備える', async () => {
    expect(describeTagDiff(
      { name: '旧名', linked: false, actions: [] } as never,
      { tag: { name: '新名', groupId: null, isStarred: false }, automation: { actions: [] } } as never,
    )).toEqual([expect.stringContaining('タグ名が違います')])
    mocks.role = 'viewer'
    const ro = render(React.createElement(TagEditV8))
    expect(await screen.findByText(/閲覧のみで見ています/)).toBeTruthy()
    expect(ro.container.querySelector('[data-design-node="fkGUR"]')).not.toBeNull()
    cleanup()

    mocks.role = 'owner'
    mocks.tagUpdate.mockRejectedValueOnce(new ApiError(409, 'conflict'))
    const conflict = render(React.createElement(TagEditV8))
    const input = await screen.findByDisplayValue('VIP会員')
    fireEvent.change(input, { target: { value: 'VIP会員改' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    await waitFor(() => expect(conflict.container.querySelector('[data-design-node="xn95q"]')).not.toBeNull())
  })
})
