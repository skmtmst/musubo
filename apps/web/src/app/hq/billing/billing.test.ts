// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingPlanView, BillingSummary } from '@/lib/hq-billing'
import HqBillingPage from './page'

const calls = vi.hoisted(() => ({ summary: vi.fn(), invoices: vi.fn(), checkout: vi.fn(), portal: vi.fn() }))
const navigation = vi.hoisted(() => ({ checkout: '' }))
const metrics = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api/helpers/hq-billing', () => ({ fetchHqBillingMetrics: metrics }))
vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const mocked = await (() => ({ api: { hqBilling: calls }, ApiError: class extends Error {} }))()
  return { ...actual, ...mocked }
})
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams({ checkout: navigation.checkout }), usePathname: () => '/hq/billing', useRouter: () => ({push: vi.fn()}) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => undefined, usePageCrumbs: () => undefined, usePageChrome: () => ({ title: null, fullWidth: false, crumbs: null }) }))

vi.mock('@/lib/staff-role', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/staff-role')>(),useStaffRole: () => 'owner'}))

const plans: BillingPlanView[] = [
  { key: 'light', name: 'ライト', monthlyYen: 9800, yearlyYen: 99000 },
  { key: 'standard', name: 'スタンダード', monthlyYen: 29800, yearlyYen: 303000 },
  { key: 'pro', name: 'プロ', monthlyYen: 59800, yearlyYen: 609000 },
].map((p) => ({ ...p, key: p.key as BillingPlanView['key'], description: '', cta: 'checkout', priceFromStripe: false, yearlyPriceFromStripe: false,
  monthlyImages: 50, maxStaff: 3, features: [], recommended: p.key === 'standard', available: true, yearlyAvailable: true, current: false }))
const summary: BillingSummary = {
  state: 'trialing', planKey: null, planInterval: null, planName: null, planStatus: 'trialing',
  trialEndsAt: null, trialEndsLabel: '10/12', trialDaysLeft: 25, trialMonthlyImages: 20,
  currentPeriodEndsAt: null, currentPeriodEndsLabel: null, canSend: true, canGenerate: true,
  blockedReason: null, dataRetentionDays: 90, stripeReady: true, portalAvailable: false, plans,
}
beforeEach(() => {
  vi.clearAllMocks()
  navigation.checkout = ''
  /*
   * この環境の happy-dom は localStorage を用意しない（document と window は
   * 入る）。ほかの画面試験と同じく、Map 仕掛けの最小の器を当てる。
   */
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    get length() { return store.size },
    key: (i: number) => [...store.keys()][i] ?? null,
  })
  localStorage.clear()
  localStorage.setItem('lh_staff_role', 'owner')
  calls.summary.mockResolvedValue({ success: true, data: summary })
  calls.invoices.mockResolvedValue({ success: true, data: [] })
  metrics.mockResolvedValue({ success: true, data: {
    period: { from: '2026-10-01', until: '2026-11-01' }, unavailable: {},
    thisMonthBilledYen: null, contractCount: 0, contractUnit: 'organization', activeAccountCount: 0,
    contractAccountCount: null, trialCount: 1, unpaidInvoiceCount: null, paymentFailureCount: null,
    nextBillingAt: null, source: 'stored_invoices', observedInvoiceCount: 0, lastSyncedAt: null,
  } })
  // 外部へ移動せず、送信した周期と申込みエラーからの復帰を確認する。
  calls.checkout.mockResolvedValue({ success: false, error: 'テスト用の申込み停止' })
})
afterEach(cleanup)

async function openPage() {
  render(createElement(HqBillingPage))
  return screen.findByRole('button', { name: /年払い/ })
}

async function openInterval() {
  render(createElement(HqBillingPage))
  const year = await screen.findByRole('button', { name: /年払い/ })
  const month = await screen.findByRole('button', { name: '月払い' })
  return { year, month }
}

