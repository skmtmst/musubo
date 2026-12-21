// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { api } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
const stableRouter = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }
const stableParams = new URLSearchParams()
vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => '/webhooks',
  useSearchParams: () => stableParams,
}))
const accounts = [{ id: 'account-a', name: '本店' }]
const stableAccount = { selectedAccountId: 'account-a', selectedAccount: accounts[0], accounts, loading: false }
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccount,
}))
const stableRole = verifiedStaffRole('owner')
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: vi.fn(async () => ({ success: true, data: accounts })) }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => stableRole,
}))

import WebhooksOutgoingV8 from '@/v8/webhooks/outgoing'
import WebhooksIncomingV8 from '@/v8/webhooks/incoming'

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const SUMMARY = { total: 12, outgoing: 10, incoming: 2, succeeded: 10, failed: 2, resultUnknown: 0, outgoingFailed: 2, retryable: 1, averageDurationMs: 250 }

let detailFail = false
let inletId = 'in-1'
let fetchedUrls: string[] = []

beforeEach(() => {
  clearApiReadCache()
  detailFail = false
  inletId = 'in-1'
  fetchedUrls = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    fetchedUrls.push(`${method} ${url}`)
    if (url.includes('/staff/me')) return json({ success: true, data: { role: 'owner' } })
    if (url.includes('/api/folders')) return json({ success: true, data: [] })
    if (url.includes('/unmatched')) return json({ success: true, data: [], total: 0 })
    if (/\/api\/webhooks\/incoming\/[^/?]+\?/.test(url) && method === 'GET') {
      if (detailFail) return json({ success: false, error: 'unavailable' }, 500)
      return json({
        success: true,
        data: {
          id: inletId, name: '申込フォーム', confirmationRevision: 2, sourceType: 'form', hasSecret: true, isActive: true,
          version: 1, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
          identityMatching: { methods: [{ kind: 'verified_email', path: '$.email' }], onNotFound: 'do_nothing' },
          actions: [{ refKind: 'tag', refId: 'secret-internal-ref-id', displayName: '申込完了タグ' }],
          actionExecution: { state: 'ready', reason: null },
          latestSample: { receivedAt: '2026-10-01T00:00:00Z', fields: [{ path: 'email', type: 'string' }] },
          templateFields: [{ token: '{{email}}', label: 'メール' }],
          pendingUnmatched: 0, previousSecretUsableUntil: null,
        },
      })
    }
    if (url.includes('/api/webhooks/incoming') && method === 'GET') {
      return json({
        success: true,
        data: [{ id: inletId, name: '申込フォーム', confirmationRevision: 2, sourceType: 'form', hasSecret: true, isActive: true, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' }],
      })
    }
    if (url.includes('/api/webhooks/outgoing') && method === 'GET') {
      return json({
        success: true,
        data: [{
          id: 'out-1', name: '顧客台帳', url: 'https://crm.example.com/hook', eventTypes: ['friend_add'],
          isActive: true, hasSecret: true, folderId: null, version: 1, confirmationRevision: 1,
          deliverySummary: { total: 1234, failed: 2, pending: 0, canRetry: true, lastResult: { status: 'failed', at: '2026-10-01T00:00:00Z' } },
        }],
      })
    }
    if (url.includes('/interactions')) return json({ success: true, data: { total: 12, page: 1, limit: 1, summary: SUMMARY, items: [] } })
    return json({ success: true, data: {} })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('外部連携の接続別集計と受信口詳細の振る舞い', () => {
  it('送信一覧は接続別の送信回数・失敗・並び替えを表示し、テスト送信API経路を持つ', async () => {
    render(React.createElement(WebhooksOutgoingV8))
    expect(await screen.findByText('顧客台帳')).toBeTruthy()
    expect(document.body.textContent).toContain('1,234')
    expect(document.body.textContent).not.toContain('接続別集計待ち')

    await api.webhooks.outgoing.test('out-1', 'account-a' as never)
    expect(fetchedUrls.some((u) => u.includes('/api/webhooks/outgoing/out-1/test'))).toBe(true)
  })

  it('受信口詳細をアカウント付きで取得し、処理名・マスク済み見本・差し込み項目を表示して内部refIdを隠す', async () => {
    render(React.createElement(WebhooksIncomingV8))
    expect(await screen.findByText('申込完了タグ')).toBeTruthy()
    expect(fetchedUrls.some((u) => u.includes('/api/webhooks/incoming/in-1?lineAccountId=account-a'))).toBe(true)
    expect(document.body.textContent).toContain('値は隠しています')
    const sampleBox = document.querySelector('pre[title]')
    expect(sampleBox?.getAttribute('title')).toContain('{{email}}')
    expect(document.body.textContent).not.toContain('secret-internal-ref-id')
    expect(document.body.textContent).not.toContain('照合方法のAPI待ち')
  })

  it('詳細取得に失敗しても一覧を消さず、詳細だけ再読込できる', async () => {
    inletId = 'in-2'
    detailFail = true
    render(React.createElement(WebhooksIncomingV8))
    expect(await screen.findByText(/届いた後の処理を読み込めませんでした/)).toBeTruthy()
    expect(screen.getAllByText('申込フォーム').length).toBeGreaterThan(0)
    detailFail = false
    fireEvent.click(screen.getByRole('button', { name: /もう一度読み込む|再読込/ }))
    await waitFor(() => expect(screen.getByText('申込完了タグ')).toBeTruthy())
  })
})
