// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { expectPermissionLocked } from '@/test-utils/permission-locked-control'

const fx = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'viewer' | null,
  stats: vi.fn(),
  list: vi.fn(),
  detect: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/duplicates',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => fx.role,
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      duplicates: { ...actual.api.duplicates, stats: fx.stats },
      identityCandidates: {
        ...actual.api.identityCandidates,
        list: fx.list,
        detectFriendDuplicates: fx.detect,
      },
    },
  }
})

import DuplicatesV8 from './list-screen'
import DuplicatesListV8 from '@/v8/friends/duplicates/list'

const SAMPLE_STATS = {
  totalFollowing: 100,
  uniquePeople: 90,
  friendDups: 10,
  duplicateGroups: 5,
  wastedPerBroadcastYen: 30,
  msgUnitYen: 3,
  perAccount: [
    { accountId: 'a1', accountName: '見本本店', friends: 60, dups: 6, dupRate: 0.1 },
    { accountId: 'a2', accountName: '見本支店', friends: 40, dups: 4, dupRate: 0.1 },
  ],
  pairwiseOverlap: [{ fromAccountId: 'a1', toAccountId: 'a2', overlap: 3 }],
  computedAt: '2026-10-01T00:00:00.000Z',
}

const SAMPLE_CANDIDATE = {
  id: 'cand-sample-1',
  kind: 'friend_duplicate' as const,
  status: 'pending' as const,
  version: 1,
  confidence: { score: 92, label: 'high' as const },
  left: {
    kind: 'friend' as const,
    id: 'f1',
    label: '見本 太郎',
    detail: null,
    lineAccountId: 'a1',
    lineAccountName: '見本本店',
    shopKey: null,
    attributes: [],
  },
  right: {
    kind: 'friend' as const,
    id: 'f2',
    label: '見本 たろう',
    detail: null,
    lineAccountId: 'a2',
    lineAccountName: '見本支店',
    shopKey: null,
    attributes: [],
  },
  evidenceSummary: ['メールが一致'],
  detectedAt: '2026-10-01T00:00:00.000Z',
  reviewedAt: null,
}

let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  fx.role = 'owner'
  rememberStaffIdentity({ id: 'staff-1', role: 'owner' } as StaffMember)
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
  fx.stats.mockResolvedValue({ success: true, data: SAMPLE_STATS })
  fx.list.mockResolvedValue({
    success: true,
    data: {
      items: [SAMPLE_CANDIDATE],
      total: 1,
      limit: 50,
      offset: 0,
      statusCounts: { pending: 1, linked: 2 },
      lowConfidenceCount: 0,
    },
  })
  fx.detect.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  fetchSpy.mockRestore()
  vi.clearAllMocks()
})

describe('重複検出一覧の共通型と権限表示', () => {
  it('ListPage・数の帯・案内・ListToolbar・3つのDataTableとタブ移動を備え、状態絞り込みから条件を解除できる', async () => {
    const { container } = render(<DuplicatesV8 />)
    await screen.findByText('見本 太郎')

    expect(container.querySelector('[data-page-template="list"]')).not.toBeNull()
    expect(container.querySelector('[data-template-region="stats"] [data-design-part="notice"]')).not.toBeNull()
    expect(container.querySelector('[data-template-region="stats"] [data-design-node="G9C4Uw"]')).not.toBeNull()
    expect(container.querySelector('[data-template-region="toolbar"] [data-shared-part="list-toolbar"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-shared-part="list-table"]').length).toBe(3)
    const candidateTable = screen.getByRole('table', { name: '重複の候補' })
    expect(Array.from(candidateTable.querySelectorAll('thead th')).map((th) => th.textContent?.trim())).toEqual([
      '候補',
      '確からしさ',
      '一致した根拠',
      'アカウント',
      '最終更新',
      '操作',
    ])
    expect(screen.getByRole('link', { name: '見本 太郎' }).getAttribute('href')).toBe('/friends/identity-candidates?id=cand-sample-1')
    expect(screen.getByRole('link', { name: '見本 たろう' }).getAttribute('href')).toBe('/friends/identity-candidates?id=cand-sample-1')
    expect(screen.getByRole('navigation', { name: '友だちの画面' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '根拠を確認 →' }).getAttribute('href')).toBe('/friends/identity-candidates?id=cand-sample-1')
    expect(screen.getByRole('link', { name: 'CSVで書き出す・取り込む' }).getAttribute('href')).toBe('/friends/migrations')

    fx.list.mockResolvedValue({
      success: true,
      data: { items: [], total: 0, limit: 50, offset: 0, statusCounts: { pending: 0 }, lowConfidenceCount: 0 },
    })
    fireEvent.click(screen.getByRole('button', { name: '状態で絞り込む' }))
    fireEvent.click(await screen.findByText('保留'))
    await screen.findByText('条件に合う候補はありません')
    fireEvent.click(screen.getByRole('button', { name: '条件を外す' }))
    await waitFor(() => expect(fx.list).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'all' })))
  })

  it('閲覧のみ権限では重複検出の両経路で閲覧帯を出し、再検出操作を灰色と理由つきで拒否する', async () => {
    fx.role = 'viewer'
    rememberStaffIdentity({ id: 'viewer-1', role: 'viewer', readOnly: true } as StaffMember)

    const directView = render(<DuplicatesV8 />)
    await screen.findByText('見本 太郎')
    expect(directView.container.querySelector('[data-read-only-notice]')).not.toBeNull()
    for (const label of ['重複を再検出', 'CSVで書き出す・取り込む']) {
      await expectPermissionLocked(screen.getByRole('button', { name: label }))
    }
    expect(fx.detect).not.toHaveBeenCalled()
    cleanup()

    const tabView = render(<DuplicatesListV8 />)
    await screen.findByText(/見本 太郎/)
    expect(tabView.container.querySelector('[data-read-only-notice]')).not.toBeNull()
    await expectPermissionLocked(screen.getByRole('button', { name: 'もう一度見直す' }))
    expect(fx.detect).not.toHaveBeenCalled()
  })
})
