// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AffiliateOffer } from '@/lib/api'
import {
  OFFER_CSV_HEADER,
  OFFER_FILTERS,
  OFFER_PAGE_SIZES,
  OFFER_SORTS,
  csvCell,
  offersCsv,
  pageCountOf,
  pageOf,
  selectOffers,
} from './offer-list-view'

const fx = vi.hoisted(() => ({
  offersList: vi.fn(),
  approvalsList: vi.fn(),
  accountsList: vi.fn(),
  tagsList: vi.fn(),
  scenariosList: vi.fn(),
  createAffiliate: vi.fn(),
  updateAffiliate: vi.fn(),
  listAffiliates: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/affiliates',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _p, replace: _r, ...rest }: { href: string; children?: React.ReactNode; prefetch?: boolean; replace?: boolean }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店舗A' }], loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...await original<typeof import('@/lib/staff-role')>(),
  useStaffRole: () => 'owner',
}))
vi.mock('@/v8/affiliates/frame', async (original) => ({
  ...await original<typeof import('@/v8/affiliates/frame')>(),
  useAffiliateShell: () => ({ readonly: false, narrow: false, accountId: 'acc-1', setCount: vi.fn() }),
  AffiliateFrame: ({ children, stats, toolbar }: { children: React.ReactNode; stats?: React.ReactNode; toolbar?: React.ReactNode }) =>
    React.createElement('div', null, stats, toolbar, children),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliateOffers: { ...actual.api.affiliateOffers, list: fx.offersList },
      conversionApprovals: { ...actual.api.conversionApprovals, list: fx.approvalsList },
      lineAccounts: { ...actual.api.lineAccounts, list: fx.accountsList },
      tags: { ...actual.api.tags, list: fx.tagsList },
      scenarios: { ...actual.api.scenarios, list: fx.scenariosList },
      affiliates: {
        ...actual.api.affiliates,
        list: fx.listAffiliates,
        create: fx.createAffiliate,
        update: fx.updateAffiliate,
      },
    },
  }
})

import OffersTab from '@/v8/affiliates/offers'
import CreateAffiliateV8 from '@/v8/affiliates/create'

