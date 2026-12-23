// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORDER_IMPACT_KEYS, REVENUE_IMPACT_KEYS } from '@line-crm/shared'
// @ts-expect-error 画面確認用の見本データは素のJSで型定義を持たない。
import { EC_IDENTITY_CANDIDATES } from '../../../../../scripts/visual-qa/fixtures.mjs'

const fx = vi.hoisted(() => ({
  list: vi.fn(),
  operations: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  usePathname: () => '/ec-commerce/identity-candidates',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
  useSettingsNavInline: () => {},
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { role: 'owner' } }) },
      ecCommerce: {
        ...actual.api.ecCommerce,
        operationIdentityCandidates: fx.operations,
      },
      identityCandidates: {
        ...actual.api.identityCandidates,
        list: fx.list,
      },
    },
  }
})

import IdentityTab from '@/v8/settings/ec-commerce/identity'

const KNOWN = new Set<string>([...ORDER_IMPACT_KEYS, ...REVENUE_IMPACT_KEYS])

afterEach(cleanup)

describe('EC計量キーの共有正本と画面表示', () => {
  it('見本データの計量キーはすべて共有の正本一覧に収まる', () => {
    const data = EC_IDENTITY_CANDIDATES as {
      items?: Array<{ impact?: Array<{ key: string; value: number }> }>
    }
    const keys = (data.items ?? []).flatMap((item) => (item.impact ?? []).map((m) => m.key))
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      expect(KNOWN.has(key), `未知の計量キー: ${key}`).toBe(true)
    }
  })

  it('共有正本の計量キーを持つ注文候補が件数と金額として画面に描画される', async () => {
    fx.list.mockResolvedValue({
      success: true,
      data: {
        items: [{
          id: 'cand-1',
          left: { label: '注文花子', detail: 'hanako@example.com' },
          right: { label: 'はなこ', detail: null, lineAccountName: '本店' },
          confidence: { label: 'high', score: 0.9 },
          evidenceSummary: ['メールアドレス'],
          detectedAt: '2026-12-01T00:00:00Z',
        }],
        total: 1,
      },
    })
    fx.operations.mockResolvedValue({
      success: true,
      data: {
        summary: { unmatched: 1, linked: 5, candidateExternalCustomers: 1, withoutCandidates: 0, duplicateSuspicions: 0, potentialRevenue: 12800 },
        items: [{
          id: 'cand-1',
          impact: [
            { key: ORDER_IMPACT_KEYS[0], value: 3, unit: 'count' },
            { key: REVENUE_IMPACT_KEYS[0], value: 12800, unit: 'jpy' },
          ],
        }],
      },
    })

    const { container } = render(React.createElement(IdentityTab))
    await screen.findByText(/注文花子/)
    expect(container.textContent).toContain('注文 3')
    expect(container.textContent).toContain('12,800')
  })
})
