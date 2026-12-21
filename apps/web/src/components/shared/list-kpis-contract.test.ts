// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const mocks = vi.hoisted(() => ({
  tagsList: vi.fn(),
  tagGroupsList: vi.fn(),
  listStatsGet: vi.fn(),
  scenariosList: vi.fn(),
  foldersList: vi.fn(),
  fetchApi: vi.fn(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableParams = new URLSearchParams()
const stableRole = verifiedStaffRole('owner')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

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
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  canManageRole: () => true,
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    fetchApi: mocks.fetchApi,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: mocks.tagsList },
      tagGroups: { ...actual.api.tagGroups, list: mocks.tagGroupsList },
      listStats: { ...actual.api.listStats, get: mocks.listStatsGet },
      scenarios: { ...actual.api.scenarios, list: mocks.scenariosList },
      folders: { ...actual.api.folders, list: mocks.foldersList },
    },
  }
})

import TagsTab from '@/v8/tags/tags-tab'
import ScenariosListV8 from '@/v8/scenarios/list'
import RemindersListV8 from '@/v8/reminders/list'

beforeEach(() => {
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
  mocks.tagGroupsList.mockResolvedValue({ success: true, data: [] })
  mocks.listStatsGet.mockRejectedValue(new Error('network'))
  mocks.scenariosList.mockResolvedValue({ success: true, data: [], pagination: { total: 0, limit: 20, offset: 0 } })
  mocks.foldersList.mockResolvedValue({ success: true, data: [] })
  mocks.fetchApi.mockImplementation(async (path: string) => ({ success: true, data: path.startsWith('/api/reminders?') ? { items: [], total: 0, page: 1, limit: 20 } : [] }))
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('一覧KPIの見出しと取得失敗時の欠け表示契約', () => {
  it('V8タグ一覧は4つの指標の見出しをKPI帯へ描画する', async () => {
    const { container } = render(React.createElement(TagsTab, { accountId: 'acc-1', canEdit: true } as never))
    await waitFor(() => expect(container.querySelector('[data-kpi-strip]')).not.toBeNull())
    for (const title of ['未使用', '付けている友だち', '今月付けた回数', '整理の候補']) {
      expect(container.textContent).toContain(title)
    }
  })

  it('V8のリマインダ・シナリオは統計取得失敗時に0で代用せず「—」で描画する', async () => {
    const scenarioView = render(React.createElement(ScenariosListV8))
    await waitFor(() => expect(scenarioView.container.querySelector('[data-kpi-strip]')?.textContent).toContain('—'))
    cleanup()

    const reminderView = render(React.createElement(RemindersListV8))
    await waitFor(() => expect(reminderView.container.querySelector('[data-kpi-strip]')?.textContent).toContain('—'))
  })
})
