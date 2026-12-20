// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import { MusuboLineResumptionCompletePage } from './musubo-line-resumption-page'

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
const calls = vi.hoisted(() => ({ resumption: { get: vi.fn(), complete: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { musuboLineResumption: calls.resumption },
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/components/step-up-prompt', () => ({ default: () => null, isStepUpRequired: () => false }))
vi.mock('./line-resumption', () => ({
  LineResumptionComplete: () => <p>利用を再開しました（試験の印）</p>,
  LineResumptionConnectionRecovery: () => null,
  LineResumptionPaymentRecovery: () => null,
  LineResumptionHandover: () => null,
  LineResumptionReview: () => null,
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
const conflict = (code?: string, status = 409) => new ApiError(status, 'private-detail', code)

describe('利用再開の完了を直接開いたとき', () => {
  it('オーナー専用の結果は、管理者にオーナーへ頼む案内を出し、成功を推測しない', async () => {
    calls.resumption.complete.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboLineResumptionCompletePage />)
    expectForbidden('オーナーに権限を頼んでください。')
    expect(host.textContent).not.toContain('利用を再開しました')
    expect(calls.resumption.get).not.toHaveBeenCalled()
  })

  it('再開をまだ申し込んでいなければ、未再開として再開の手続きへ案内する', async () => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockResolvedValue({ success: true, data: {
      review: { kind: 'paid' }, consented: false, reconciliationPending: false } })
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain('利用の再開はまだ完了していません')
    expect(link('再開の手続きへ進む')?.getAttribute('href')).toBe('/hq/billing/resume')
    expect(host.textContent).not.toContain('利用を再開しました')
  })

  it('前のLINEの接続を直す必要があるときも、未再開として扱う', async () => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockRejectedValue(conflict('MUSUBO_RESUMPTION_LINE_RECONNECT'))
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain('利用の再開はまだ完了していません')
  })

  it('申し込み済みで決済の確定待ちなら確認中と示し、読み直して完了を確かめる', async () => {
    calls.resumption.complete.mockRejectedValueOnce(conflict())
      .mockResolvedValueOnce({ success: true, data: { kind: 'paid' } })
    calls.resumption.get.mockResolvedValue({ success: true, data: {
      review: { kind: 'paid' }, consented: true, reconciliationPending: true, payment: null } })
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain('お支払いとLINE接続を確認しています')
    expect(link('請求の画面へ')?.getAttribute('href')).toBe('/hq/billing')
    expect(link('お問い合わせ')?.getAttribute('href')).toBe('/hq/support')
    expect(calls.resumption.complete.mock.invocationCallOrder[0]).toBeLessThan(calls.resumption.get.mock.invocationCallOrder[0])
    expect(host.querySelectorAll('h1')).toHaveLength(1)
    expect(host.textContent).not.toContain('利用を再開しました')
    await act(async () => { button('状態を再確認する')!.click() })
    expect(calls.resumption.complete).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('利用を再開しました（試験の印）')
  })

  it('429は待ち秒数を添えて再試行を残し、401は権限や理由と取り違えない', async () => {
    calls.resumption.complete.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 30))
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain('混み合っています')
    expect(host.textContent).toContain('30秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
    act(() => root.unmount())
    root = createRoot(host)
    calls.resumption.complete.mockReset()
    calls.resumption.complete.mockRejectedValue(new ApiError(401))
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).not.toContain('権限がありません')
    expect(host.textContent).not.toContain('頼んでください')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it('両方の確認が409なら、確認中とも未再開とも断定せず再試行を出す', async () => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockRejectedValue(conflict())
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).not.toContain('お支払いとLINE接続を確認しています')
    expect(host.textContent).not.toContain('まだ完了していません')
    expect(host.textContent).not.toContain('利用を再開しました')
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.resumption.complete).toHaveBeenCalledTimes(2)
  })
  it('完了の結果が409のあと、再開の状態の読みが403なら、オーナーへ頼む1枚にする', async () => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboLineResumptionCompletePage />)
    expectForbidden('オーナーに権限を頼んでください。')
  })

  it('完了の結果が409のあと、再開の状態の読みが429なら、待ち秒数を添えて再試行を残す', async () => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 30))
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain('30秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it('完了の結果が409のあと、再開の状態が success:false なら、確認中とも未再開とも断定せず再試行を出す', async () => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockResolvedValue({ success: false, error: '再開の状態を確認できませんでした' })
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain('利用再開の結果を読み込めませんでした')
    expect(host.textContent).not.toContain('お支払いとLINE接続を確認しています')
    expect(host.textContent).not.toContain('まだ完了していません')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it('開発時の二重の読み込み（StrictMode）で、捨てた方の古い成功が後から届いても今の結果を上書きしない', async () => {
    let resolveOld: (value: unknown) => void = () => {}
    calls.resumption.complete.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
      .mockRejectedValueOnce(conflict())
    calls.resumption.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<React.StrictMode><MusuboLineResumptionCompletePage /></React.StrictMode>)
    expect(calls.resumption.complete).toHaveBeenCalledTimes(2)
    expectForbidden('オーナーに権限を頼んでください。')
    await act(async () => { resolveOld({ success: true, data: { kind: 'paid' } }) })
    expect(host.textContent).not.toContain('利用を再開しました')
    expectForbidden('オーナーに権限を頼んでください。')
  })

  it('画面を閉じたあとに届いた結果は使わない', async () => {
    let resolveLate: (value: unknown) => void = () => {}
    calls.resumption.complete.mockReturnValueOnce(new Promise((resolve) => { resolveLate = resolve }))
    await render(<MusuboLineResumptionCompletePage />)
    act(() => root.unmount())
    root = createRoot(host)
    calls.resumption.complete.mockReturnValueOnce(new Promise(() => {}))
    await render(<MusuboLineResumptionCompletePage />)
    await act(async () => { resolveLate({ success: true, data: { kind: 'paid' } }) })
    expect(host.textContent).not.toContain('利用を再開しました')
  })
})


