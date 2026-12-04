// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { ApiError } from '@/lib/api'

const mocks = vi.hoisted(() => ({
  customerList: vi.fn(),
  operatorList: vi.fn(),
  operatorCreate: vi.fn(),
  operatorPublish: vi.fn(),
  operatorTest: vi.fn(),
  operatorPreview: vi.fn(),
  operatorExportCsv: vi.fn(),
  staffList: vi.fn(),
  params: new URLSearchParams(),
}))

const stableRouter = { push: vi.fn(), replace: vi.fn() }
const stableRole = verifiedStaffRole('owner')
const stableAccount = { selectedAccountId: 'acc-1', selectedAccount: { id: 'acc-1', name: '本店' }, accounts: [{ id: 'acc-1', name: '本店' }], loading: false }

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) =>
    React.createElement('a', { href, className }, children),
}))
vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => stableRouter,
  useSearchParams: () => mocks.params,
  usePathname: () => '/line-notifications',
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => stableAccount }))
vi.mock('@/lib/staff-role', async (orig: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await orig()),
  useStaffRole: () => stableRole,
  usePermissionLockReason: () => null,
}))
vi.mock('@/lib/api', async (orig: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await orig()
  return {
    ...actual,
    api: {
      ...actual.api,
      staff: { ...actual.api.staff, list: mocks.staffList },
      lineNotifications: {
        ...actual.api.lineNotifications,
        list: mocks.customerList,
        operatorRules: {
          ...actual.api.lineNotifications.operatorRules,
          list: mocks.operatorList,
          create: mocks.operatorCreate,
          publish: mocks.operatorPublish,
          test: mocks.operatorTest,
          previewRecipients: mocks.operatorPreview,
          exportCsv: mocks.operatorExportCsv,
        },
        deliveries: vi.fn(async () => ({ success: true, data: { items: [], summary: { total: 0, failed: 0, accepted: 0, clicked: 0 }, total: 0 } })),
      },
    },
  }
})

import LineNotificationsPage from '@/app/line-notifications/page'
import OperatorTab from '@/v8/settings/line-notifications/operator-tab'
import OperatorEditV8 from '@/v8/line-notifications/operator-edit'

beforeEach(() => {
  mocks.params = new URLSearchParams()
  mocks.customerList.mockResolvedValue({ success: true, data: [] })
  mocks.operatorList.mockResolvedValue({
    success: true,
    data: { items: [], summary: { total: 2, published: 1, draft: 1, recipients: 3 } },
  })
  mocks.staffList.mockResolvedValue({
    success: true,
    data: [{ id: 'st-1', name: '佐藤担当', role: 'owner', lineLinked: true, isActive: true }],
  })
  mocks.operatorPreview.mockResolvedValue({ success: true, data: { recipients: [{ staffId: 'st-1', name: '佐藤担当', deliverable: true }] } })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('運用者へのお知らせ画面のタブ・一覧・作成契約', () => {
  it('4タブの2番目に運用者向けを配置し、一覧はアカウント別取得・エラー・権限不足を描き分ける', async () => {
    render(React.createElement(LineNotificationsPage))
    const tablist = await screen.findByRole('tablist')
    const tabItems = Array.from(tablist.querySelectorAll('a, button'))
    expect(tabItems.length).toBeGreaterThanOrEqual(4)
    expect(tabItems[1].textContent).toContain('運用者')
    cleanup()

    render(React.createElement(OperatorTab, {
      lineAccountId: 'acc-1',
      canManage: true,
      exportOpen: false,
      onExportClose: vi.fn(),
    }))
    await waitFor(() => expect(mocks.operatorList).toHaveBeenCalledWith('acc-1'))
    cleanup()

    mocks.operatorList.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    const forbidden = render(React.createElement(OperatorTab, {
      lineAccountId: 'acc-1',
      canManage: true,
      exportOpen: false,
      onExportClose: vi.fn(),
    }))
    await waitFor(() => expect(forbidden.container.querySelector('[data-list-state="forbidden"]')).not.toBeNull())
    cleanup()

    mocks.operatorList.mockRejectedValueOnce(new Error('network'))
    const errored = render(React.createElement(OperatorTab, {
      lineAccountId: 'acc-1',
      canManage: true,
      exportOpen: false,
      onExportClose: vi.fn(),
    }))
    await waitFor(() => expect(errored.container.querySelector('[data-list-state="error"]')).not.toBeNull())
  })

  it('作成画面は下書き保存・公開・本人テストと配信条件の案内を描画する', async () => {
    render(React.createElement(OperatorEditV8))
    expect(await screen.findByText(/LINEログイン済みの人にだけ届きます/)).toBeTruthy()
    expect(document.body.textContent).toContain('だれも受け取れないときはメールでも送る')
    expect(screen.getByRole('button', { name: /下書きを保存/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /運用者へのお知らせを公開/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /自分にテストを送る/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '出す' })).toBeNull()
  })
})
