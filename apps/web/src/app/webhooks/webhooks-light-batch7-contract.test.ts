// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readUiSource } from '../../../scripts/test-ui-source.mjs'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { MIN_SECRET_LENGTH, generateSecret } from '@/v8/webhooks/secret'

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
const stableRouter = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }
const stableParams = new URLSearchParams('tab=interactions')
vi.mock('next/navigation', () => ({
  useRouter: () => stableRouter,
  usePathname: () => '/webhooks',
  useSearchParams: () => stableParams,
}))
const accounts = [{ id: 'account-a', name: '本店' }]
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: accounts[0], accounts, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: vi.fn(async () => ({ success: true, data: accounts })) }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => verifiedStaffRole('owner'),
}))

import InteractionsV8 from '@/v8/webhooks/interactions'
import { eventLabel } from '@/v8/webhooks/words'

const PAGE = readUiSource(join(__dirname, '../../v8/webhooks/interactions.tsx'), 'utf8')
const HOST = readUiSource(join(__dirname, 'page.tsx'), 'utf8')
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/staff/me')) return json({ success: true, data: { role: 'owner' } })
    if (url.includes('/interactions')) {
      return json({
        success: true,
        data: {
          total: 2, page: 1, limit: 20,
          summary: { total: 2, outgoing: 2, incoming: 0, succeeded: 2, failed: 0, resultUnknown: 0, outgoingFailed: 0, retryable: 0, averageDurationMs: 120 },
          items: [
            { id: 'i-1', direction: 'outgoing', webhookName: '在庫管理', eventType: 'inventory.low', triggerSummary: '在庫アラート', status: 'succeeded', responseLabel: '200 OK', responseStatus: 200, attemptCount: 1, durationMs: 120, confirmationRevision: 1, webhookRevision: 1, failureReason: null, failureReasonCode: null, canRetry: false, retryBlockReason: null, autoRetryNextAt: null, createdAt: '2026-10-01T00:00:00Z' },
            { id: 'i-2', direction: 'outgoing', webhookName: '配送管理', eventType: 'shipment.completed', triggerSummary: '配送完了', status: 'succeeded', responseLabel: '200 OK', responseStatus: 200, attemptCount: 1, durationMs: 120, confirmationRevision: 1, webhookRevision: 1, failureReason: null, failureReasonCode: null, canRetry: false, retryBlockReason: null, autoRetryNextAt: null, createdAt: '2026-10-01T01:00:00Z' },
          ],
        },
      })
    }
    return json({ success: true, data: [] })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('外部連携の秘密値生成・権限参照・イベント表示・トークン統一', () => {
  it('共通の秘密値生成ヘルパーが最小長以上を生成し、ページ内に重複定義や直書き灰色を残さない', () => {
    expect(generateSecret().length).toBeGreaterThanOrEqual(MIN_SECRET_LENGTH)
    expect(readFileSync(join(__dirname, 'page.tsx'), 'utf8')).not.toContain('function generateSecret(')
    expect(readFileSync(join(__dirname, 'new', 'page.tsx'), 'utf8')).not.toContain('function generateSecret(')
    expect(PAGE).not.toContain("localStorage.getItem('lh_staff_role')")
    for (const raw of ['text-gray-900', 'border-gray-300', 'text-red-600', 'bg-white']) {
      expect(HOST, `${raw} が残っている`).not.toContain(raw)
    }
  })

  it('やり取り履歴でイベント符号を運用者の日本語ラベルで表示する', async () => {
    expect(eventLabel(['inventory.low'])).toBe('在庫が少なくなったとき')
    expect(eventLabel(['shipment.completed'])).toBe('発送が完了したとき')
    render(React.createElement(InteractionsV8))
    expect(await screen.findByText('在庫管理')).toBeTruthy()
    expect(screen.getByText('配送管理')).toBeTruthy()
  })
})
