// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DETAIL_TABS,
  accountStateView,
  archiveBlockedReason,
  webhookUse,
  summaryLine,
  capacityDetails,
  credentialLine,
  toTab,
} from '@/v8/accounts-detail/view'
import type { LineAccount } from '@line-crm/shared'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/accounts/detail',
  useSearchParams: () => new URLSearchParams('id=a1'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'a1', selectedAccount: { id: 'a1', name: '然-NEN- TEST' }, accounts: [{ id: 'a1', name: '然-NEN- TEST' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {}, useSettingsNavInline: () => {} }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => React.createElement('nav', { 'aria-label': '設定の中のメニュー' }) }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))

import AccountDetailV8 from '@/v8/accounts-detail/detail'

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
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/api/line-accounts/a1')) {
      return json({
        success: true,
        data: {
          ...account(),
          channelAccessTokenConfigured: true, channelSecretConfigured: true, loginChannelSecretConfigured: false,
          stats: { friendCount: 10, activeScenarios: 0, messagesThisMonth: 0 },
          webhook: { expectedUrl: 'https://api.example/webhook', actualUrl: 'https://api.example/webhook', active: true, status: 'matched', checkedAt: null },
        },
      })
    }
    if (url.includes('/api/line-accounts')) return json({ success: true, data: [account()] })
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('LINEアカウント詳細の描画と表示判定', () => {
  it('4タブを持ち、知らないタブ名は概要に落とす', () => {
    expect(DETAIL_TABS).toEqual(['overview', 'connection', 'credentials', 'handover'])
    expect(toTab('connection')).toBe('connection')
    expect(toTab('nope')).toBe('overview')
    expect(toTab(null)).toBe('overview')
  })

  it('タブ切替で history.pushState を積まず、未実装の「写す先を選ぶ」を出さない', async () => {
    const pushSpy = vi.spyOn(window.history, 'pushState')
    const { container } = render(React.createElement(AccountDetailV8))
    await screen.findByRole('heading', { level: 1, name: '然-NEN- TEST' })
    expect(container.textContent).not.toContain('写す先を選ぶ')

    const connectionTab = screen.queryByRole('tab', { name: /接続/ })
    if (connectionTab) fireEvent.click(connectionTab)
    expect(pushSpy).not.toHaveBeenCalled()
  })

  it('資格情報の値そのものを出さない', () => {
    expect(credentialLine({ configured: true })).toBe('登録済み')
    expect(credentialLine({ configured: false })).toBe('未登録')
    expect(credentialLine({ configured: undefined })).toBe('未登録')
  })

  it('親が無いことを「なし」で済ませない', () => {
    expect(summaryLine(account(), null)).toContain('親アカウントなし')
    const parent = account({ id: 'p1', name: '然-NEN- 本番' })
    expect(summaryLine(account({ parentLineAccountId: 'p1' }), parent.name)).toContain('親アカウント 然-NEN- 本番')
    expect(summaryLine(account({ parentLineAccountId: 'gone' }), null)).toContain('親アカウント —')
  })

  it('上限が未設定のときに 0 と書かない', () => {
    expect(capacityDetails(account())).toBe('上限は未設定')
    expect(capacityDetails(account({ friendCapacity: 50000, capacityWarnAt: 45000 })))
      .toBe('上限 50,000／警告 45,000')
    expect(capacityDetails(account({ friendCapacity: 50000 }))).toBe('上限 50,000／警告なし')
  })

  it('アーカイブ条件とアーカイブ済み表示を判定する', () => {
    expect(archiveBlockedReason(account())).toBe('先に送受信を止めてください')
    expect(archiveBlockedReason(account({ isActive: false }))).toBeNull()
    expect(accountStateView(account({ archivedAt: '2026-10-01 00:00:00+09:00' })).label).toBe('アーカイブ')
  })

  it('Webhookの利用で「確かめていません」と「オフ」を混ぜない', () => {
    expect(webhookUse(account({ webhook: { active: null } }) as never).label).toBe('確かめていません')
    expect(webhookUse(account({ webhook: { active: false } }) as never).label).toBe('オフ')
  })
})
