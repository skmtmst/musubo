// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_MUSUBO_PRICE_SCHEDULE } from '@line-crm/shared'
import { ApiError } from '@/lib/api/transport/errors'
import MusuboOnboardingPricingPage from '@/app/hq/onboarding/pricing/page'
import type { MusuboOnboardingPricingState } from '@/lib/api/features/musubo-onboarding-pricing'

/*
 * 統括の料金まわりの読み込み失敗。どの失敗も「表示できませんでした＋もう一度」に
 * 畳むと、権限不足・対象外・設定不足の人が押しても直らない再試行を繰り返す。
 * 理由と次の行動を言い分け、通信の失敗だけ再試行を残す。成功の表示は推測で出さない。
 */
const nav = vi.hoisted(() => {
  const state = { query: '', push: vi.fn(), replace: vi.fn() }
  // 本物の router と同じく、描くたびに同じものを返す（依存に入れても読み直しが続かない）。
  return { ...state, router: { push: (...args: unknown[]) => state.push(...args), replace: (...args: unknown[]) => state.replace(...args) } }
})
const calls = vi.hoisted(() => ({ pricing: { get: vi.fn(), accept: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { musuboOnboardingPricing: calls.pricing },
}))
vi.mock('@/lib/staff-role', () => ({ useStaffIdentityLoad: () => ({ identity: { id: 'owner', tenantId: 'tenant' }, failed: false, retry: vi.fn() }) }))
vi.mock('@/v8/onboarding/pricing-quote-flow', () => ({ default: () => <p>料金の選択（試験の印）</p> }))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.resetAllMocks()
  nav.query = ''
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find(element => element.textContent?.includes(label))
const link = (label: string) =>
  Array.from(host.querySelectorAll('a')).find(element => element.textContent?.includes(label))
async function render(node: React.ReactNode) {
  await act(async () => { root.render(node) })
}

/** 403 は固定の題と、頼む先の1行だけ。再試行は出さず、API の理由文も出さない。 */
function expectForbidden(request: string) {
  const box = host.querySelector('[data-target-missing="forbidden"]')
  expect(box).not.toBeNull()
  expect(box!.textContent).toBe('この画面を見る権限がありません' + request)
  expect(button('もう一度読み込む')).toBeUndefined()
  expect(host.textContent).not.toContain('サーバーの理由文')
}

describe('利用料金の選択を開いたとき', () => {
  it('利用条件がまだ無ければ、失敗ではなく理由とサポートへの道を出す', async () => {
    calls.pricing.get.mockRejectedValue(new ApiError(404, '利用条件が見つかりません'))
    await render(<MusuboOnboardingPricingPage />)
    expect(host.textContent).toContain('利用条件がまだ登録されていません')
    expect(link('サポートに質問する')?.getAttribute('href')).toBe('/hq/support')
    expect(button('もう一度読み込む')).toBeUndefined()
  })

  it('閲覧のみの人には統括の管理者へ頼む案内を出す', async () => {
    calls.pricing.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboOnboardingPricingPage />)
    expectForbidden('統括の管理者に権限を頼んでください。')
  })

  it('429は待ち秒数を添えて再試行を残し、401は権限や理由と取り違えない', async () => {
    calls.pricing.get.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 30))
    await render(<MusuboOnboardingPricingPage />)
    expect(host.textContent).toContain('混み合っています')
    expect(host.textContent).toContain('30秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
    act(() => root.unmount())
    root = createRoot(host)
    calls.pricing.get.mockReset()
    calls.pricing.get.mockRejectedValue(new ApiError(401))
    await render(<MusuboOnboardingPricingPage />)
    expect(host.textContent).not.toContain('権限がありません')
    expect(host.textContent).not.toContain('頼んでください')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it('通信の失敗はページを読み込み直さず、その場で読み直せる', async () => {
    calls.pricing.get.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ success: true, data: {
      condition: { name: '通常条件', trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE, discountEndsOn: null }, selection: null, consentedAt: null, status: 'awaiting_first_line', quoteId: null } satisfies MusuboOnboardingPricingState })
    await render(<MusuboOnboardingPricingPage />)
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.pricing.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('料金の選択（試験の印）')
  })
  it('お見積もりが出ている時は、見積もりの画面へ移る間も読み込み中のままにし、失敗を出さない', async () => {
    calls.pricing.get.mockResolvedValue({ success: true, data: {
      condition: { name: '通常条件', trialPeriod: { unit: 'days', value: 30 }, lineBasicDiscountPercent: 0, schedule: DEFAULT_MUSUBO_PRICE_SCHEDULE, discountEndsOn: null }, selection: null, consentedAt: null, status: 'awaiting_first_line', quoteId: 'quote-one' } satisfies MusuboOnboardingPricingState })
    await render(<MusuboOnboardingPricingPage />)
    expect(nav.replace).toHaveBeenCalledWith('/hq/onboarding/quotes?id=quote-one')
    expect(host.textContent).not.toContain('読み込めませんでした')
    expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  })
})