describe('再開結果から安全に次へ進む', () => {
  it('対象外の409は利用中と断定せず、請求と問い合わせへ案内する', async () => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockRejectedValue(conflict())
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain('利用中など、再開の対象外になっている可能性があります')
    expect(link('請求の画面へ')?.getAttribute('href')).toBe('/hq/billing')
    expect(link('お問い合わせ')?.getAttribute('href')).toBe('/hq/support')
    expect(host.textContent).not.toContain('利用を再開しました')
  })
  it.each(['payment_required', 'payment_expired'])('決済未完了 %s は処理中と分け、請求へ案内する', async kind => {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockResolvedValue({ success: true, data: {
      reconciliationPending: true, payment: { kind, hostedInvoiceUrl: null } } })
    await render(<MusuboLineResumptionCompletePage />)
    expect(host.textContent).toContain(kind === 'payment_expired' ? 'お支払いの期限が切れています' : 'お支払いが完了していません')
    expect(link('請求の画面へ')?.getAttribute('href')).toBe('/hq/billing')
    expect(link('お問い合わせ')?.getAttribute('href')).toBe('/hq/support')
    expect(host.textContent).not.toContain('お支払いとLINE接続を確認しています')
  })
  it('取得失敗でも請求と問い合わせに進める', async () => {
    calls.resumption.complete.mockRejectedValue(new Error('private-detail'))
    await render(<MusuboLineResumptionCompletePage />)
    expect(link('請求の画面へ')?.getAttribute('href')).toBe('/hq/billing')
    expect(link('お問い合わせ')?.getAttribute('href')).toBe('/hq/support')
    expect(button('もう一度読み込む')).toBeDefined()
    expect(calls.resumption.get).not.toHaveBeenCalled()
  })
  it('処理中の再確認を同じ描画で二度押しても読み込みは1回だけ', async () => {
    calls.resumption.complete.mockRejectedValueOnce(conflict())
    calls.resumption.get.mockResolvedValue({ success: true, data: { reconciliationPending: true } })
    await render(<MusuboLineResumptionCompletePage />)
    calls.resumption.complete.mockReturnValue(new Promise(() => {}))
    const recheck = button('状態を再確認する')!
    await act(async () => { recheck.click(); recheck.click() })
    expect(calls.resumption.complete).toHaveBeenCalledTimes(2)
    expect(recheck.disabled).toBe(true)
  })
})


it.each(['error', 'conflict', 'payment_required', 'payment_expired'])('%s の再読込も二重押しで増えない', async state => {
  calls.resumption.complete.mockRejectedValue(state === 'conflict' ? conflict() : new Error('private-detail'))
  if (state.startsWith('payment_')) {
    calls.resumption.complete.mockRejectedValue(conflict())
    calls.resumption.get.mockResolvedValue({ success: true, data: { reconciliationPending: true, payment: { kind: state } } })
  } else calls.resumption.get.mockRejectedValue(conflict())
  await render(<MusuboLineResumptionCompletePage />)
  const retry = button('もう一度読み込む')!
  calls.resumption.complete.mockReturnValue(new Promise(() => {}))
  await act(async () => { retry.click(); retry.click() })
  expect(calls.resumption.complete).toHaveBeenCalledTimes(2)
  expect(retry.disabled).toBe(true)
})