/** 課金プランの構造と実際の切り替え。 */
describe('課金プランの実動作', () => {
  it('カード番号を画面で受け取らず、「相談する」の行き止まりを描画しない', async () => {
    await openPage()
    expect(document.body.querySelector('input[name*="card"], input[name*="cvc"], input[autocomplete="cc-number"]')).toBeNull()
    expect(document.body.textContent).not.toContain('相談する')
  })

  it('Checkout から戻ったら4秒待ち、保存済みの表示を使わずに読み直す', async () => {
    vi.useFakeTimers()
    navigation.checkout = 'success'
    try {
      render(createElement(HqBillingPage))
      await act(async () => {})
      expect(calls.summary).toHaveBeenCalledTimes(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(3999) })
      expect(calls.summary).toHaveBeenCalledTimes(1)
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(calls.summary).toHaveBeenCalledTimes(2)
      expect(calls.summary).toHaveBeenLastCalledWith({ cache: 'reload' })
    } finally { vi.useRealTimers() }
  })

  it('既定は月払い。年払いで3つの札・月あたり・年額に切り替わり、戻すと月額になる', async () => {
    const { year, month } = await openInterval()
    expect(year.getAttribute('aria-pressed')).toBe('false')
    for (const amount of ['¥9,800', '¥29,800', '¥59,800']) expect(screen.getByText(amount)).toBeTruthy()
    expect(screen.queryAllByText('約15% OFF')).toHaveLength(0)
    fireEvent.click(year)
    expect(year.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryAllByText('約15% OFF')).toHaveLength(3)
    for (const amount of ['¥8,250', '¥25,250', '¥50,750']) expect(screen.getByText(amount)).toBeTruthy()
    for (const amount of ['¥99,000', '¥303,000', '¥609,000']) expect(screen.getByText(`年額 ${amount}（税込）`)).toBeTruthy()
    fireEvent.click(month)
    expect(screen.getByText('¥9,800')).toBeTruthy()
    expect(screen.queryByText('年額 ¥99,000（税込）')).toBeNull()
    fireEvent.click(year)
    cleanup()
    expect((await openPage()).getAttribute('aria-pressed')).toBe('false')
  })

  it.each([['light', 0], ['standard', 1], ['pro', 2]] as const)('%s の年払いボタンはyearで申込み、月払いに戻すとmonthで申し込む', async (key, index) => {
    const { year, month } = await openInterval()
    fireEvent.click(year)
    fireEvent.click(screen.getAllByRole('button', { name: 'このプランにする' })[index])
    await waitFor(() => expect(calls.checkout).toHaveBeenLastCalledWith(key, 'year'))
    await screen.findByRole('alert')
    fireEvent.click(month)
    fireEvent.click(screen.getAllByRole('button', { name: 'このプランにする' })[index])
    await waitFor(() => expect(calls.checkout).toHaveBeenLastCalledWith(key, 'month'))
  })

  it('年のPrice未設定は該当ボタンだけ無効にし、月払いは止めない', async () => {
    calls.summary.mockResolvedValue({ success: true, data: { ...summary, plans: plans.map((p) => ({ ...p, yearlyAvailable: p.key !== 'light' })) } })
    const { year, month } = await openInterval()
    fireEvent.click(year)
    const buttons = screen.getAllByRole('button', { name: 'このプランにする' }) as HTMLButtonElement[]
    expect(buttons.map((b) => b.disabled)).toEqual([true, false, false])
    expect(screen.getByText('価格がまだ設定されていません')).toBeTruthy()
    fireEvent.click(buttons[0])
    expect(calls.checkout).not.toHaveBeenCalled()
    fireEvent.click(month)
    expect(buttons[0].disabled).toBe(false)
  })

  it('Stripe由来の年額を12で割り、端数を切り捨てる', async () => {
    calls.summary.mockResolvedValue({ success: true, data: { ...summary, plans: [{ ...plans[0], yearlyYen: 100001, yearlyPriceFromStripe: true }] } })
    const { year } = await openInterval()
    fireEvent.click(year)
    expect(screen.getByText('¥8,333')).toBeTruthy()
    expect(screen.getByText('年額 ¥100,001（税込）')).toBeTruthy()
    expect(document.querySelector('[data-price-source="stripe"]')).toBeTruthy()
  })
})

