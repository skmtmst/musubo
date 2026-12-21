// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
const stableRouter = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }
const stableParams = new URLSearchParams()
vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => '/webhooks/new',
  useSearchParams: () => stableParams,
}))
const accounts = [{ id: 'account-a', name: '本店' }]
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: accounts[0], accounts, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => verifiedStaffRole('owner'),
}))

import WebhookCreateV8 from '@/v8/webhooks/create'

// CSSトークンと余白・枠高さの指定はhappy-domで計算できないためスタイルシートを直接検査する。
const SRC = resolve(__dirname, '..', '..')
const CARD_CSS = readFileSync(resolve(SRC, 'components/shared/card.module.css'), 'utf-8')
const GLOBALS = readFileSync(resolve(SRC, 'app/globals.css'), 'utf-8')

function token(name: string): string {
  const match = GLOBALS.match(new RegExp(`${name.replace(/[-]/g, '\\-')}:\\s*([^;]+);`))
  return match?.[1]?.trim() ?? ''
}

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('外部連携の作成画面と共通カード・入力枠トークン', () => {
  it('入力段は共通Card(form)とTextFieldで描画され、余白と高さトークンを保つ', async () => {
    const { container } = render(React.createElement(WebhookCreateV8))
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy()
    expect(container.querySelector('[data-card-variant="form"]')).not.toBeNull()
    expect(container.querySelectorAll('input').length).toBeGreaterThanOrEqual(1)
    expect(CARD_CSS).toMatch(/\.form \{[^}]*padding: var\(--tpl-cn-card-pad\);/s)
    expect(token('--tpl-cn-card-pad')).toBe('var(--polish-space-section)')
    expect(token('--tpl-chip-h')).toBe('36px')
  })
})
