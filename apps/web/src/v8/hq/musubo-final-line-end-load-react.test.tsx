// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import MusuboFinalLineEndPage from './musubo-final-line-end-page'

/*
 * 統括の料金まわりの読み込み失敗。どの失敗も「表示できませんでした＋もう一度」に
 * 畳むと、権限不足・対象外・設定不足の人が押しても直らない再試行を繰り返す。
 * 理由と次の行動を言い分け、理由が不明な失敗にも再試行を残す。成功の表示は推測で出さない。
 */
const nav = vi.hoisted(() => {
  const state = { query: '', push: vi.fn(), replace: vi.fn() }
  // 本物の router と同じく、描くたびに同じものを返す（依存に入れても読み直しが続かない）。
  return { ...state, router: { push: (...args: unknown[]) => state.push(...args), replace: (...args: unknown[]) => state.replace(...args) } }
})
const calls = vi.hoisted(() => ({ finalLineEnd: { get: vi.fn(), change: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { musuboFinalLineEnd: calls.finalLineEnd },
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/components/step-up-prompt', () => ({ default: () => null, isStepUpRequired: () => false }))
vi.mock('./last-line-end', () => ({ default: () => <p>利用終了の画面（試験の印）</p> }))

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

describe('最後のLINEの利用終了を開いたとき', () => {
  it('オーナー専用の状態は、管理者にオーナーへ頼む案内を出す', async () => {
    calls.finalLineEnd.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboFinalLineEndPage />)
    expectForbidden('オーナーに権限を頼んでください。')
    expect(host.textContent).not.toContain('利用終了の画面（試験の印）')
  })

  it('429は待ち秒数を添えて再試行を残し、401は権限や理由と取り違えない', async () => {
    calls.finalLineEnd.get.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 30))
    await render(<MusuboFinalLineEndPage />)
    expect(host.textContent).toContain('混み合っています')
    expect(host.textContent).toContain('30秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
    act(() => root.unmount())
    root = createRoot(host)
    calls.finalLineEnd.get.mockReset()
    calls.finalLineEnd.get.mockRejectedValue(new ApiError(401))
    await render(<MusuboFinalLineEndPage />)
    expect(host.textContent).not.toContain('権限がありません')
    expect(host.textContent).not.toContain('頼んでください')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it('codeなしの409は再試行と請求・問い合わせへの案内を出す', async () => {
    calls.finalLineEnd.get.mockRejectedValue(new ApiError(409, 'private-detail'))
    await render(<MusuboFinalLineEndPage />)
    expect(host.textContent).toContain('最後のLINEの利用状態を確認できないため、利用終了の手続きを進められません。')
    expect(host.textContent).toContain('請求の画面で契約の状態を確かめてください。')
    expect(host.querySelector('a[href="/hq/billing"]')?.textContent).toBe('請求の画面を開く')
    expect(host.querySelector('a[href="/hq/support"]')?.textContent).toBe('サポートに質問する')
    expect(button('もう一度読み込む')).toBeDefined()
    expect(host.textContent).not.toContain('利用終了の画面（試験の印）')
    expect(host.textContent).not.toContain('private-detail')
    expect(calls.finalLineEnd.change).not.toHaveBeenCalled()
    expect(calls.finalLineEnd.get).toHaveBeenCalledTimes(1)
    calls.finalLineEnd.get.mockResolvedValueOnce({ success: true, data: {
      lineName: '店舗', billingState: 'active', interval: 'month', phase: 'active', scheduledEndAt: null,
      unpaidInvoiceYen: 0, firstChargeDate: null, nextMonthlyChargeDate: null, nextAnnualRenewalDate: null } })
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.finalLineEnd.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('利用終了の画面（試験の印）')
    expect(host.querySelector('a[href="/hq/support"]')).toBeNull()
    expect(calls.finalLineEnd.change).not.toHaveBeenCalled()
  })

  it.each(['CONFLICT', 'UNKNOWN_REASON'])('未知のcode付き409（%s）は通常のエラーとして再試行でき、請求案内を出さない', async (code) => {
    calls.finalLineEnd.get.mockRejectedValue(new ApiError(409, 'private-detail', code))
    await render(<MusuboFinalLineEndPage />)
    expect(host.textContent).toContain('利用終了の状態を読み込めませんでした')
    expect(button('もう一度読み込む')).toBeDefined()
    expect(host.querySelector('a[href="/hq/billing"]')).toBeNull()
    expect(host.querySelector('a[href="/hq/support"]')).toBeNull()
    expect(host.textContent).not.toContain('private-detail')
    expect(host.textContent).not.toContain('利用終了の画面（試験の印）')
    expect(calls.finalLineEnd.change).not.toHaveBeenCalled()
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.finalLineEnd.get).toHaveBeenCalledTimes(2)
  })

  it('通信の失敗はページを読み込み直さず、その場で読み直せる', async () => {
    calls.finalLineEnd.get.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ success: true, data: {
      lineName: '店舗', billingState: 'active', interval: 'month', phase: 'active', scheduledEndAt: null,
      unpaidInvoiceYen: 0, firstChargeDate: null, nextMonthlyChargeDate: null, nextAnnualRenewalDate: null } })
    await render(<MusuboFinalLineEndPage />)
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.finalLineEnd.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('利用終了の画面（試験の印）')
  })
})