/** R607: Stripe取得済み価格と代替価格の案内を分ける。金額とプラン内容の確定度も分ける。 */
describe('Stripe価格の出所と仮表示の区別（R607）', () => {
  const plansWith = (flags: { month: boolean; year: boolean }) =>
    plans.map((p) => ({ ...p, priceFromStripe: flags.month, yearlyPriceFromStripe: flags.year }))
  const summaryWith = (list: BillingPlanView[]) => ({ ...summary, plans: list })

  it('月3プランともStripe取得済みなら「料金と内容は仮置き」と一律に出さない', async () => {
    calls.summary.mockResolvedValue({ success: true, data: summaryWith(plansWith({ month: true, year: true })) })
    await openPage()
    expect(screen.queryByText(/料金と内容は仮置きです/)).toBeNull()
    expect(document.querySelectorAll('[data-price-source="stripe"]')).toHaveLength(3)
    expect(screen.queryByText('仮の料金です')).toBeNull()
  })

  it('代替価格だけに「仮の料金です」と出し、注記も仮置きにする', async () => {
    calls.summary.mockResolvedValue({ success: true, data: summaryWith(plansWith({ month: false, year: false })) })
    await openPage()
    expect(screen.getAllByText('仮の料金です')).toHaveLength(3)
    expect(document.querySelectorAll('[data-price-source="fallback"]')).toHaveLength(3)
  })

  it('プランごとに出所が違う場合は一律注記にせず、代替の分だけ仮表示する', async () => {
    const mixed = plansWith({ month: true, year: true })
    mixed[1] = { ...mixed[1], priceFromStripe: false }
    calls.summary.mockResolvedValue({ success: true, data: summaryWith(mixed) })
    await openPage()
    expect(screen.getAllByText('仮の料金です')).toHaveLength(1)
    expect(screen.queryByText(/料金と内容は仮置きです/)).toBeNull()
    expect(document.querySelectorAll('[data-price-source="fallback"]')).toHaveLength(1)
  })

  it('注記は選んだ周期に追随する（月はStripe取得・年は代替）', async () => {
    calls.summary.mockResolvedValue({ success: true, data: summaryWith(plansWith({ month: true, year: false })) })
    const { year } = await openInterval()
    expect(screen.queryByText('仮の料金です')).toBeNull()
    expect(document.querySelectorAll('[data-price-source="stripe"]')).toHaveLength(3)
    fireEvent.click(year)
    expect(screen.getAllByText('仮の料金です')).toHaveLength(3)
    expect(document.querySelectorAll('[data-price-source="fallback"]')).toHaveLength(3)
  })

  it('注記は選んだ周期に追随する（月は代替・年はStripe取得）', async () => {
    calls.summary.mockResolvedValue({ success: true, data: summaryWith(plansWith({ month: false, year: true })) })
    const { year } = await openInterval()
    expect(screen.getAllByText('仮の料金です')).toHaveLength(3)
    fireEvent.click(year)
    expect(screen.queryByText('仮の料金です')).toBeNull()
    expect(document.querySelectorAll('[data-price-source="stripe"]')).toHaveLength(3)
  })
})

/** R118: 履歴だけの取得失敗は「まだ支払いはありません」に置き換えない。 */
describe('請求履歴の取得失敗（R118）', () => {
  it('履歴の通信失敗でも概要は出し、履歴欄だけ失敗表示にする', async () => {
    calls.invoices.mockRejectedValue(new Error('network'))
    await openPage()
    expect(screen.getByText('支払い履歴を読み込めませんでした')).toBeTruthy()
    expect(screen.queryByText(/まだ支払いはありません/)).toBeNull()
    // 概要（プラン）は出たまま。履歴の失敗で画面全体が失敗にならない。
    expect(screen.getByText('ライト')).toBeTruthy()
  })

  it('履歴の失敗応答（success: false）も0件にしない', async () => {
    calls.invoices.mockResolvedValue({ success: false, error: '履歴を取得できません' })
    await openPage()
    expect(screen.getByText('支払い履歴を読み込めませんでした')).toBeTruthy()
    expect(screen.queryByText(/まだ支払いはありません/)).toBeNull()
  })

  it('履歴欄の「もう一度読み込む」で復帰する', async () => {
    calls.invoices.mockRejectedValueOnce(new Error('network'))
    await openPage()
    expect(screen.getByText('支払い履歴を読み込めませんでした')).toBeTruthy()
    calls.invoices.mockResolvedValue({ success: true, data: [] })
    const history = screen.getByRole('heading', { name: '支払い履歴' }).closest('section')!
    fireEvent.click(within(history).getByRole('button', { name: 'もう一度読み込む' }))
    await screen.findByText(/まだ支払いはありません/)
    expect(screen.queryByText('支払い履歴を読み込めませんでした')).toBeNull()
  })

  it('履歴が本当に0件のときだけ「まだ支払いはありません」と出す', async () => {
    await openPage()
    expect(screen.getByText(/まだ支払いはありません/)).toBeTruthy()
    expect(screen.queryByText('支払い履歴を読み込めませんでした')).toBeNull()
  })
})