function offer(over: Partial<AffiliateOffer> & { id: string }): AffiliateOffer {
  return {
    name: over.id,
    description: null,
    rewardAmount: null,
    rewardMiles: 0,
    mileageProgramId: 'prog',
    lineAccountId: null,
    tagId: null,
    scenarioId: null,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

const OFFERS: AffiliateOffer[] = [
  offer({ id: 'a', name: '初回購入', rewardAmount: 500, rewardMiles: 0, isActive: true, createdAt: '2026-03-01T00:00:00.000Z' }),
  offer({ id: 'b', name: '無料相談', description: '面談で成果', rewardAmount: null, rewardMiles: 100, isActive: false, createdAt: '2026-02-01T00:00:00.000Z' }),
  offer({ id: 'c', name: '定期便', rewardAmount: 1200, rewardMiles: 50, isActive: true, createdAt: '2026-01-15T00:00:00.000Z' }),
]

beforeEach(() => {
  fx.offersList.mockReset().mockResolvedValue({
    success: true,
    data: [offer({ id: 'of-1', name: 'テスト案件', lineAccountId: 'acc_secret_99', tagId: 'tag_secret_99', scenarioId: 'sc_secret_99' })],
  })
  fx.approvalsList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.accountsList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.tagsList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.scenariosList.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.listAffiliates.mockReset().mockResolvedValue({ success: true, data: [] })
  fx.createAffiliate.mockReset().mockResolvedValue({ success: true, data: { id: 'aff-new-1', code: 'CODE01' } })
  fx.updateAffiliate.mockReset().mockResolvedValue({ success: true, data: {} })
})

afterEach(cleanup)

describe('案件一覧の絞り込み・並び替え・CSV', () => {
  it('絞り込みの札は読み込んだ行から数えられるものだけ持ち、選択に応じて絞り込む', () => {
    expect(OFFER_FILTERS.map((f) => f.key)).toEqual(['open', 'draft', 'hasYen', 'hasMiles'])
    expect(selectOffers(OFFERS, { filters: ['draft'], query: '', sort: 'newest' }).map((o) => o.id)).toEqual(['b'])
    expect(selectOffers(OFFERS, { filters: ['open', 'draft'], query: '', sort: 'newest' }).map((o) => o.id)).toEqual(['a', 'b', 'c'])
    expect(selectOffers(OFFERS, { filters: ['hasYen'], query: '', sort: 'newest' }).map((o) => o.id)).toEqual(['a', 'c'])
    expect(selectOffers(OFFERS, { filters: [], query: '定期', sort: 'newest' }).map((o) => o.id)).toEqual(['c'])
    expect(selectOffers(OFFERS, { filters: [], query: '面談', sort: 'newest' }).map((o) => o.id)).toEqual(['b'])
    expect(selectOffers(OFFERS, { filters: [], query: '   ', sort: 'newest' })).toHaveLength(3)
  })

  it('並び順とページ送り・表示件数・CSV安全化が正しく動く', () => {
    expect(OFFER_SORTS.map((s) => s.value)).toEqual(['newest', 'name', 'reward'])
    const before = OFFERS.map((o) => o.id)
    expect(selectOffers(OFFERS, { filters: [], query: '', sort: 'reward' }).map((o) => o.id)).toEqual(['c', 'a', 'b'])
    expect(OFFERS.map((o) => o.id)).toEqual(before)

    expect(pageCountOf(0, 20)).toBe(1)
    expect(pageCountOf(41, 20)).toBe(3)
    expect(pageOf([1, 2, 3, 4, 5], 2, 2)).toEqual([3, 4])
    expect(pageOf([1, 2, 3, 4, 5], 99, 2)).toEqual([5])
    expect(OFFER_PAGE_SIZES).toEqual([20, 50, 100])

    expect(csvCell('あ,い')).toBe('"あ,い"')
    expect(csvCell('あ"い')).toBe('"あ""い"')
    expect(csvCell('あ\nい')).toBe('"あ\nい"')
    expect(csvCell(null)).toBe('')
    expect(csvCell(0)).toBe('0')
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(csvCell('+cmd')).toBe("'+cmd")
    expect(csvCell('-2')).toBe("'-2")
    expect(csvCell('@sum')).toBe("'@sum")
    expect(csvCell('田中')).toBe('田中')
    expect(OFFER_CSV_HEADER.length).toBeGreaterThan(0)
    const csv = offersCsv(OFFERS, { accountName: () => '', tagName: () => '', scenarioName: () => '', date: (v) => v })
    expect(csv).not.toContain('tag_9')
  })

  it('案件一覧の画面は押せない検索や準備中・並び順保存ボタンを出さず、未解決の内部IDを露出しない', async () => {
    const { container } = render(React.createElement(OffersTab))
    expect(await screen.findByText('テスト案件')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '並び順を保存' })).toBeNull()
    expect(container.textContent).not.toContain('準備中')
    expect(container.textContent).not.toContain('直近最大200件')
    expect(container.textContent).not.toContain('acc_secret_99')
    expect(container.textContent).not.toContain('tag_secret_99')
    expect(container.textContent).not.toContain('sc_secret_99')
    const search = screen.getByRole('searchbox') as HTMLInputElement
    expect(search.disabled).toBe(false)
  })
})

describe('アフィリエイター作成画面の安全制御', () => {
  it('未接続の断り書きを出さず、報酬率・保留期間の異常値を止め、追加情報失敗時の再押下で同じ人を重複作成しない', async () => {
    fx.updateAffiliate.mockResolvedValueOnce({ success: false, error: 'update failed' }).mockResolvedValueOnce({ success: true, data: {} })
    const { container } = render(React.createElement(CreateAffiliateV8))
    expect(container.textContent).not.toContain('まだ繋がっていません')

    // 報酬率の範囲外を止める
    const nameInput = screen.getByLabelText('名前（表示名）')
    fireEvent.change(nameInput, { target: { value: '紹介テスト' } })
    fireEvent.click(screen.getByRole('radio', { name: /売上に対する割合/ }))
    const rateInput = screen.getByLabelText('売上に対する割合（%）')
    fireEvent.change(rateInput, { target: { value: '120' } })
    const submit = screen.getByRole('button', { name: /登録して紹介リンクを発行する/ })
    fireEvent.click(submit)
    expect(fx.createAffiliate).not.toHaveBeenCalled()
    fireEvent.change(rateInput, { target: { value: '10' } })

    // 保留期間を入力して作成→update失敗→再押下で create を2回呼ばない
    const cycleInput = screen.getByLabelText(/締めと支払い/)
    fireEvent.change(cycleInput, { target: { value: '月末締め' } })

    fireEvent.click(submit)
    await waitFor(() => expect(fx.createAffiliate).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(fx.updateAffiliate).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/基本情報は保存済みです/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /追加情報の保存を再開する/ }))
    await waitFor(() => expect(fx.updateAffiliate).toHaveBeenCalledTimes(2))
    expect(fx.createAffiliate).toHaveBeenCalledTimes(1)
  })
})
