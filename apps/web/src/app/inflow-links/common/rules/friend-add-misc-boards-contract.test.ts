// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SaveConflictBand } from '@/components/shared/save-conflict'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn() },
  params: new URLSearchParams('view=new&step=preview'),
  account: { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  useSearchParams: () => fx.params,
  usePathname: () => '/inflow-links/common/rules',
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      templates: { ...actual.api.templates, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      entryRoutes: { ...actual.api.entryRoutes, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      friendAddRules: {
        ...actual.api.friendAddRules,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: {
            items: [], total: 0, nextCursor: null, folderCounts: [],
            summary: { rules: 0, active: 0, recentAdds: 0, captured: 0, unknownRoute: 0, delivered: 0, failed: 0 },
            options: { routes: [], scenarios: [], tags: [], folders: [] },
          },
        }),
        conflicts: vi.fn().mockResolvedValue({ success: true, data: { rules: [], conflicts: [] } }),
      },
    },
  }
})

import FriendAddEditorV8 from '@/v8/friend-add/editor'

beforeEach(() => {
  verifiedStaffRole('owner')
})

afterEach(cleanup)

describe('友だち追加URLの決まりのテスト条件と競合帯', () => {
  it('編集画面はテスト条件と想定日時を備え、実際の友だちへ送らないと説明する', async () => {
    render(React.createElement(FriendAddEditorV8, {}))
    const openBtn = await screen.findByRole('button', { name: '試す条件を指定' })
    fireEvent.click(openBtn)
    const dialog = await screen.findByRole('dialog', { name: 'テストの条件' })
    expect(dialog.textContent).toContain('想定日時')
    expect(dialog.textContent).toContain('実際の友だちへは送信しません')
  })

  it('編集の競合帯は最新との比較・読み直しの導線を描画する', () => {
    const { container } = render(
      React.createElement(SaveConflictBand, {
        title: 'ほかの人が先に保存しました',
        onCompare: vi.fn(),
        onReload: vi.fn(),
      }),
    )
    expect(container.textContent).toContain('ほかの人が先に保存しました')
    expect(screen.getByRole('button', { name: /比べ/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /最新|読み直/ })).toBeTruthy()
  })
})
