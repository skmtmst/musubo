// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DelayedSkeleton } from './skeleton'

const mocks = vi.hoisted(() => ({
  role: null as null | 'owner' | 'viewer',
  canEdit: false,
  friendAddList: vi.fn(),
  friendAddFolders: vi.fn(),
  webinarsList: vi.fn(),
  webinarOverview: vi.fn(),
  webinarFolders: vi.fn(),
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
  usePathname: () => '/friend-add',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => mocks.role,
  canManageRole: () => mocks.canEdit,
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => mocks.canEdit }))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    webinarApi: {
      ...actual.webinarApi,
      list: mocks.webinarsList,
      overview: mocks.webinarOverview,
      folders: { ...actual.webinarApi.folders, list: mocks.webinarFolders },
    },
    api: {
      ...actual.api,
      friendAddRules: {
        ...actual.api.friendAddRules,
        list: mocks.friendAddList,
        folders: { ...actual.api.friendAddRules.folders, list: mocks.friendAddFolders },
      },
    },
  }
})

import FriendAddListV8 from '@/v8/friend-add/list'
import WebinarsListV8 from '@/v8/webinars/list'

const src = (path: string) => readFileSync(join(process.cwd(), 'src', path), 'utf8')

beforeEach(() => {
  mocks.role = null
  mocks.canEdit = false
  mocks.friendAddList.mockResolvedValue({ success: true, data: { items: [], options: { folders: [] }, folderCounts: [], nextCursor: null, summary: { total: 0, active: 0, draft: 0, paused: 0 } } })
  mocks.friendAddFolders.mockResolvedValue({ success: true, data: [] })
  mocks.webinarsList.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
  mocks.webinarOverview.mockResolvedValue({ success: true, data: { total: 0, active: 0, registrations: 0, views: 0 } })
  mocks.webinarFolders.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('骨組みを出すまでの 0.3 秒も高さを取る', () => {
  it('本物を渡さないときは、骨組みを不可視で置いて場所を取る', () => {
    const view = render(<DelayedSkeleton loading skeleton={<div data-testid="bone" style={{ height: 300 }} />} />)
    const reserve = view.container.querySelector('[data-skeleton-reserve]')
    expect(reserve).not.toBeNull()
    expect(reserve?.className).toContain('invisible')
    expect(reserve?.querySelector('[data-testid="bone"]')).not.toBeNull()
  })

  it('読み終えたら本物だけ', () => {
    const view = render(<DelayedSkeleton loading={false} skeleton={<div data-testid="bone" />}><p>本物</p></DelayedSkeleton>)
    expect(view.container.querySelector('[data-skeleton-reserve]')).toBeNull()
    expect(view.container.textContent).toBe('本物')
  })
})

describe('後から差し込むずれの防止契約', () => {
  it('閲覧のみの帯は役割が未確定の間は出さず、viewer確定後に描画する（友だち追加時の配信・ウェビナー）', async () => {
    const faLoading = render(<FriendAddListV8 />)
    expect(faLoading.container.querySelector('[class*="viewerBand"]')).toBeNull()
    cleanup()

    mocks.role = 'viewer'
    const faViewer = render(<FriendAddListV8 />)
    await waitFor(() => expect(faViewer.container.querySelector('[class*="viewerBand"]')).not.toBeNull())
    cleanup()

    mocks.role = null
    const wbLoading = render(<WebinarsListV8 />)
    expect(wbLoading.container.querySelector('[class*="viewerBand"]')).toBeNull()
    cleanup()

    mocks.role = 'viewer'
    const wbViewer = render(<WebinarsListV8 />)
    await waitFor(() => expect(wbViewer.container.querySelector('[class*="viewerBand"]')).not.toBeNull())
  })

  it('数の骨組みは届いた数字と同じ行の高さ', () => {
    const css = src('components/shared/kpi-card.module.css')
    expect(css).toMatch(/:root \.skeleton \{ height: 32px; \}/)
    expect(css).toMatch(/\[data-kpi-presentation='band'\] \.skeleton \{ height: var\(--tpl-band-number-lh\); \}/)
  })
})
