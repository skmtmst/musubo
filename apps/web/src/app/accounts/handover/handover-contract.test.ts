// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DIFFERENT_PROVIDER_DETAIL,
  HANDOVER_PILLS,
  countsLine,
  MATCH_BUCKETS,
  totalsMatch,
} from '@/v8/accounts-detail/handover-view'

const fx = vi.hoisted(() => ({
  staffMe: vi.fn(),
  getAccount: vi.fn(),
  listAccounts: vi.fn(),
  listForAccount: vi.fn(),
  getHandover: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/accounts/handover',
  useSearchParams: () => new URLSearchParams('id=acc-1'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, me: fx.staffMe },
      featureSettings: { ...actual.api.featureSettings, visibility: vi.fn().mockResolvedValue({ success: true, data: {} }) },
      lineAccounts: { ...actual.api.lineAccounts, get: fx.getAccount, list: fx.listAccounts },
      accountHandovers: { ...actual.api.accountHandovers, listForAccount: fx.listForAccount, get: fx.getHandover },
    },
  }
})

import HandoverV8 from '@/v8/accounts-detail/handover'

beforeEach(() => {
  fx.staffMe.mockReset().mockResolvedValue({ success: true, data: { role: 'staff' } })
  fx.getAccount.mockReset().mockResolvedValue({ success: true, data: { id: 'acc-1', name: '旧アカウント', channelId: '100', isActive: true } })
  fx.listAccounts.mockReset().mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '旧アカウント' }, { id: 'acc-2', name: '新アカウント' }] })
  fx.listForAccount.mockReset().mockResolvedValue({ success: true, data: [{ id: 'h1', status: 'completed' }] })
  fx.getHandover.mockReset().mockResolvedValue({
    success: true,
    data: {
      id: 'h1', confirmationRevision: 3, status: 'completed', code: 'ABC123',
      fromAccountId: 'acc-1', toAccountId: 'acc-2', providerMatch: 'same',
      counts: { sourceTotal: 2, auto: 2, review: 0, unmatched: 0, lookalike: 0 },
      decisions: [], unresolvedReviews: 0, declaredFriendTotal: null,
      rolledBackAt: null, rollbackDeadline: '2999-01-01T00:00:00.000Z', rollbackNote: null,
      linkedAt: '2026-10-01T00:00:00.000Z',
    },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('乗り換え・引き継ぎの表示判定と権限境界', () => {
  it('引き継ぎの4段階と事前確認の4区分を持つ', () => {
    expect(HANDOVER_PILLS).toEqual(['引き継ぎコード', '事前確認', '要確認を決める', '本実行'])
    expect(MATCH_BUCKETS.map((b) => b.label)).toEqual(['自動で同じ人', '要確認', '一致しない', '別人の可能性'])
  })

  it('合計が元の友だち数と合わないとき、数を出さない', () => {
    const counts = { auto: 186, review: 23, unmatched: 18, lookalike: 4 }
    expect(totalsMatch(counts, 231)).toBe(true)
    expect(totalsMatch(counts, 230)).toBe(false)
    expect(totalsMatch(null, 231)).toBe(false)
    expect(totalsMatch(counts, null)).toBe(false)
  })

  it('人数の1行は 0 の区分を省いて言う', () => {
    expect(countsLine({ sourceTotal: 2, auto: 1, review: 1, unmatched: 0, lookalike: 0 })).toBe('元の友だち 2 人：自動で同じ人 1・要確認 1')
  })

  it('プロバイダーが違うときの断りを持つ', () => {
    expect(DIFFERENT_PROVIDER_DETAIL).toContain('同じ人でも別のIDになる')
    expect(DIFFERENT_PROVIDER_DETAIL).toContain('対応表を取り込むか')
  })

  it('localStorage の役割偽装を信用せず、サーバ権限が閲覧者なら変更操作を隠す', async () => {
    const store = new Map<string, string>([['lh_staff_role', 'owner']])
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
    })

    render(React.createElement(HandoverV8))
    expect(await screen.findByText(/引き継ぎの変更はオーナーと管理者だけができます/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '切り戻す' })).toBeNull()
  })
})
