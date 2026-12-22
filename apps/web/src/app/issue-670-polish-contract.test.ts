// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ActionList from '@/components/shared/action-list'
import { HeadOperatorMenu } from '@/components/shared/inbox-head-menus'

const HERE = dirname(fileURLToPath(import.meta.url))
// happy-dom ではCSSモジュールのカラー変数を計測できないためCSSのみ静的確認を残す。
const AFFILIATE_CSS = readFileSync(join(HERE, '../v8/affiliates/affiliates.module.css'), 'utf8')

const fx = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() },
  params: new URLSearchParams(),
  account: { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false },
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => fx.router,
  usePathname: () => '/automations',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'viewer',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/components/feature-gate', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: vi.fn().mockResolvedValue({ success: true, data: { summary: { total: 5, succeeded: 5, failed: 0 } } }),
    api: {
      ...actual.api,
      automations: {
        ...actual.api.automations,
        list: vi.fn().mockResolvedValue({
          success: true,
          data: [{
            id: 'auto-1', name: '初回フォロー', status: 'active', isActive: true, eventType: 'friend_added',
            triggerConfig: {}, conditions: {}, actions: [], runCount: 5, updatedAt: '2026-12-01T00:00:00Z',
          }],
        }),
      },
      webinars: { ...actual.api.webinars, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
    },
  }
})

import AutomationListV8 from '@/v8/automations/list'
import WebinarsPage from './webinars/page'

beforeEach(() => {
  fx.router.push.mockReset()
})

afterEach(cleanup)

describe('画面横断の磨き上げ契約の実動作', () => {
  it('連動アクションは上へ・下へ操作とドラッグ可能ハンドルで順序を入れ替えられる', async () => {
    const onChange = vi.fn()
    const items = [
      { id: 'a1', title: 'タグを付ける' },
      { id: 'a2', title: 'メッセージを送る' },
    ]
    const { container } = render(
      React.createElement(ActionList<(typeof items)[number]>, {
        value: items,
        onChange,
        idOf: (item) => item.id,
        titleOf: (item) => item.title,
        choices: [],
        renderEditor: () => null,
      }),
    )
    expect(container.querySelector('[draggable="true"]')).not.toBeNull()
    const menuTrigger = container.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement
    fireEvent.click(menuTrigger)
    const downBtn = await screen.findByRole('menuitem', { name: /下へ/ })
    fireEvent.click(downBtn)
    expect(onChange).toHaveBeenCalledWith([items[1], items[0]])
  })

  it('受信箱の担当メニューは「人の印＋名前」で、見出しの言葉を重ねて出さない', () => {
    // 2026-12-23 オーナー指定：担当は「人の印＋未割り当て（名前）」。「担当：」の文字は出さず、印と読み上げで伝える。
    const { container } = render(
      React.createElement(HeadOperatorMenu, {
        value: 'unassigned',
        operators: [{ id: 'op-1', name: '佐藤' } as never],
        onChange: vi.fn(),
      }),
    )
    expect(container.textContent).toContain('未割り当て')
    expect(container.textContent).not.toContain('担当者')
    expect(container.textContent).not.toContain('担当：')
    expect(container.querySelector('[data-choice-field] svg.lucide-user')).not.toBeNull()
  })

  it('オートメーション一覧は閲覧のみでも行メニューに「動いた記録を見る」を残し、AA未満の緑を使わない', async () => {
    const { container } = render(React.createElement(AutomationListV8, { statusFilter: 'active' } as never))
    const row = (await screen.findByText('初回フォロー')).closest('tr') as HTMLElement
    expect(container.innerHTML).not.toContain('text-green-700')
    const menuTrigger = row.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement
    fireEvent.click(menuTrigger)
    const runsItem = await screen.findByRole('menuitem', { name: '動いた記録を見る' })
    fireEvent.click(runsItem)
    expect(fx.router.push).toHaveBeenCalledWith(expect.stringContaining('/automations/runs'))
  })

  it('ウェビナー一覧は固定最小高さ min-h-[360px] を持たない', async () => {
    const { container } = render(React.createElement(WebinarsPage))
    await screen.findByRole('searchbox')
    expect(container.innerHTML).not.toContain('min-h-[360px]')
  })

  it('アフィリエイト状態バッジCSSは共通の成功色トークンを使う', () => {
    expect(AFFILIATE_CSS).toMatch(/\.pill\[data-tone='active'\][^{]*\{[^}]*color: var\(--color-success\)/)
  })
})
