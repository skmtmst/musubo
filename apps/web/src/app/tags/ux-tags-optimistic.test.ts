// @vitest-environment happy-dom
import React from 'react'
import { join } from 'node:path'
import { readUiSource as readFileSync } from '../../../scripts/test-ui-source.mjs'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  marksList: vi.fn(),
  searchesList: vi.fn(),
  fieldsList: vi.fn(),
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
vi.mock('@/components/shared/toast', () => ({ notifyToast: mocks.toast }))
const stableAccount = { selectedAccountId: 'acc-1', loading: false }
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccount,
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
      supportMarks: { ...actual.api.supportMarks, list: mocks.marksList },
      savedSearches: { ...actual.api.savedSearches, list: mocks.searchesList },
      friendFields: { ...actual.api.friendFields, list: mocks.fieldsList },
    },
  }
})

import MarksTab from '@/v8/tags/marks-tab'
import SearchesTab from '@/v8/tags/searches-tab'
import FieldsTab from '@/v8/tags/fields-tab'

const TAB_SRC = readFileSync(join(__dirname, '../../v8/tags/tags-tab.tsx'), 'utf8')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  mocks.marksList.mockImplementation(() => new Promise(() => {}))
  mocks.searchesList.mockImplementation(() => new Promise(() => {}))
  mocks.fieldsList.mockImplementation(() => new Promise(() => {}))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('タグ・属性一覧の共通骨組みと星機能非設置', () => {
  it('タグ一覧に星（重要）の切り替えを置かない', () => {
    expect(TAB_SRC).not.toContain('isStarred: next } : item')
    expect(TAB_SRC).not.toContain('★のみ表示')
  })

  it('対応マーク・保存した検索・友だち情報欄の読み込み待ちはaria-busyの骨組みを描画する', () => {
    for (const Comp of [MarksTab, SearchesTab, FieldsTab]) {
      const { container } = render(React.createElement(Comp as React.ComponentType<Record<string, unknown>>, {
        accountId: 'acc-1',
        canEdit: true,
      }))
      act(() => {
        vi.advanceTimersByTime(500)
      })
      expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
      cleanup()
    }
  })
})
