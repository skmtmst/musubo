// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import { MusuboLineResumptionCardPage, MusuboLineResumptionReviewPage } from './musubo-line-resumption-page'

const nav = vi.hoisted(() => {
  const state = { query: '', push: vi.fn(), replace: vi.fn() }
  return { ...state, router: { push: (...args: unknown[]) => state.push(...args), replace: (...args: unknown[]) => state.replace(...args) } }
})
const calls = vi.hoisted(() => ({
  resumption: { get: vi.fn(), accept: vi.fn(), connect: vi.fn(), complete: vi.fn() },
  hqBilling: { cardStatus: vi.fn(), cardSetup: vi.fn(), invoices: vi.fn() },
}))
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { musuboLineResumption: calls.resumption, hqBilling: calls.hqBilling },
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/components/step-up-prompt', () => ({ default: () => null, isStepUpRequired: () => false }))
vi.mock('./line-resumption', () => ({
  LineResumptionReview: () => <p>再開料金の確認（試験の印）</p>,
  LineResumptionHandover: () => <p>再開のカード確認（試験の印）</p>,
  LineResumptionComplete: () => null,
  LineResumptionConnectionRecovery: () => <p>接続情報の更新（試験の印）</p>,
  LineResumptionPaymentRecovery: () => null,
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
async function render(node: React.ReactNode) {
  await act(async () => { root.render(node) })
}

function expectOwnerForbidden() {
  const box = host.querySelector('[data-target-missing="forbidden"]')
  expect(box).not.toBeNull()
  expect(box!.textContent).toBe('この画面を見る権限がありませんオーナーに権限を頼んでください。')
  expect(button('もう一度読み込む')).toBeUndefined()
  expect(host.textContent).not.toContain('サーバーの理由文')
  expect(host.textContent).not.toContain('件数は分かりません')
}

describe('LINEの利用再開（料金確認・カード確認）の読み込み失敗', () => {
  it('管理者が /hq/billing/resume を開いて403になると、再試行ではなくオーナーへ頼む案内を出す', async () => {
    calls.resumption.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboLineResumptionReviewPage />)
    expectOwnerForbidden()
    expect(host.textContent).not.toContain('再開料金の確認（試験の印）')
  })

  it('管理者が /hq/billing/resume/card を開いて403になると、再試行ではなくオーナーへ頼む案内を出す', async () => {
    calls.resumption.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboLineResumptionCardPage />)
    expectOwnerForbidden()
    expect(host.textContent).not.toContain('再開のカード確認（試験の印）')
  })

  it('codeなしの409は請求画面とサポートへの案内を出し、その場で再試行できる', async () => {
    calls.resumption.get.mockRejectedValueOnce(new ApiError(409, 'private-detail'))
      .mockResolvedValueOnce({
        success: true,
        data: { review: { kind: 'paid_expired' }, consented: false, reconciliationPending: false, payment: null },
      })
    await render(<MusuboLineResumptionReviewPage />)
    expect(host.textContent).toContain('利用再開の手続きを進められません')
    expect(host.textContent).toContain('請求の画面で契約の状態を確かめてください。')
    expect(host.querySelector('a[href="/hq/billing"]')?.textContent).toBe('請求の画面を開く')
    expect(host.querySelector('a[href="/hq/support"]')?.textContent).toBe('サポートに質問する')
    expect(host.textContent).not.toContain('private-detail')
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.resumption.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('再開料金の確認（試験の印）')
  })

  it('通信の失敗と429で件数不明の定型文を出さず、その場で読み直せる', async () => {
    calls.resumption.get.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({
        success: true,
        data: { review: { kind: 'paid_expired' }, consented: true, reconciliationPending: false, payment: null },
      })
    calls.hqBilling.cardStatus.mockResolvedValue({ success: true, data: { registered: true } })
    await render(<MusuboLineResumptionCardPage />)
    expect(host.textContent).toContain('再開の状態を確認できませんでした')
    expect(host.textContent).toContain('通信の状態を確認して、もう一度読み込んでください。')
    expect(host.textContent).not.toContain('件数は分かりません')
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.resumption.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('再開のカード確認（試験の印）')

    act(() => root.unmount())
    root = createRoot(host)
    calls.resumption.get.mockReset()
    calls.resumption.get.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 25))
    await render(<MusuboLineResumptionReviewPage />)
    expect(host.textContent).toContain('25秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
  })
})
