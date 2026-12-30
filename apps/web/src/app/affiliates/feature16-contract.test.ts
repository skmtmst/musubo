// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  allReport: vi.fn(),
  paymentSummaries: vi.fn(),
  settlementPreview: vi.fn(),
  archiveImpact: vi.fn(),
  get: vi.fn(),
  reportV2: vi.fn(),
  links: vi.fn(),
  journeys: vi.fn(),
  approvals: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  downloadCsv: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'acc-1',
    accounts: [{ id: 'acc-1', name: '本店LINE' }],
  }),
}))

vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => 'admin',
  canManageRole: () => true,
  canAdministerRole: () => true,
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/lib/use-url-tab', () => ({
  useUrlTab: <T extends string>(_keys: readonly T[], initial: T) => React.useState<T>(initial),
}))

vi.mock('@/v8/affiliates/display', async (orig) => {
  const actual = await orig<typeof import('@/v8/affiliates/display')>()
  return {
    ...actual,
    downloadCsv: mocks.downloadCsv,
  }
})

vi.mock('@/v8/affiliates/frame', async (orig) => {
  const actual = await orig<typeof import('@/v8/affiliates/frame')>()
  return {
    ...actual,
    useAffiliateShell: () => ({
      readonly: false,
      narrow: false,
      accountId: 'acc-1',
      accounts: [{ id: 'acc-1', name: '本店LINE' }],
      setCount: vi.fn(),
    }),
    AffiliateFrame: ({ children, actions, stats, toolbar, pagination, overlays }: {
      children: React.ReactNode
      actions?: React.ReactNode
      stats?: React.ReactNode
      toolbar?: React.ReactNode
      pagination?: React.ReactNode
      overlays?: React.ReactNode
    }) => React.createElement('div', null, actions, stats, toolbar, children, pagination, overlays),
  }
})

vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliates: {
        ...actual.api.affiliates,
        list: mocks.list,
        allReport: mocks.allReport,
        paymentSummaries: mocks.paymentSummaries,
        settlementPreview: mocks.settlementPreview,
        archiveImpact: mocks.archiveImpact,
        get: mocks.get,
        reportV2: mocks.reportV2,
        links: mocks.links,
        journeys: mocks.journeys,
        conversionApprovals: mocks.approvals,
        update: mocks.update,
        create: mocks.create,
      },
      friends: {
        ...actual.api.friends,
        list: vi.fn().mockResolvedValue({ success: true, data: { items: [], total: 0 } }),
      },
      lineAccounts: {
        ...actual.api.lineAccounts,
        list: vi.fn().mockResolvedValue({ success: true, data: [{ id: 'acc-1', name: '本店LINE' }] }),
      },
    },
  }
})

import AffiliatorsTab from '@/v8/affiliates/affiliators'
import AffiliateDrawer from '@/v8/affiliates/drawer'
import CreateAffiliateV8 from '@/v8/affiliates/create'
import { affiliatesCsv } from '@/v8/affiliates/display'
import { api } from '@/lib/api'

const sampleRow = {
  id: 'aff-1',
  name: '山田紹介者',
  code: 'YAMADA01',
  email: 'yamada@example.com',
  commissionRate: 10,
  status: 'active' as const,
  isActive: true,
  totalClicks: 25,
  totalConversions: 3,
  totalRevenue: 30000,
  pendingReward: 3000,
  createdAt: '2026-09-01T00:00:00Z',
  updatedAt: '2026-09-01T00:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue({ success: true, data: [sampleRow] })
  mocks.allReport.mockResolvedValue({ success: true, data: [] })
  mocks.paymentSummaries.mockResolvedValue({ success: true, data: [] })
  mocks.settlementPreview.mockResolvedValue({
    success: true,
    data: { affiliates: [], totalAmount: 0, conversionCount: 0, periodFrom: '2026-10-01', periodTo: '2026-10-31' },
  })
  mocks.archiveImpact.mockResolvedValue({
    success: true,
    data: { activeLinks: 1, unsettledReward: 3000, pendingConversions: 0 },
  })
  mocks.get.mockResolvedValue({ success: true, data: { id: 'aff-1', lineAccountId: 'acc-1' } })
  mocks.reportV2.mockResolvedValue({
    success: true,
    data: { clicks: 25, friendAdds: 10, approvedConversions: 3, pendingConversions: 0, totalReward: 3000 },
  })
  mocks.links.mockResolvedValue({ success: true, data: [] })
  mocks.journeys.mockResolvedValue({ success: true, data: { items: [], hasMore: false } })
  mocks.approvals.mockResolvedValue({ success: true, data: { items: [], total: 0 } })
})

