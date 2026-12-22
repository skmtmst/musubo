// @vitest-environment happy-dom
import { chooseFavoriteFilter } from '@/test-utils/favorite-filters'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import AnalyticsV8 from './analytics'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { flushListUrlState } from '@/components/shared/list-url-state'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/analytics', useSearchParams: () => new URLSearchParams(`tab=${net.tab}`) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', loading: false, accounts: [] }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))

const net = vi.hoisted(() => ({ tab: 'url-clicks', overview: vi.fn(), friends: vi.fn(), reactions: vi.fn(), routes: vi.fn(), usage: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      featureSettings: { ...actual.api.featureSettings, visibility: async () => ({ success: true, data: { features: {} } }) },
      analytics: {
        ...actual.api.analytics,
        urlClicksOverview: net.overview,
        friendsOverview: net.friends,
        reactionsOverview: net.reactions,
        routesOverview: net.routes,
        usageOverview: net.usage,
      },
    },
  }
})
const metric = (value: number) => ({ value, state: 'available', reason: null })
const metrics = (keys: string[]) => Object.fromEntries(keys.map(key => [key, metric(1)]))
const envelope = (data: object) => ({ success: true, data: { period: { from: '2026-09-22', to: '2026-10-21' }, dataCutoffAt: '2026-10-21T00:00:00Z', data } })
const link = (name: string, isActive: boolean) => ({ trackedLinkId: name, name, originalUrl: `https://example.test/${name}`, isActive, clicks: metric(3), knownClickPeople: metric(2), deliveredPeople: metric(20), clickRate: metric(10), usageLocations: ['一斉配信'] })
beforeEach(() => {
  net.tab = 'url-clicks'
  verifiedStaffRole('owner')
  flushListUrlState()
  window.history.replaceState(null, '', '/')
  window.dispatchEvent(new PopStateEvent('popstate'))
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); vi.setSystemTime(new Date('2026-10-21T03:00:00Z'))
  net.overview.mockReset().mockResolvedValue({ success: true, data: { period: { from: '2026-09-22', to: '2026-10-21' }, dataCutoffAt: null, data: { stateReason: null, hasMore: false, clickRateDefinition: '中継URL', links: [link('リンクA', true), link('リンクB', false)] } } })
  net.friends.mockReset().mockResolvedValue(envelope({ state: 'available', stateReason: null, metrics: metrics(['added', 'removed', 'net', 'currentFriends', 'firstTime', 'returning']), days: [], campaigns: [], historyAvailableFrom: null }))
  net.reactions.mockReset().mockResolvedValue(envelope({ metrics: metrics(['sent', 'delivered', 'opened', 'lineClicked', 'trackedClicks', 'unavailableCampaigns']), campaigns: [], campaignsTruncation: { limit: 50, broadcast: false, scenario: false }, trackedClickHours: [], clickDefinition: '' }))
  net.routes.mockReset().mockResolvedValue(envelope({ routes: [], attributionModel: 'first_touch', attributionLabel: '初回', searchConsoleHref: null }))
  net.usage.mockReset().mockResolvedValue(envelope({ state: 'available', stateReason: null, checkedAt: '2026-10-21', summary: metrics(['unusedItems', 'brokenReferences', 'automaticRuns', 'manualSends', 'estimatedHoursSaved']), categories: [], features: [] }))
})
afterEach(() => { cleanup(); verifiedStaffRole(null); vi.restoreAllMocks(); vi.useRealTimers(); window.history.replaceState(null, '', '/') })

it('共通ツールバーで検索・状態・指定期間を維持し、同じ対象をCSVへ出す', async () => {
  let csv: Blob | undefined
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { csv = blob as Blob; return 'blob:csv' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  let view!: ReturnType<typeof render>
  await act(async () => { view = render(<AnalyticsV8 />) })
  expect(screen.getByText('リンクA')).toBeTruthy()
  expect(view.container.querySelector('[data-toolbar-search] #url-click-search')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'CSVで書き出す' }).closest('[data-page-heading-actions]')).toBeTruthy()
  // 検索の300msは実時間の負荷に任せず、最後の入力からの境界を検証する。
  const initialReads = net.overview.mock.calls.length
  fireEvent.change(screen.getByRole('searchbox', { name: 'URL・配信名・リンク名で探す' }), { target: { value: 'リ' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(299) })
  expect(net.overview).toHaveBeenCalledTimes(initialReads)
  fireEvent.change(screen.getByRole('searchbox', { name: 'URL・配信名・リンク名で探す' }), { target: { value: 'リンク' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(299) })
  expect(net.overview).toHaveBeenCalledTimes(initialReads)
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(net.overview).toHaveBeenCalledTimes(initialReads + 1)
  expect(net.overview).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ query: 'リンク' }))
  await chooseFavoriteFilter('計測中')
  expect(screen.getByRole('button', { name: 'よく使う絞り込み：計測中' }).textContent).toContain('計測中')
  fireEvent.click(screen.getByRole('button', { name: '過去7日' }))
  fireEvent.click(screen.getByRole('button', { name: '期間を指定' }))
  fireEvent.click(screen.getByRole('button', { name: '期間の始まり' }))
  fireEvent.click(screen.getByRole('button', { name: /2026年10月14日/ }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '確定' })) })
  fireEvent.click(screen.getByRole('button', { name: '期間の終わり' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /2026年10月15日/ })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '確定' })) })
  expect(net.overview).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ from: '2026-10-14', to: '2026-10-15', query: 'リンク', limit: 200 }))
  expect(screen.getByText('リンクA')).toBeTruthy()
  expect(screen.queryByText('リンクB')).toBeNull()
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('リンク')
  expect(screen.getByRole('button', { name: '期間を指定' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'CSVで書き出す' }))
  const body = await csv!.text()
  expect(body).toContain('リンクA')
  expect(body).not.toContain('リンクB')
})

