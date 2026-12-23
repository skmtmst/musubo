// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const mocks = vi.hoisted(() => ({
  mediaList: vi.fn(),
  mediaQuota: vi.fn(),
  mediaFolders: vi.fn(),
  commonVarsList: vi.fn(),
  foldersList: vi.fn(),
  broadcastsList: vi.fn(),
  broadcastKpis: vi.fn(),
  broadcastViews: vi.fn(),
  tagsList: vi.fn(),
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
  usePathname: () => '/contents',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  canManageRole: () => true,
  loadStaffIdentity: vi.fn(async () => ({ success: true, data: { id: 's-1', role: 'owner', permissionKeys: [] } })),
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      media: {
        ...actual.api.media,
        list: mocks.mediaList,
        quota: mocks.mediaQuota,
      },
      commonVars: { ...actual.api.commonVars, list: mocks.commonVarsList },
      folders: { ...actual.api.folders, list: mocks.foldersList },
      broadcasts: {
        ...actual.api.broadcasts,
        list: mocks.broadcastsList,
        kpis: mocks.broadcastKpis,
        savedViews: { ...actual.api.broadcasts.savedViews, list: mocks.broadcastViews },
      },
      tags: { ...actual.api.tags, list: mocks.tagsList },
    },
  }
})

import MediaLibraryListV8 from '@/v8/contents/list'
import CommonVarsList from '@/v8/common-vars/list'
import BroadcastsListV8 from '@/v8/broadcasts/list'

beforeEach(() => {
  mocks.foldersList.mockResolvedValue({ success: true, data: [] })
  mocks.mediaQuota.mockResolvedValue({ success: true, data: { usedBytes: 0, limitBytes: 100_000_000, count: 1 } })
  mocks.mediaList.mockResolvedValue({
    success: true,
    data: {
      items: [{
        id: 'm-1', kind: 'image', name: '画像1', url: 'https://example.com/1.png',
        mimeType: 'image/png', sizeBytes: 1024, folderId: null, archivedAt: null,
        referenceCount: 0, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
      }],
      total: 1,
    },
  })
  mocks.commonVarsList.mockResolvedValue({
    success: true,
    data: [{
      id: 'cv-1', name: '店舗名', key: 'store_name', value: '本店',
      status: 'active', folderId: null, expiresAt: null, updatedAt: '2026-10-01T00:00:00Z',
    }],
  })
  mocks.broadcastsList.mockResolvedValue({
    success: true,
    data: [{
      id: 'b-1', title: 'お知らせ1', status: 'draft', messageType: 'text',
      targetType: 'all', sentCount: 0, scheduledAt: null, sentAt: null,
      folderId: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    }],
    pagination: { total: 1, limit: 20, offset: 0 },
  })
  mocks.broadcastKpis.mockResolvedValue({ success: true, data: { total: 1, sent: 0, scheduled: 0, draft: 1 } })
  mocks.broadcastViews.mockResolvedValue({ success: true, data: [] })
  mocks.tagsList.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('FolderPanelの見出しと一覧件数表示の契約', () => {
  it('登録メディア・共通情報・一斉配信はフォルダ見出しに総数を出さず、一覧側に件数を出す', async () => {
    const cases: Array<[string, () => React.ReactElement]> = [
      ['contents', () => React.createElement(MediaLibraryListV8)],
      ['common-vars', () => React.createElement(CommonVarsList)],
      ['broadcasts', () => React.createElement(BroadcastsListV8)],
    ]

    for (const [label, factory] of cases) {
      const { container } = render(factory())
      await waitFor(() => {
        expect(container.textContent, `${label} に一覧件数が表示されること`).toMatch(/1\s*件|1\s*[〜-]\s*1/)
      })
      const folderHeading = container.querySelector('[data-folder-panel-heading], aside h2, aside h3')
      if (folderHeading) {
        expect(folderHeading.textContent, `${label} のフォルダ見出しに件数を付けないこと`).not.toMatch(/\d+\s*件/)
      }
      cleanup()
    }
  })
})
