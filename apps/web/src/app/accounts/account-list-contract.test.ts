// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  connectionLabel,
  hasConnectionProblem,
  matchesFilter,
  matchesQuery,
  parentName,
  webhookLabel,
} from '@/v8/settings/accounts/view'
import type { LineAccount } from '@line-crm/shared'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  listAccounts: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/accounts',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'a1', loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => {},
  usePageChrome: () => ({}),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/api/helpers/styles', () => ({
  styleApi: { get: vi.fn(async () => ({ success: true, data: { style: 'standard', styleSelected: true } })) },
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      lineAccounts: { ...actual.api.lineAccounts, list: fx.listAccounts },
    },
  }
})

import AccountsPage from './page'

const account = (over: Partial<LineAccount> = {}): LineAccount => ({
  id: 'a1', channelId: '2007123456', name: '然-NEN- TEST',
  loginChannelId: null, liffId: null, isActive: true,
  createdAt: '', updatedAt: '', country: null, role: null, displayOrder: 0,
  ogSiteName: null, ogDefaultDescription: null, ogDefaultImageUrl: null,
  parentLineAccountId: null,
  ...over,
})

beforeEach(() => {
  verifiedStaffRole('owner')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"success":true,"data":{}}', { status: 200, headers: { 'content-type': 'application/json' } })))
  fx.listAccounts.mockReset().mockResolvedValue({
    success: true,
    data: [account({ webhook: { expectedUrl: '', actualUrl: null, active: true, status: 'matched' }, connection: { status: 'ok' } })],
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('LINEアカウント一覧の描画と表示判定', () => {
  it('現行の板構成で描画し、旧板ノードや余分な説明の塊を出さない', async () => {
    const { container } = render(React.createElement(AccountsPage))
    await screen.findByText('然-NEN- TEST')
    expect(container.querySelector('[data-design-node="V7vn3"]')).not.toBeNull()
    expect(container.querySelector('[data-design-node="QT91v"]')).toBeNull()
    expect(container.textContent).not.toContain('ここで見えること')
  })

  it('接続状態を、色だけでなく文字で言う', () => {
    expect(connectionLabel(account({ isActive: true, connection: { status: 'ok' } })).label).toBe('正常')
    expect(connectionLabel(account({ isActive: false })).label).toBe('停止中')
    expect(connectionLabel(account({ archivedAt: '2026-09-01T00:00:00Z' })).label).toBe('アーカイブ')
  })

  it('Webhook は「正常／未確認」の2択にする', () => {
    const w = (status: NonNullable<LineAccount['webhook']>['status']) =>
      webhookLabel(account({ webhook: { expectedUrl: '', actualUrl: null, active: null, status } })).label
    expect(w('matched')).toBe('正常')
    expect(w('mismatched')).toBe('未確認')
    expect(w('unconfigured')).toBe('未確認')
    expect(w('unknown')).toBe('未確認')
    expect(webhookLabel(account()).label).toBe('未確認')
  })

  it('保存した接続の問題だけを数え、未確認・停止・保管を分ける', () => {
    expect(connectionLabel(account()).label).toBe('未確認')
    expect(hasConnectionProblem(account({ connection: { status: 'warn' } }))).toBe(true)
    expect(hasConnectionProblem(account({ connection: { status: 'unknown' } }))).toBe(false)
    expect(hasConnectionProblem(account({ isActive: false, connection: { status: 'warn' } }))).toBe(false)
    expect(hasConnectionProblem(account({ archivedAt: '2026-10-01', connection: { status: 'warn' } }))).toBe(false)
  })

  it('絞り込みは板と同じ並び', () => {
    expect(matchesFilter(account({ isActive: true }), 'active')).toBe(true)
    expect(matchesFilter(account({ isActive: true }), 'inactive')).toBe(false)
    expect(matchesFilter(account({ isActive: false }), 'inactive')).toBe(true)
    expect(matchesFilter(account({ archivedAt: '2026-09-01T00:00:00Z' }), 'archived')).toBe(true)
    expect(matchesFilter(account(), 'all')).toBe(true)
  })

  it('名前とチャネルIDの両方で探せる', () => {
    expect(matchesQuery(account(), 'NEN')).toBe(true)
    expect(matchesQuery(account(), '2007123')).toBe(true)
    expect(matchesQuery(account(), 'ちがう')).toBe(false)
    expect(matchesQuery(account(), '   ')).toBe(true)
  })

  it('親アカウントは名前で出す。IDを画面に出さない', () => {
    const parent = account({ id: 'p1', name: '然-NEN- 本番' })
    const child = account({ id: 'c1', parentLineAccountId: 'p1' })
    expect(parentName(child, [parent, child])).toBe('然-NEN- 本番')
    expect(parentName(account({ parentLineAccountId: 'nope' }), [])).toBe('—')
    expect(parentName(account(), [])).toBe('—')
  })
})
