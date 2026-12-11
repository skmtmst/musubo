// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api/transport/errors'
import MusuboLineAddition from './musubo-line-addition'

/*
 * 統括の料金まわりの読み込み失敗。どの失敗も「表示できませんでした＋もう一度」に
 * 畳むと、権限不足・対象外・設定不足の人が押しても直らない再試行を繰り返す。
 * 理由と次の行動を言い分け、通信の失敗だけ再試行を残す。成功の表示は推測で出さない。
 */
const nav = vi.hoisted(() => ({ query: '', push: vi.fn(), replace: vi.fn() }))
const calls = vi.hoisted(() => ({ addition: { get: vi.fn(), reconcile: vi.fn(), accept: vi.fn() }, billing: { summary: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useSearchParams: () => new URLSearchParams(nav.query),
}))
vi.mock('@/lib/api', async () => ({
  ApiError: (await import('@/lib/api/transport/errors')).ApiError,
  api: { musuboLineAddition: calls.addition, hqBilling: calls.billing },
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: vi.fn(), usePageCrumbs: vi.fn() }))
vi.mock('@/components/step-up-prompt', () => ({ default: () => null, isStepUpRequired: () => false }))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.resetAllMocks()
  nav.query = ''
  calls.billing.summary.mockResolvedValue({ success: true, data: { newPricing: null } })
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
const conflict = (code?: string, status = 409) => new ApiError(status, 'private-detail', code)

describe('LINE追加の料金が読めないときの理由', () => {
  it.each([
    ['MUSUBO_LINE_ADDITION_UNAVAILABLE', 409, '今の契約では、LINEを追加できません', '請求の画面を開く', '/hq/billing'],
    ['MUSUBO_LINE_ADDITION_NO_ACTIVE_LINE', 409, '使っているLINEがないため、追加できません', 'アカウントの一覧を開く', '/accounts'],
    ['MUSUBO_LINE_ADDITION_CUSTOMER_UNAVAILABLE', 409, 'お支払いの登録を確認できないため、追加できません', 'サポートに質問する', '/hq/support'],
    ['MUSUBO_BILLING_NOT_CONFIGURED', 503, '決済の準備ができていないため、追加できません', 'サポートに質問する', '/hq/support'],
  ])('%s は理由と次の行動を出し、押しても直らない再試行を出さない', async (code, status, title, action, href) => {
    calls.addition.get.mockRejectedValue(conflict(code, status))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain(title)
    expect(link(action)?.getAttribute('href')).toBe(href)
    expect(button('もう一度読み込む')).toBeUndefined()
    expect(host.textContent).not.toContain('private-detail')
    expect(calls.addition.accept).not.toHaveBeenCalled()
  })

  it('契約が終了の予約中なら、請求の概要で確かめて予約の取り消しを案内する', async () => {
    calls.addition.get.mockRejectedValue(conflict('MUSUBO_LINE_ADDITION_UNAVAILABLE'))
    calls.billing.summary.mockResolvedValue({ success: true, data: { newPricing: {
      terminationPhase: 'scheduled', activeLines: [{}], quoteId: null } } })
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('利用終了の予約中は、LINEを追加できません')
  })

  it('保留中の追加を開き直したときも、決済の設定不足を通信の失敗と分ける', async () => {
    nav.query = '?additionId=addition-one'
    calls.addition.get.mockRejectedValue(conflict('MUSUBO_BILLING_NOT_CONFIGURED', 503))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('決済の準備ができていないため、追加できません')
    expect(button('もう一度読み込む')).toBeUndefined()
  })

  it('閲覧のみの人には統括の管理者へ頼む案内を出す', async () => {
    calls.addition.get.mockRejectedValue(new ApiError(403))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('権限がありません')
    expect(host.textContent).toContain('統括の管理者に頼んでください')
  })

  it('理由の分からない失敗は今までどおり再試行で読み直せる', async () => {
    calls.addition.get.mockRejectedValueOnce(conflict()).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('LINE追加料金を読み込めませんでした')
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.addition.get).toHaveBeenCalledTimes(2)
    expect(button('もう一度読み込む')).toBeDefined()
  })
})
