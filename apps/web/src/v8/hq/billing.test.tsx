// @vitest-environment happy-dom
/*
 * 統括の請求画面（src/v8/hq/billing.tsx）の動作検証。
 * 新料金の契約が無い統括には、昔の3プランではなく、いまの単価表を出す。申込（checkout）は呼ばない。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingPlanView, BillingSummary } from '@/lib/hq-billing'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const summary = vi.hoisted(() => vi.fn())
const invoices = vi.hoisted(() => vi.fn())
const checkout = vi.hoisted(() => vi.fn())
const portal = vi.hoisted(() => vi.fn())
const push = vi.hoisted(() => vi.fn())
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const metrics = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api/helpers/hq-billing', () => ({ fetchHqBillingMetrics: metrics }))

vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return { ...actual, api: { ...actual.api, hqBilling: { summary, invoices, checkout, portal } } }
})
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => role.value,
}))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/billing',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))

import HqBillingV8 from './billing'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const plan = (key: BillingPlanView['key'], name: string, current = false): BillingPlanView => ({
  key, name, description: `${name}の説明`, cta: 'checkout', monthlyYen: 9800, yearlyYen: 99000,
  priceFromStripe: true, yearlyPriceFromStripe: true, maxStaff: 3, features: ['LINE公式アカウント 1'],
  recommended: key === 'standard', available: true, yearlyAvailable: true, current,
})

const baseSummary = (over: Partial<BillingSummary>): BillingSummary => ({
  state: 'active', planKey: 'standard', planInterval: 'month', planName: 'スタンダード', planStatus: 'active',
  trialEndsAt: null, trialEndsLabel: null, trialDaysLeft: null, trialMonthlyImages: 0,
  currentPeriodEndsAt: '2026-11-01T00:00:00Z', currentPeriodEndsLabel: '11/1（日）', canSend: true, canGenerate: true,
  blockedReason: null, dataRetentionDays: 90, stripeReady: true, portalAvailable: true,
  plans: [plan('light', 'ライト'), plan('standard', 'スタンダード', true), plan('pro', 'プロ')],
  ...over,
})

let root: Root | null = null

const flush = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve() }) }
const render = async (data: BillingSummary, who: string | null = 'owner') => {
  role.value = who
  if (who === 'owner' || who === 'admin' || who === 'staff' || who === 'viewer') {
    rememberStaffIdentity({ id: `staff-${who}`, name: who, role: who, readOnly: who === 'viewer' })
  }
  summary.mockResolvedValue({ success: true, data })
  invoices.mockResolvedValue({ success: true, data: [] })
  portal.mockResolvedValue({ success: true, data: { url: 'https://billing.stripe.test/session' } })
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(<HqBillingV8 />) })
  await flush()
}
const guide = () => document.querySelector('[data-design="PriceGuide"]')!
const buttonByText = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined

beforeEach(() => {
  metrics.mockResolvedValue({ success: true, data: {
    thisMonthBilledYen: null, contractCount: 1, activeAccountCount: 5,
    trialCount: 0, unpaidInvoiceCount: null, nextBillingAt: null,
  } })
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  document.body.innerHTML = ''
  forgetStaffIdentity()
  vi.clearAllMocks()
})

describe('V8 統括の請求：契約の記録が無い統括', () => {
  it('集計の項目が届かなければ未取得を出し、欠けた数を文字列や0で表示しない', async () => {
    metrics.mockResolvedValue({ success: true, data: {} })
    await render(baseSummary({}))
    const band = document.querySelector('[data-template-region="stats"]')!
    expect(band.textContent).toContain('未取得')
    expect(band.textContent).not.toContain('undefined')
    expect(band.textContent).not.toContain('NaN')
    expect(band.textContent).not.toContain('0アカウント')
  })

  it('保存済み集計を表示し、実測0・未取得・統括単位の契約を区別する', async () => {
    metrics.mockResolvedValue({ success: true, data: {
      thisMonthBilledYen: 0, contractCount: 1, activeAccountCount: 5,
      trialCount: 0, unpaidInvoiceCount: 0, nextBillingAt: '2026-11-01T00:00:00+09:00',
    } })
    await render(baseSummary({}))
    const band = document.querySelector('[data-template-region="stats"]')!
    expect(band.textContent).toContain('¥0')
    expect(band.textContent).toContain('1契約')
    expect(band.textContent).toContain('稼働中 5アカウント')
    expect(band.textContent).toContain('0件')
    expect(band.textContent).toContain('11/01')
    expect(band.textContent).not.toContain('未取得')
  })

  it('集計だけ失敗しても料金を残し、再読込後は未取得を0にしない', async () => {
    metrics.mockRejectedValueOnce(new Error('offline'))
    await render(baseSummary({}))
    expect(guide().textContent).toContain('¥5,900')
    expect(document.body.textContent).toContain('読み込めませんでした')
    const retry = document.querySelector('[data-template-region="stats"] button') as HTMLButtonElement
    expect(retry).not.toBeNull()
    await act(async () => retry.click())
    await flush()
    expect(metrics).toHaveBeenCalledTimes(2)
    const band = document.querySelector('[data-template-region="stats"]')!
    expect(band.textContent).toContain('今月の請求は未取得')
    expect(band.textContent).toContain('請求の記録は未取得')
    expect(band.textContent).not.toContain('¥0')
  })

  it('閲覧のみには集計の管理者専用APIを呼ばず、料金の閲覧は維持する', async () => {
    await render(baseSummary({}), 'viewer')
    expect(metrics).not.toHaveBeenCalled()
    expect(guide().textContent).toContain('¥5,900')
    expect(document.querySelector('[data-template-region="stats"]')).toBeNull()
  })

  it.each<[string, Partial<BillingSummary>]>([
    ['課金の対象外', { state: 'exempt', planStatus: 'exempt', planKey: null, planName: null, planInterval: null, portalAvailable: false }],
    ['昔の契約', {}],
    ['無料期間', { state: 'trialing', planStatus: 'trialing', planKey: null, planName: null, planInterval: null, portalAvailable: false }],
  ])('%s：昔の3プランを出さず、いまの単価だけを出す', async (_name, over) => {
    await render(baseSummary(over))
    const text = guide().textContent ?? ''
    for (const value of ['¥5,900', '¥7,900', '¥6,900', '¥5,500', '¥1,100', '¥3,300', '3,000人', '15,000人', '50,000人', '個別にお見積もり']) expect(text).toContain(value)
    for (const old of ['ライト', 'プロの説明', '¥99,000', '¥9,800／', 'このプランにする', 'このプランに変更する', 'いまのプラン（']) expect(document.body.textContent).not.toContain(old)
    expect(document.querySelector('[data-design="Interval"]')).toBeNull()
  })

  it('課金の対象外：料金がかからないことを伝え、押す所を出さない', async () => {
    await render(baseSummary({ state: 'exempt', planStatus: 'exempt', planKey: 'standard', planName: 'スタンダード', portalAvailable: false }))
    expect(document.body.textContent).toContain('課金の対象外です。この統括は運営用のため、料金はかかりません。')
    expect(document.body.textContent).not.toContain('スタンダード')
    expect(buttonByText('支払い方法を管理')).toBeUndefined()
    expect(buttonByText('お問い合わせ')).toBeUndefined()
  })

  it.each(['owner', 'admin'])('昔の契約中：%sは支払い方法の管理を開ける。申込は呼ばない', async (who) => {
    await render(baseSummary({}), who)
    expect(document.body.textContent).toContain('いまのプラン：スタンダード（月払い ¥9,800）・次回の更新日 11/1（日）')
    await act(async () => { buttonByText('支払い方法を管理')!.click() })
    await flush()
    expect(portal).toHaveBeenCalledTimes(1)
    expect(checkout).not.toHaveBeenCalled()
  })

  it.each(['trialing', 'trial_expired', 'canceled'] as const)('契約が無い統括（%s）は、お問い合わせへ進める', async (state) => {
    await render(baseSummary({ state, planKey: null, planName: null, planInterval: null, portalAvailable: false }))
    expect(document.body.textContent).not.toContain('プランを選ぶ')
    await act(async () => { buttonByText('お問い合わせ')!.click() })
    expect(push).toHaveBeenCalledWith('/hq/support')
    expect(checkout).not.toHaveBeenCalled()
  })
})

it.each(['owner', 'admin'])('新料金は%sでも同じ支払い管理とLINE追加を出す', async who => {
  await render(baseSummary({ newPricing: {
    status:'trialing', billingInterval:'month', activeLines:[{id:'line-1', name:'見本LINE'}],
    trialLastFreeDate:'2026-12-08', firstChargeDate:'2026-12-09', quoteId:null,
    estimatedPrice:null, contractedCore:null,
  }}), who)
  expect(document.querySelector('a[href="/hq/billing/line-addition"]')).not.toBeNull()
  expect(buttonByText('カード情報を確認・変更 →')?.disabled).toBe(false)
  expect(buttonByText('このプランにする')).toBeUndefined()
  expect(checkout).not.toHaveBeenCalled()
})

it('新料金の利用終了後はオーナーには再開リンクを出し、管理者には灰色ボタンとオーナー限定の理由を出す', async () => {
  const ended = baseSummary({
    newPricing: {
      status: 'ended', billingInterval: 'month', activeLines: [],
      trialLastFreeDate: null, firstChargeDate: null, quoteId: null,
      estimatedPrice: null, contractedCore: null,
    },
  })

  await render(ended, 'owner')
  const ownerLink = document.querySelector('a[href="/hq/billing/resume"]')
  expect(ownerLink?.textContent?.trim()).toBe('LINEの利用を再開する')
  await act(async () => { root?.unmount() })
  root = null
  document.body.innerHTML = ''

  await render(ended, 'admin')
  expect(document.querySelector('a[href="/hq/billing/resume"]')).toBeNull()
  const adminBtn = buttonByText('LINEの利用を再開する')
  expect(adminBtn).toBeDefined()
  expect(adminBtn?.getAttribute('aria-disabled')).toBe('true')
  expect(adminBtn?.hasAttribute('data-permission-locked')).toBe(true)
  await act(async () => {
    adminBtn!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    adminBtn!.focus()
  })
  const tip = document.querySelector('[role="tooltip"]')
  expect(tip?.textContent).toBe('この操作はオーナーだけができます。')
})
