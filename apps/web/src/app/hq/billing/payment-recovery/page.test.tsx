// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'

const calls = vi.hoisted(() => ({
  paymentFailure: vi.fn(),
  portal: vi.fn(),
  summary: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => React.createElement('a', { href }, children),
}))
vi.mock('next/navigation', () => {
  const router = { push: calls.push, replace: calls.replace, refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }
  return {
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/billing/payment-recovery',
}})
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { hqBilling: { summary: calls.summary, paymentFailure: calls.paymentFailure, portal: calls.portal } },
}))

import BillingPaymentRecoveryPage from './page'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.resetAllMocks()
  calls.summary.mockResolvedValue({ success: true, data: { newPricing: null } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find(el => el.textContent?.includes(label))

describe('/hq/billing/payment-recovery の読み込み失敗と権限案内', () => {
  it('新料金は請求画面へ戻り、旧契約の支払い処理を読み込まない', async () => {
    calls.summary.mockResolvedValue({ success: true, data: { newPricing: { status: 'past_due' } } })
    await act(async () => { root.render(<BillingPaymentRecoveryPage />) })
    expect(calls.replace).toHaveBeenCalledWith('/hq/billing')
    expect(calls.paymentFailure).not.toHaveBeenCalled()
  })

  it('403のときは統括の管理者へ頼む案内だけを出し、［もう一度読み込む］を出さない', async () => {
    calls.paymentFailure.mockRejectedValue(new ApiError(403, '内部詳細'))
    await act(async () => { root.render(<BillingPaymentRecoveryPage />) })
    const box = host.querySelector('[data-target-missing="forbidden"]')
    expect(box).not.toBeNull()
    expect(box!.textContent).toBe('この画面を見る権限がありません統括の管理者に権限を頼んでください。')
    expect(button('もう一度読み込む')).toBeUndefined()
    expect(host.textContent).not.toContain('内部詳細')
  })

  it('401のときはログインし直す導線と再読み込みを出し、通信の失敗では件数不明を出さず再試行できる', async () => {
    calls.paymentFailure.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))
    await act(async () => { root.render(<BillingPaymentRecoveryPage />) })
    expect(host.textContent).toContain('ログインの状態を確認できませんでした')
    expect(host.querySelector('a[href="/login"]')?.textContent).toBe('ログインし直す')
    expect(button('もう一度読み込む')).toBeDefined()

    act(() => root.unmount())
    root = createRoot(host)
    calls.paymentFailure.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ success: true, data: null })
    await act(async () => { root.render(<BillingPaymentRecoveryPage />) })
    expect(host.textContent).toContain('お支払い状況を読み込めませんでした')
    expect(host.textContent).toContain('通信の状態を確認して、もう一度読み込んでください。')
    expect(host.textContent).not.toContain('件数は分かりません')
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.paymentFailure).toHaveBeenCalledTimes(3)
    expect(host.textContent).toContain('未払いのご請求はありません')
  })
})
