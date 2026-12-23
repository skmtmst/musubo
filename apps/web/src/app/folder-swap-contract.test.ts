// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fx = vi.hoisted(() => ({
  swapOrder: vi.fn(),
  updateFolder: vi.fn(),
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
  usePathname: () => '/templates',
  useSearchParams: () => fx.params,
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
  const folders = [
    { id: 'f-1', name: '第一フォルダ', kind: 'template', displayOrder: 0, itemCount: 1, accountId: 'acc-1', color: 'blue' },
    { id: 'f-2', name: '第二フォルダ', kind: 'template', displayOrder: 1, itemCount: 0, accountId: 'acc-1', color: 'green' },
  ]
  return {
    ...actual,
    api: {
      ...actual.api,
      folders: {
        ...actual.api.folders,
        list: vi.fn().mockResolvedValue({ success: true, data: folders }),
        swapOrder: fx.swapOrder,
        update: fx.updateFolder,
      },
      templates: {
        ...actual.api.templates,
        list: vi.fn().mockResolvedValue({ success: true, data: [] }),
        listWithMeta: vi.fn().mockResolvedValue({ success: true, data: { items: [], total: 0, unfiledCount: 0 } }),
      },
      broadcasts: {
        ...actual.api.broadcasts,
        list: vi.fn().mockResolvedValue({ success: true, data: [], total: 0, unfiledCount: 0 }),
        savedViews: { list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      },
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      scenarios: { ...actual.api.scenarios, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      dashboard: { ...actual.api.dashboard, overview: vi.fn().mockResolvedValue({ success: true, data: { delivery: { quotaLimit: 100, quotaUsed: 0 } } }) },
    },
  }
})

import TemplatesListV8 from '@/v8/templates/list'
import BroadcastsListV8 from '@/v8/broadcasts/list'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.swapOrder.mockReset().mockResolvedValue({ success: true, data: { swapped: true } })
  fx.updateFolder.mockReset().mockResolvedValue({ success: true })
})

afterEach(cleanup)

async function triggerMoveDown() {
  await screen.findByText('第一フォルダ')
  const menuBtn = await screen.findByRole('button', { name: /第一フォルダ.*操作/ })
  fireEvent.click(menuBtn)
  const downItem = await screen.findByRole('menuitem', { name: /下へ/ })
  fireEvent.click(downItem)
}

describe('フォルダの並べ替えは1回の swapOrder で行う', () => {
  it('テンプレート一覧は swapOrder を1回だけ呼び、update で2回に分けない', async () => {
    render(React.createElement(TemplatesListV8))
    await triggerMoveDown()
    await waitFor(() => expect(fx.swapOrder).toHaveBeenCalledWith('f-1', 'f-2', 'acc-1'))
    expect(fx.updateFolder).not.toHaveBeenCalled()
  })

  it('一斉配信一覧は swapOrder を1回だけ呼び、update で2回に分けない', async () => {
    render(React.createElement(BroadcastsListV8))
    await triggerMoveDown()
    await waitFor(() => expect(fx.swapOrder).toHaveBeenCalledWith('f-1', 'f-2', 'acc-1'))
    expect(fx.updateFolder).not.toHaveBeenCalled()
  })
})
