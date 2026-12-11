// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import MusuboFinalLineEndPage from './musubo-final-line-end-page'

/*
 * 統括の料金まわりの読み込み失敗。どの失敗も「表示できませんでした＋もう一度」に
 * 畳むと、権限不足・対象外・設定不足の人が押しても直らない再試行を繰り返す。
 * 理由と次の行動を言い分け、通信の失敗だけ再試行を残す。成功の表示は推測で出さない。
 */
const nav = vi.hoisted(() => ({ query: '', push: vi.fn(), replace: vi.fn() }))
const calls = vi.hoisted(() => ({ finalLineEnd: { get: vi.fn(), change: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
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
const conflict = (code?: string, status = 409) => new ApiError(status, 'private-detail', code)

describe('最後のLINEの利用終了を開いたとき', () => {
  it('オーナー専用の状態は、管理者にオーナーへ頼む案内を出す', async () => {
    calls.finalLineEnd.get.mockRejectedValue(new ApiError(403))
    await render(<MusuboFinalLineEndPage />)
    expect(host.textContent).toContain('オーナーに頼んでください')
    expect(host.textContent).not.toContain('利用終了の画面（試験の印）')
  })

  it('通信の失敗はページを読み込み直さず、その場で読み直せる', async () => {
    calls.finalLineEnd.get.mockRejectedValueOnce(conflict()).mockResolvedValueOnce({ success: true, data: {
      lineName: '店舗', billingState: 'active', interval: 'month', phase: 'active', scheduledEndAt: null,
      unpaidInvoiceYen: 0, firstChargeDate: null, nextMonthlyChargeDate: null, nextAnnualRenewalDate: null } })
    await render(<MusuboFinalLineEndPage />)
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.finalLineEnd.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('利用終了の画面（試験の印）')
  })
})
