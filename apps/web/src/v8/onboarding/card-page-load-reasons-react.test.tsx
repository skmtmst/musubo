// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import CardRegistrationPage from '@/app/hq/onboarding/card/page'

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
const calls = vi.hoisted(() => ({ pricing: { get: vi.fn() }, quote: { get: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { musuboOnboardingPricing: calls.pricing, individualQuotes: { customer: calls.quote } },
}))
vi.mock('@/v8/onboarding/card-registration', () => ({
  default: ({ quoteId }: { quoteId: string | null }) => <p>カード登録（試験の印）{quoteId}</p>,
}))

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

describe('カード登録を直接開いたとき', () => {
  it('利用条件がまだ無ければ、失敗ではなく理由とサポートへの道を出す', async () => {
    calls.pricing.get.mockRejectedValue(new ApiError(404, '利用条件が見つかりません'))
    await render(<CardRegistrationPage />)
    expect(host.textContent).toContain('利用条件がまだ登録されていません')
    expect(link('サポートに質問する')?.getAttribute('href')).toBe('/hq/support')
    expect(button('もう一度読み込む')).toBeUndefined()
    expect(host.textContent).not.toContain('カード登録（試験の印）')
  })

  it('見積もりから開いて見積もりが見つからなければ、受け取ったリンクから開き直す案内を出す', async () => {
    nav.query = '?quote=quote-gone'
    calls.quote.get.mockRejectedValue(new ApiError(404, 'お見積もりが見つかりません'))
    await render(<CardRegistrationPage />)
    expect(host.textContent).toContain('お見積もりが見つかりませんでした')
    expect(host.textContent).toContain('受け取った最新のお見積もりのリンク')
    expect(link('サポートに質問する')?.getAttribute('href')).toBe('/hq/support')
    expect(button('もう一度読み込む')).toBeUndefined()
    expect(calls.pricing.get).not.toHaveBeenCalled()
  })

  it.each(['', '?quote=quote-one'])('閲覧のみの人には統括の管理者へ頼む案内を出す（%s）', async (query) => {
    nav.query = query
    calls.pricing.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    calls.quote.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<CardRegistrationPage />)
    expectForbidden('統括の管理者に権限を頼んでください。')
  })

  it('混み合い(429)は待ち秒数を添えて再試行を残す', async () => {
    calls.pricing.get.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 30))
    await render(<CardRegistrationPage />)
    expect(host.textContent).toContain('30秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it('通信の失敗はページを読み込み直さず、その場で読み直せる', async () => {
    calls.pricing.get.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ success: true, data: {
      condition: {}, selection: null, consentedAt: '2026-12-01T00:00:00Z', status: 'pending', quoteId: null } })
    await render(<CardRegistrationPage />)
    expect(host.textContent).toContain('料金の確認状況を読み込めませんでした')
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.pricing.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('カード登録（試験の印）')
  })
  it('同じ画面のまま見積もりを替えたら、前の見積もりのカード登録を残さず読み込み中に戻す', async () => {
    nav.query = '?quote=quote-one'
    calls.quote.get.mockResolvedValueOnce({ success: true, data: { cardRegistrationAvailable: true } })
      .mockReturnValueOnce(new Promise(() => {}))
    await render(<CardRegistrationPage />)
    expect(host.textContent).toContain('カード登録（試験の印）quote-one')
    nav.query = '?quote=quote-two'
    await render(<CardRegistrationPage />)
    expect(calls.quote.get).toHaveBeenLastCalledWith('quote-two')
    expect(host.textContent).not.toContain('カード登録（試験の印）')
    expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  })

  it('同じ画面のまま見積もりを替えたら、前の見積もりの失敗を残さない', async () => {
    nav.query = '?quote=quote-one'
    calls.quote.get.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValueOnce(new Promise(() => {}))
    await render(<CardRegistrationPage />)
    expect(host.textContent).toContain('料金の確認状況を読み込めませんでした')
    nav.query = '?quote=quote-two'
    await render(<CardRegistrationPage />)
    expect(host.textContent).not.toContain('読み込めませんでした')
    expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  })
})
