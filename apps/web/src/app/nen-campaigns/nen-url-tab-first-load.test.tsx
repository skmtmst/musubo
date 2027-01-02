// @vitest-environment happy-dom
/*
 * URL でタブを指定して NEN配信を直接開いた時、そのタブの中身を最初の取得で読むことを、ページ全体を描いて確かめる。
 * 見た目のタブだけが履歴になり、取得が最初のタブのままだと、履歴があるのに「まだありません」と出る。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/staff-role', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner',
}))

const net = vi.hoisted(() => ({ deliveries: vi.fn() }))

const FLOW_METRICS = {
  range: { from: '2026-09-01', to: '2026-09-30' },
  summary: { active: 1, paused: 0, planned: 0, sent: 1, associatedConversions: 0, associatedConversionAmount: 0 },
  flows: [],
}

const COLUMN_METRICS = {
  range: { from: '2026-09-01', to: '2026-09-30' },
  summary: { total: 0, sent: 0, drafts: 0, scheduled: 0, unread: null, associatedConversions: 0, associatedConversionAmount: 0 },
  columns: [],
}

const SENT = {
  id: 'job-1', campaignKey: 'arrival_check', label: '到着確認', friendId: 'friend-1', friendName: '見本の友だち',
  lineAccountName: '然', scheduledAt: '2026-09-10 10:00:00', sentAt: '2026-09-10 10:00:01', status: 'sent', attempts: 1,
  unmetReason: null, unmetReasonCode: null, reaction: { value: null, state: 'unavailable', reason: '取得できません' },
  version: 1, updatedAt: '2026-09-10 10:00:01',
}

/** 履歴の一覧（20件ずつ）だけが中身を返す。数の帯の月ごとの集計は1件の口を使う。 */
function deliveryList(limit?: number) {
  const rows = limit === 20 ? [SENT] : []
  return {
    range: { days: 30, from: '2026-08-02', to: '2026-09-01' },
    summary: { pending: 0, processing: 0, sent: 1, skipped: 0, failed: 0, cancelled: 0, retryRequired: 0, unmetReasons: {} },
    deliveries: rows,
    pagination: { total: rows.length, limit: limit ?? 50, cursor: '0', nextCursor: null },
  }
}

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      accountSettings: {
        ...actual.api.accountSettings,
        getTestRecipients: async () => ({ success: true, data: [] }),
      },
      nenCampaigns: {
        ...actual.api.nenCampaigns,
        settings: async () => ({ success: true, data: [] }),
        columns: async () => ({ success: true, data: [], pagination: { total: 0, limit: 200, offset: 0 } }),
        flowMetrics: async () => ({ success: true, data: FLOW_METRICS }),
        columnMetrics: async () => ({ success: true, data: COLUMN_METRICS }),
        deliveries: async (accountId: string, query: { limit?: number }) => { net.deliveries(accountId, query); return { success: true, data: deliveryList(query.limit) } },
        birthdayCoupon: async () => ({
          success: true,
          data: {
            isEnabled: true, codePrefix: 'NENBDAY', benefitLabel: 'お誕生日月限定クーポン',
            discountAmount: 500, validityDays: 31, leapYearPolicy: 'feb28' as const,
            updatedAt: '2026-09-01T00:00:00+09:00',
          },
        }),
      },
    },
  }
})

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href }, children),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', selectedAccount: null }),
}))

vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageChrome: () => ({}) }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/nen-campaigns',
  useSearchParams: () => new URLSearchParams(),
}))

const { default: NenCampaignsPage } = await import('./page')

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  net.deliveries.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  window.history.replaceState(null, '', '/')
})

const historyReads = () => net.deliveries.mock.calls.filter(([, query]) => query.limit === 20)

it('?tab=history を直接開くと、履歴の一覧を1回だけ読み、実際の履歴を出す', async () => {
  window.history.replaceState(null, '', '/nen-campaigns?tab=history')
  await act(async () => { root.render(<NenCampaignsPage />) })
  await flush()
  expect(historyReads()).toEqual([['account-1', { limit: 20 }]])
  expect(container.textContent).toContain('見本の友だち')
  expect(container.textContent).not.toContain('送った履歴はまだありません')
})

it('タブの指定が無い時は、履歴の一覧を読まない', async () => {
  window.history.replaceState(null, '', '/nen-campaigns')
  await act(async () => { root.render(<NenCampaignsPage />) })
  await flush()
  expect(net.deliveries).toHaveBeenCalled()
  expect(historyReads()).toEqual([])
})
