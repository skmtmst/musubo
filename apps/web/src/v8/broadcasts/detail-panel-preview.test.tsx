// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

vi.mock('@/lib/line-accounts-cache', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/line-accounts-cache')>()),
  loadLineAccounts: vi.fn(async () => ({ success: true, data: [{ id: 'account-a', name: '海辺サロン' }] })),
}))
vi.mock('@/components/broadcasts/broadcast-form', () => ({ default: () => <div /> }))

const listBroadcasts = vi.hoisted(() => vi.fn())
const stableSearchParams = vi.hoisted(() => new URLSearchParams(''))
const stableRouter = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn(), refresh: vi.fn() }))
const stableAccount = vi.hoisted(() => ({ selectedAccountId: 'account-a', accounts: [{ id: 'account-a', name: '海辺サロン' }], loading: false }))
const staffRole = vi.hoisted(() => ({ current: 'owner' as string | null }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      broadcasts: {
        ...actual.api.broadcasts,
        list: listBroadcasts,
        getInsight: async () => ({ success: false }),
        savedViews: { ...actual.api.broadcasts.savedViews, list: async () => ({ success: true, data: [] }) },
      },
      folders: { ...actual.api.folders, list: async () => ({ success: true, data: [], unfiledCount: 0 }) },
      tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: async () => ({ success: true, data: { delivery: { quotaLimit: 5000, quotaUsed: 10 } } }) },
    },
  }
})
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => '/broadcasts',
  useSearchParams: () => stableSearchParams,
}))
vi.mock('@/contexts/account-context', () => ({
  useOptionalAccount: () => ({ selectedAccountId: 'account-a' }),
  useAccount: () => stableAccount,
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => {
  const actual = await importOriginal()
  return { ...actual, useStaffRole: () => staffRole.current }
})

import BroadcastListV8 from './list'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

async function flush() {
  for (let i = 0; i < 8; i++) {
    await act(async () => { await Promise.resolve() })
  }
}

beforeEach(() => {
  flushListUrlState()
  forgetStaffIdentity()
  forgetSessionSnapshot()
  staffRole.current = verifiedStaffRole('owner')
  document.documentElement.dataset.theme = 'v8'
  window.history.replaceState(null, '', '/broadcasts')
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, media: '', addEventListener: () => {}, removeEventListener: () => {} }),
  })
  listBroadcasts.mockResolvedValue({
    success: true,
    data: [
      {
        id: 'bc-1',
        title: '季節のご案内',
        messageType: 'text',
        messageContent: '{{name}}さま、季節のおすすめメニューをご用意しました。',
        targetType: 'all',
        targetTagId: null,
        status: 'draft',
        displayStatus: 'draft',
        displayStatusLabel: '下書き',
        scheduledAt: null,
        sentAt: null,
        totalCount: 0,
        successCount: 0,
        folderId: null,
        createdAt: '2026-10-01T00:00:00.000Z',
      },
    ],
    kpis: { scheduled: 0, thisMonth: 0, delivered: 0, openRate: null, drafts: 1 },
    statusCounts: { all: 1, scheduled: 0, draft: 1, pending_approval: 0, sent: 0, failed: 0 },
    pagination: { total: 1, limit: 20, cursor: 0, nextCursor: null },
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  delete document.documentElement.dataset.theme
  verifiedStaffRole(null)
  forgetStaffIdentity()
  forgetSessionSnapshot()
  flushListUrlState()
  vi.clearAllMocks()
})

describe('一斉配信一覧の右パネルプレビュー', () => {
  it('行を押すと右の欄に実物のスマホ枠で配信内容を見本の差し込み付きで出す', async () => {
    act(() => { root.render(<BroadcastListV8 />) })
    await flush()
    const tr = host.querySelector('tbody tr[data-row-id="bc-1"]')!
    expect(tr).toBeTruthy()
    await act(async () => {
      fireEvent.click(tr)
    })
    await flush()
    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('[data-line-preview-part="device-frame"]')).toBeTruthy()
    const talk = dialog.querySelector('[data-line-preview-part="talk"]')?.textContent ?? ''
    expect(talk).toContain('見本 花子さま、季節のおすすめメニューをご用意しました。')
    expect(talk).not.toContain('{{name}}')
  })
})
