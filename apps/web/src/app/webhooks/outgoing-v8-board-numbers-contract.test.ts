// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
const stableRouter = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }
const stableSearchParams = new URLSearchParams()
vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => '/webhooks',
  useSearchParams: () => stableSearchParams,
}))
const accounts = [{ id: 'account-a', name: '本店' }]
const stableAccountState = { selectedAccountId: 'account-a', selectedAccount: accounts[0], accounts, loading: false }
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => stableAccountState,
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: vi.fn(async () => ({ success: true, data: accounts })) }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
const stableOwnerRole = verifiedStaffRole('owner')
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => stableOwnerRole,
}))

import WebhooksOutgoingV8 from '@/v8/webhooks/outgoing'

// CSSトークンと余白・見出し高さの指定はhappy-domで計算できないためスタイルシートを直接検査する。
const kpi = readFileSync(join(__dirname, '../../components/shared/kpi-card.module.css'), 'utf8')
const table = readFileSync(join(__dirname, '../../components/shared/data-table.module.css'), 'utf8')

const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/staff/me')) return json({ success: true, data: { role: 'owner' } })
    if (url.includes('/api/folders')) return json({ success: true, data: [] })
    if (url.includes('/api/webhooks/outgoing')) {
      return json({
        success: true,
        data: [{
          id: 'out-1', name: '顧客台帳', url: 'https://crm.example.com/hook', eventTypes: ['friend_add'],
          isActive: true, hasSecret: true, folderId: null, version: 1, confirmationRevision: 1,
          deliverySummary: { total: 5, failed: 0, pending: 0, canRetry: false, lastResult: { status: 'succeeded', at: '2026-10-01T00:00:00Z' } },
        }],
      })
    }
    if (url.includes('/interactions')) {
      return json({ success: true, data: { total: 5, page: 1, limit: 1, summary: { total: 5, outgoing: 5, incoming: 0, succeeded: 5, failed: 0, resultUnknown: 0, outgoingFailed: 0, retryable: 0, averageDurationMs: 200 }, items: [] } })
    }
    return json({ success: true, data: [] })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('外部連携の一覧は共通の数の帯・表・検索欄を使う', () => {
  it('実描画で数の帯・表の列レイアウト・探す欄を備え、CSSトークンを保つ', async () => {
    const { container } = render(React.createElement(WebhooksOutgoingV8))
    expect(await screen.findByText('顧客台帳')).toBeTruthy()
    expect(container.querySelector('[data-kpi-presentation="band"]')).not.toBeNull()
    expect(container.querySelector('tr[data-table-layout="columns"]')).not.toBeNull()
    expect(screen.getByLabelText('つなぎ先で探す')).toBeTruthy()

    expect(kpi).toContain('gap: var(--tpl-band-cell-gap)')
    expect(kpi).toContain('padding: var(--tpl-band-cell-pad-block) var(--tpl-band-cell-pad-side)')
    expect(kpi).toMatch(/:root \.label \{[^}]*font-size: var\(--text-caption\)/s)
    expect(kpi).toContain('var(--color-ink)')
    expect(table).toContain('var(--color-table-head)')
    expect(table).toContain('var(--table-head-height)')
  })
})
