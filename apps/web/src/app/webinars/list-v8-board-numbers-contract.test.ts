// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/webinars',
  useSearchParams: () => new URLSearchParams(),
}))
const accounts = [{ id: 'account-a', name: '本店' }]
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', accounts, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => 'owner',
}))

import WebinarListV8 from '@/v8/webinars/list'

// CSSトークンと余白・見出し色はhappy-domで計算できないためスタイルシートを直接検査する。
const kpi = readFileSync(join(__dirname, '../../components/shared/kpi-card.module.css'), 'utf8')
const table = readFileSync(join(__dirname, '../../components/shared/table.module.css'), 'utf8')
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/overview')) return json({ data: { state: 'partial', registrationMode: 'people', metrics: {} } })
    if (url.pathname.includes('/folders')) return json({ success: true, data: [] })
    if (url.pathname.endsWith('/api/webinars')) return json({ data: { items: [], total: 0, limit: 20, sort: [] } })
    return json({ success: true, data: [] })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('ウェビナー一覧の数の帯・表見出し・検索欄', () => {
  it('実描画で共通KpiBandと検索欄を備え、CSSトークンを保つ', async () => {
    const { container } = render(React.createElement(WebinarListV8))
    expect(await screen.findByLabelText('ウェビナー名で探す')).toBeTruthy()
    expect(container.querySelector('[data-shared-part="kpi-band"]')).not.toBeNull()
    expect(kpi).toContain('gap: var(--tpl-band-cell-gap); padding: var(--tpl-band-cell-pad-block) var(--tpl-band-cell-pad-side)')
    expect(kpi).toMatch(/\.label \{[^}]*color: var\(--color-ink\); font-size: var\(--text-caption\); font-weight: 500/s)
    expect(table).toMatch(/\.headRow \{[^}]*background: var\(--color-table-head\)/s)
  })
})
