// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
  maxStaff: 3, features: [], recommended: p.key === 'standard', available: true, yearlyAvailable: true, current: false }))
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
  return screen.findByRole('heading', { name: '料金' })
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
      expect(calls.summary).toHaveBeenLastCalledWith({ cache: 'reload' }, 'billing')
    } finally { vi.useRealTimers() }
  })

  it('APIが昔の3プランを返しても、名前・金額・申込の口を出さず、いまの単価を出す', async () => {
    await openPage()
    for (const old of ['ライト', 'スタンダード', 'プロ', '¥9,800', '¥29,800', '¥59,800', '仮の料金です']) expect(screen.queryByText(old)).toBeNull()
    expect(screen.queryByRole('button', { name: /年払い|このプラン/ })).toBeNull()
    for (const amount of ['¥5,900', '¥7,900', '¥6,900', '¥5,500', '¥1,100', '¥3,300']) expect(screen.getByText(amount)).toBeTruthy()
    expect(calls.checkout).not.toHaveBeenCalled()
  })
})

/** R118: 履歴だけの取得失敗は「まだ支払いはありません」に置き換えない。 */
describe('請求履歴の取得失敗（R118）', () => {
  it('履歴の通信失敗でも概要は出し、履歴欄だけ失敗表示にする', async () => {
    calls.invoices.mockRejectedValue(new Error('network'))
    await openPage()
    expect(screen.getByText('支払い履歴を読み込めませんでした')).toBeTruthy()
    expect(screen.queryByText(/まだ支払いはありません/)).toBeNull()
    // 料金は出たまま。履歴の失敗で画面全体が失敗にならない。
    expect(screen.getByText('¥5,900')).toBeTruthy()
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
