// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  params: new URLSearchParams(),
  selectedAccountId: null as string | null,
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  usePathname: () => '/accounts/detail',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.selectedAccountId, selectedAccount: null, accounts: [], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/components/feature-gate', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}))

import AccountDetailPage from './accounts/detail/page'
import AccountHandoverPage from './accounts/handover/page'
import NenMembersPage from './nen/members/page'
import EditSupportMarkPage from './tags/marks/edit/page'
import ReminderDetailPage from './reminders/detail/page'
import FriendAddSettingsPage from './inflow-links/common/rules/page'
import FriendAddRunsPage from './inflow-links/common/runs/page'
import FriendAddRunsDetailPage from './inflow-links/common/runs/detail/page'
import AutoRepliesRunsPage from './auto-replies/runs/page'

beforeEach(() => {
  fx.params = new URLSearchParams()
  fx.selectedAccountId = null
})

afterEach(cleanup)

describe('必須パラメータ欠落時のガードの実動作', () => {
  it('accounts/detail: ?id= なしで無限ローディングにせず一覧へ戻す', async () => {
    const { container } = render(React.createElement(AccountDetailPage))
    expect(await screen.findByText('見るアカウントが指定されていません')).toBeTruthy()
    expect(container.querySelector('a[href="/accounts"]')).not.toBeNull()
  })

  it('accounts/handover: ?id= なしで無限ローディングにせず一覧へ戻す', async () => {
    const { container } = render(React.createElement(AccountHandoverPage))
    expect(await screen.findByText('乗り換えるアカウントが指定されていません')).toBeTruthy()
    expect(container.querySelector('a[href="/accounts"]')).not.toBeNull()
  })

  it('nen/members: アカウント未選択で真っ白にせず選び直しを案内する', async () => {
    render(React.createElement(NenMembersPage))
    expect(await screen.findByText(/LINEアカウントを選んでください/)).toBeTruthy()
  })

  it('tags/marks/edit: ?id= なしで新規作成の器を出さず一覧へ戻す', async () => {
    const { container } = render(React.createElement(EditSupportMarkPage))
    expect(await screen.findByText('編集する対応マークが指定されていません')).toBeTruthy()
    expect(container.querySelector('a[href="/tags?tab=marks"]')).not.toBeNull()
    expect(container.querySelector('form')).toBeNull()
  })
})

describe('静的書き出し向けに既定の出口が Suspense で包む', () => {
  const suspensePages = [
    ['reminders/detail/page.tsx', ReminderDetailPage],
    ['inflow-links/common/rules/page.tsx', FriendAddSettingsPage],
    ['inflow-links/common/runs/page.tsx', FriendAddRunsPage],
    ['inflow-links/common/runs/detail/page.tsx', FriendAddRunsDetailPage],
    ['auto-replies/runs/page.tsx', AutoRepliesRunsPage],
  ] as const

  it.each(suspensePages)('%s の既定の出口が最上位で React.Suspense を返す', (_label, Page) => {
    const { result } = renderHook(() => (Page as () => React.ReactElement)())
    expect(result.current.type).toBe(React.Suspense)
  })
})
