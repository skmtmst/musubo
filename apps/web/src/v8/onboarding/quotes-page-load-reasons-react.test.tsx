// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import IndividualQuoteReviewPage from '@/app/hq/onboarding/quotes/page'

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
const calls = vi.hoisted(() => ({ quote: { get: vi.fn(), accept: vi.fn(), latest: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { individualQuotes: { customer: calls.quote }, hqSupport: { create: vi.fn() } },
}))
vi.mock('@/v8/onboarding/individual-quote-review', () => ({
  default: ({ quote }: { quote: { id: string } }) => <p>お見積もり（試験の印）{quote.id}</p>,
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

describe('お見積もりを直接開いたとき', () => {
  it('お見積もりの指定が無ければ、受け取ったリンクから開く案内と安全な戻り先を出す', async () => {
    await render(<IndividualQuoteReviewPage />)
    expect(host.textContent).toContain('開くお見積もりが指定されていません')
    expect(host.textContent).toContain('メールで受け取ったお見積もりのリンク')
    expect(link('利用料金の確認へ')?.getAttribute('href')).toBe('/hq/onboarding/pricing')
    expect(button('もう一度読み込む')).toBeUndefined()
    expect(calls.quote.get).not.toHaveBeenCalled()
  })

  it('見つからないお見積もりは、最新のリンクから開き直す案内にする', async () => {
    nav.query = '?id=quote-gone'
    calls.quote.get.mockRejectedValue(new ApiError(404, 'お見積もりが見つかりません'))
    await render(<IndividualQuoteReviewPage />)
    expect(host.textContent).toContain('お見積もりが見つかりませんでした')
    expect(link('サポートに質問する')?.getAttribute('href')).toBe('/hq/support')
    expect(button('もう一度読み込む')).toBeUndefined()
  })

  it('閲覧のみの人には統括の管理者へ頼む案内を出す', async () => {
    nav.query = '?id=quote-one'
    calls.quote.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<IndividualQuoteReviewPage />)
    expectForbidden('統括の管理者に権限を頼んでください。')
  })

  it('混み合い(429)は待ち秒数を添えて再試行を残す', async () => {
    nav.query = '?id=quote-one'
    calls.quote.get.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 30))
    await render(<IndividualQuoteReviewPage />)
    expect(host.textContent).toContain('30秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it('通信の失敗はページを読み込み直さず、その場で読み直せる', async () => {
    nav.query = '?id=quote-one'
    calls.quote.get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ success: true, data: { quote: { id: 'quote-one' } } })
    await render(<IndividualQuoteReviewPage />)
    expect(host.textContent).toContain('お見積もりを読み込めませんでした')
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.quote.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('お見積もり（試験の印）')
  })
  it('同じ画面のままお見積もりを替えたら、前のお見積もりの操作を残さず読み込み中に戻す', async () => {
    nav.query = '?id=quote-one'
    calls.quote.get.mockResolvedValueOnce({ success: true, data: { quote: { id: 'quote-one' } } })
      .mockReturnValueOnce(new Promise(() => {}))
    await render(<IndividualQuoteReviewPage />)
    expect(host.textContent).toContain('お見積もり（試験の印）quote-one')
    nav.query = '?id=quote-two'
    await render(<IndividualQuoteReviewPage />)
    expect(calls.quote.get).toHaveBeenLastCalledWith('quote-two')
    expect(host.textContent).not.toContain('お見積もり（試験の印）')
    expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  })

  it('同じ画面のままお見積もりを替えたら、前のお見積もりの失敗を残さない', async () => {
    nav.query = '?id=quote-one'
    calls.quote.get.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValueOnce(new Promise(() => {}))
    await render(<IndividualQuoteReviewPage />)
    expect(host.textContent).toContain('お見積もりを読み込めませんでした')
    nav.query = '?id=quote-two'
    await render(<IndividualQuoteReviewPage />)
    expect(host.textContent).not.toContain('読み込めませんでした')
    expect(host.querySelector('[data-list-state="loading"]')).not.toBeNull()
  })

  it('前のお見積もりの応答が後から届いても、今のお見積もりを上書きしない', async () => {
    let resolveOld: (value: unknown) => void = () => {}
    nav.query = '?id=quote-one'
    calls.quote.get.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce({ success: true, data: { quote: { id: 'quote-two' } } })
    await render(<IndividualQuoteReviewPage />)
    nav.query = '?id=quote-two'
    await render(<IndividualQuoteReviewPage />)
    await act(async () => { resolveOld({ success: true, data: { quote: { id: 'quote-one' } } }) })
    expect(host.textContent).toContain('お見積もり（試験の印）quote-two')
    expect(host.textContent).not.toContain('quote-one')
  })
})
