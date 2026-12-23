// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { listQueryString } from '@/v8/forms/model'

const fx = vi.hoisted(() => ({
  listStaffMenusBulk: vi.fn(),
  listStaffMenus: vi.fn(),
  putStaffMenus: vi.fn(),
  fetchApi: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/booking/menus/new',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  useFeatureAccess: () => ({ allowed: true, loading: false, reason: null }),
  usePermissionAccess: () => ({ allowed: true, loading: false, reason: null }),
}))
vi.mock('@/v8/booking-menus/lib/edit-permission', () => ({ useBookingEdit: () => true }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchApi: fx.fetchApi,
    api: {
      ...actual.api,
      tags: { ...actual.api.tags, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      mileageRules: { ...actual.api.mileageRules, list: vi.fn().mockResolvedValue({ success: true, data: [] }) },
      folders: { ...actual.api.folders, list: vi.fn().mockResolvedValue({ success: true, data: [], unfiledCount: 0 }) },
      staff: { ...actual.api.staff, me: vi.fn().mockResolvedValue({ success: true, data: { role: 'owner' } }) },
    },
    bookingApi: {
      ...actual.bookingApi,
      listStaff: vi.fn().mockResolvedValue({
        staff: [
          { id: 'st-1', name: '田中', display_name: '田中', is_active: 1 },
          { id: 'st-2', name: '佐藤', display_name: '佐藤', is_active: 1 },
        ],
      }),
      listStaffMenusBulk: fx.listStaffMenusBulk,
      listStaffMenus: fx.listStaffMenus,
      putStaffMenus: fx.putStaffMenus,
      getSettings: vi.fn().mockResolvedValue({ success: true, data: { exceptions: [], businessHours: [], menuCount: 0 } }),
      listResources: vi.fn().mockResolvedValue({ success: true, data: { resources: [] } }),
      listMenus: vi.fn().mockResolvedValue({ menus: [] }),
    },
  }
})

import NewBookingMenuPage from './menus/new/page'
import FormsListV8 from '@/v8/forms/list'

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.listStaffMenusBulk.mockReset().mockResolvedValue({ staff_menus: {} })
  fx.listStaffMenus.mockReset().mockResolvedValue({ menu_ids: [] })
  fx.putStaffMenus.mockReset().mockResolvedValue({ success: true })
  fx.fetchApi.mockReset().mockResolvedValue({
    success: true,
    data: {
      items: Array.from({ length: 20 }, (_, i) => ({
        id: `f-${i + 1}`, name: `フォーム${i + 1}`, status: 'published', isActive: true,
        questionCount: 2, submitCount: 1, usedByAccounts: [], questions: [], fields: [],
        layout: { header: [], body: [], footer: [] },
        destinationSummary: { fieldCount: 0, tagCount: 0, scenarioCount: 0 },
        updatedAt: '2026-12-01T00:00:00Z',
      })),
      total: 45,
      all_total: 45,
    },
  })
})

afterEach(cleanup)

describe('一括取得とサーバーページングの実動作', () => {
  it('メニュー作成画面はスタッフ数ぶん個別取得せず一括口 listStaffMenusBulk を先に呼ぶ', async () => {
    render(React.createElement(NewBookingMenuPage))
    await waitFor(() => {
      expect(fx.listStaffMenusBulk).toHaveBeenCalledWith('acc-1')
    })
    expect(fx.listStaffMenus).not.toHaveBeenCalled()
  })

  it('回答フォーム一覧はページ・件数・絞り込み・並びをサーバーへ渡し、total を母数にページ送りを描く', async () => {
    const qs = listQueryString({ accountId: 'acc-1', page: 2, pageSize: 50, filter: 'active', sort: 'updated', query: '', folderId: '' })
    expect(qs).toContain('page=2')
    expect(qs).toContain('filter=active')
    expect(qs).toContain('sort=updated')

    const { container } = render(React.createElement(FormsListV8))
    await waitFor(() => {
      const urls = fx.fetchApi.mock.calls.map(([u]) => String(u))
      expect(urls.some((u) => u.includes('with_list_summary=1') && u.includes('page=1') && u.includes('limit='))).toBe(true)
    })
    await waitFor(() => {
      // total=45・pageSize=20 なので3ページ目が存在する
      expect(container.querySelector('button[aria-label="3ページ目へ"]')).not.toBeNull()
    })
  })
})