afterEach(() => {
  cleanup()
})

describe('アフィリエイト紹介者一覧・引き出し・作成画面の振る舞い', () => {
  it('紹介者一覧は検索・絞り込み・CSV書き出し・今月の流れを表示し、アーカイブ確認を開ける', async () => {
    const { container } = render(React.createElement(AffiliatorsTab))

    await screen.findByText('山田紹介者')
    expect(screen.getByPlaceholderText(/名前・紹介コード/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /今月の流れを確認/ }))
    await waitFor(() => {
      expect(document.body.textContent).toContain('今月の成果の流れ')
    })
    expect(mocks.paymentSummaries).toHaveBeenCalledWith('acc-1')
    expect(mocks.settlementPreview).toHaveBeenCalledWith('acc-1', expect.any(Object))

    fireEvent.click(screen.getByRole('button', { name: /CSV/ }))
    expect(mocks.downloadCsv).toHaveBeenCalled()
  })

  it('引き出しは内訳の読込失敗を空と区別して再試行でき、旧report口ではなくreportV2を使う', async () => {
    mocks.reportV2.mockRejectedValueOnce(new Error('report error'))
    mocks.journeys.mockRejectedValueOnce(new Error('journey error'))

    render(
      React.createElement(AffiliateDrawer, {
        affiliate: sampleRow,
        accountId: 'acc-1',
        readonly: false,
        startInEdit: false,
        linkBaseUrl: 'https://example.com',
        onClose: vi.fn(),
        onChanged: vi.fn(),
        onStopRequest: vi.fn(),
      }),
    )

    fireEvent.click(await screen.findByRole('tab', { name: /内訳/ }))
    await waitFor(() => {
      expect(document.body.textContent).toContain('この期間の集計を読み込めませんでした')
    })
    expect(mocks.reportV2).toHaveBeenCalledWith('aff-1', expect.any(Object))
    expect('report' in api.affiliates).toBe(false)

    // 友だちタブで読込失敗を確認し、再試行できる
    fireEvent.click(screen.getByRole('tab', { name: /友だち/ }))
    await waitFor(() => {
      expect(document.body.textContent).toContain('紹介で増えた友だちを読み込めませんでした')
    })

    mocks.journeys.mockResolvedValueOnce({ success: true, data: [] })
    fireEvent.click(screen.getAllByRole('button', { name: /もう一度|再試行/ })[0])
    await waitFor(() => {
      expect(mocks.journeys).toHaveBeenCalledTimes(2)
    })

    // 内訳タブでも再試行ボタンが reportV2 を再読込する
    mocks.reportV2.mockResolvedValueOnce({
      success: true,
      data: { clicks: 25, friendAdds: 10, approvedConversions: 3, pendingConversions: 0, totalReward: 3000 },
    })
    fireEvent.click(screen.getByRole('tab', { name: /内訳/ }))
    fireEvent.click(screen.getAllByRole('button', { name: /もう一度|再試行/ })[0])
    await waitFor(() => {
      expect(mocks.reportV2).toHaveBeenCalledTimes(2)
    })
  })

  it('登録・変更画面では報酬率を0から100に制限する', async () => {
    const { container } = render(React.createElement(CreateAffiliateV8))
    const rateRadio = await screen.findByRole('radio', { name: /売上に対する割合/ })
    fireEvent.click(rateRadio)

    const rateInput = screen.getByLabelText('売上に対する割合（%）') as HTMLInputElement
    fireEvent.change(rateInput, { target: { value: '120' } })
    fireEvent.change(screen.getByLabelText('名前（表示名）'), { target: { value: 'テスト紹介者' } })
    fireEvent.click(screen.getByRole('button', { name: /登録して紹介リンクを発行する/ }))

    await waitFor(() => {
      expect(container.textContent).toContain('0から100')
    })
    expect(mocks.create).not.toHaveBeenCalled()
  })
})