it('未取得と取得失敗のときはCSVを実行できず、期間の入口は残る', async () => {
  net.overview.mockResolvedValue({ success: false, error: '読取失敗' })
  render(<AnalyticsV8 />)
  expect(screen.getByRole('button', { name: 'CSVで書き出す' }).hasAttribute('disabled')).toBe(true)
  await act(async () => { await net.overview.mock.results[0].value })
  expect(screen.getByText('読取失敗')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'CSVで書き出す' })).toBeNull()
  expect(screen.getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '期間を指定' })).toBeTruthy()
})

it('11件以上では共通のページ送りで次ページへ移動できる', async () => {
  const many = Array.from({ length: 12 }, (_, index) => link(`リンク${index + 1}`, true))
  net.overview.mockResolvedValue({ success: true, data: { period: { from: '2026-09-22', to: '2026-10-21' }, dataCutoffAt: null, data: { stateReason: null, hasMore: false, clickRateDefinition: '中継URL', links: many } } })
  await act(async () => { render(<AnalyticsV8 />) })
  const nav = screen.getByRole('navigation', { name: 'ページ送り' })
  expect(screen.getByText('リンク1')).toBeTruthy()
  expect(screen.queryByText('リンク11')).toBeNull()
  fireEvent.click(within(nav).getByRole('button', { name: '次のページ' }))
  expect(screen.getByText('リンク11')).toBeTruthy()
  expect(screen.queryByText('リンク1')).toBeNull()
})

it('429の取得失敗では混み合いの案内を表示する', async () => {
  net.overview.mockRejectedValueOnce(new ApiError(429, 'rate limited', 'RATE_LIMITED', { retryAfterSeconds: 30 }))
  await act(async () => { render(<AnalyticsV8 />) })
  expect(screen.getByText(/30秒ほど待ってから/)).toBeTruthy()
})

it('指定期間の日付を押して即時再読込が始まっても暦を閉じずキャンセルでき、片方を空にした間は2つの日付がそろうまで読まない', async () => {
  await act(async () => { render(<AnalyticsV8 />) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '期間を指定' })) })
  fireEvent.click(screen.getByRole('button', { name: '期間の始まり' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /2026年9月25日/ })) })
  expect(screen.getByRole('dialog', { name: '日付を選ぶ' })).toBeTruthy()
  expect(net.overview).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ from: '2026-09-25', to: '2026-10-21' }))

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'キャンセル' })) })
  expect(screen.queryByRole('dialog', { name: '日付を選ぶ' })).toBeNull()
  expect(net.overview).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ from: '2026-09-22', to: '2026-10-21' }))

  const callsBeforeClear = net.overview.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: '期間の始まり' }))
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: '日付を選ぶ' })).getByRole('button', { name: '消す' })) })
  expect(net.overview).toHaveBeenCalledTimes(callsBeforeClear)

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /2026年9月20日/ })) })
  expect(net.overview).toHaveBeenCalledTimes(callsBeforeClear + 1)
  expect(net.overview).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ from: '2026-09-20', to: '2026-10-21' }))
})

it.each([
  ['friends', () => net.friends],
  ['reactions', () => net.reactions],
  ['routes', () => net.routes],
  ['usage', () => net.usage],
] as const)('%s：指定期間の日付を押して再読込中になってもツールバーと暦を維持する', async (tab, getMock) => {
  net.tab = tab
  const apiMock = getMock()
  let view!: ReturnType<typeof render>
  await act(async () => { view = render(<AnalyticsV8 />) })
  expect(view.container.querySelector('[data-template-region="stats"]')).not.toBeNull()

  let resolveReload!: (value: unknown) => void
  apiMock.mockImplementationOnce(() => new Promise((resolve) => { resolveReload = resolve }))

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '期間を指定' })) })
  fireEvent.click(screen.getByRole('button', { name: '期間の始まり' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /2026年9月25日/ })) })

  expect(view.container.querySelector('[data-template-region="stats"]')).toBeNull()
  expect(screen.getByRole('dialog', { name: '日付を選ぶ' })).toBeTruthy()
  expect(apiMock).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ from: '2026-09-25', to: '2026-10-21' }))

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'キャンセル' })) })
  expect(screen.queryByRole('dialog', { name: '日付を選ぶ' })).toBeNull()
  expect(apiMock).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ from: '2026-09-22', to: '2026-10-21' }))
  resolveReload(await apiMock.mock.results[0]!.value)
})
