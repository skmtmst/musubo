// @vitest-environment happy-dom
import React from 'react'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (path: string) => readFileSync(join(HERE, path), 'utf8')

const fx = vi.hoisted(() => ({
  reorderMenus: vi.fn(),
  formsList: vi.fn(),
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
  usePathname: () => '/form-submissions',
  useSearchParams: () => fx.params,
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => fx.account }))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true, usePermissionAccess: () => true }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    bookingApi: {
      ...actual.bookingApi,
      reorderMenus: fx.reorderMenus,
    },
    api: {
      ...actual.api,
      bookingApi: {
        ...actual.api.bookingApi,
        reorderMenus: fx.reorderMenus,
      },
      folders: {
        ...actual.api.folders,
        list: vi.fn().mockResolvedValue({ success: true, data: [{ id: 'f-1', name: 'アンケート', kind: 'form', displayOrder: 0, itemCount: 7, accountId: 'acc-1', color: 'blue' }] }),
      },
    },
  }
})

import FormsListV8 from '@/v8/forms/list'
import { MenusTabV8 } from '@/v8/booking-menus/tabs/menus-tab'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.reorderMenus.mockReset().mockResolvedValue({ updated: 2 })
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const raw = input instanceof Request ? input.url : String(input)
    if (raw.includes('/api/forms')) {
      return json({
        success: true,
        data: {
          items: [{
            id: 'form-1', name: '来店アンケート', isActive: true, submitCount: 3, usedByAccounts: [],
            fields: [], layout: { header: [], body: [], footer: [] }, destinationSummary: 'なし',
            folderId: 'f-1', updatedAt: '2026-12-01T00:00:00Z',
          }],
          total: 12,
          all_total: 12,
          unfiledCount: 5,
        },
      })
    }
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('一覧構造（フォルダ総数・フォームフォルダ追加・予約メニュー並び替え）の実動作', () => {
  it('フォーム一覧はフォルダ帯の「すべて」にフォーム総件数を出し、フォルダ追加と削除注意を提供する', async () => {
    const { container } = render(React.createElement(FormsListV8))
    await screen.findByText('来店アンケート')
    expect(container.textContent).toContain('12')
    expect(container.textContent).not.toContain('フォルダ保存先はまだ接続されていません')
    expect(screen.getByRole('button', { name: /フォルダを追加/ })).toBeTruthy()
  })

  it('予約メニューは飾りハンドルを出さず、閲覧のみロックと版付き一括 reorderMenus API で並べ替える', async () => {
    const menus = [
      { id: 'm-1', name: '初回相談', description: '', duration_minutes: 30, price_yen: 0, is_active: true, sort_order: 0, version: 3, staffCount: 1, staffNames: ['佐藤'], upcomingCount: 0 },
      { id: 'm-2', name: '定期フォロー', description: '', duration_minutes: 60, price_yen: 3000, is_active: true, sort_order: 1, version: 5, staffCount: 1, staffNames: ['佐藤'], upcomingCount: 0 },
    ] as never[]
    const onReload = vi.fn()

    const viewer = render(
      React.createElement(MenusTabV8, { accountId: 'acc-1', menus, status: 'ready', error: null, menuCount: 2, canEdit: false, onReload, onOpenStaff: vi.fn() }),
    )
    expect(viewer.container.textContent).not.toContain('⠿')
    expect(viewer.container.querySelector('[title*="閲覧のみのため並び替えできません"], [aria-label*="並び替え"]')).not.toBeNull()
    viewer.unmount()

    render(
      React.createElement(MenusTabV8, { accountId: 'acc-1', menus, status: 'ready', error: null, menuCount: 2, canEdit: true, onReload, onOpenStaff: vi.fn() }),
    )
    const row = screen.getByText('初回相談').closest('tr') as HTMLElement
    fireEvent.click(row.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement)
    fireEvent.click(await screen.findByRole('menuitem', { name: /下へ/ }))

    await waitFor(() => expect(fx.reorderMenus).toHaveBeenCalledTimes(1))
    expect(fx.reorderMenus.mock.calls[0]?.[0]).toBe('acc-1')
    expect(fx.reorderMenus.mock.calls[0]?.[1]).toEqual({
      changes: [
        { id: 'm-2', sortOrder: 0, expectedVersion: 5 },
        { id: 'm-1', sortOrder: 1, expectedVersion: 3 },
      ],
    })
  })
})

describe('Issue #709: 一覧表は1440pxの初期表示に操作列まで収める', () => {
  it('リッチメニュー一覧は最小幅を実効幅内に収める', () => {
    const css = read('../v8/rich-menus/list.module.css')
    expect(css).not.toMatch(/min-width:\s*\d+px/)
    expect(css).toContain('.colMenu { width: var(--tpl-rml-col-menu); }')
  })
})
