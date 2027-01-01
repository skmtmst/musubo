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
const nav = vi.hoisted(() => {
  const state = { query: '', push: vi.fn(), replace: vi.fn() }
  // 本物の router と同じく、描くたびに同じものを返す（依存に入れても読み直しが続かない）。
  return { ...state, router: { push: (...args: unknown[]) => state.push(...args), replace: (...args: unknown[]) => state.replace(...args) } }
})
const calls = vi.hoisted(() => ({ addition: { get: vi.fn(), reconcile: vi.fn(), accept: vi.fn() }, billing: { summary: vi.fn() } }))
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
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

/** 403 は固定の題と、頼む先の1行だけ。再試行は出さず、API の理由文も出さない。 */
function expectForbidden(request: string) {
  const box = host.querySelector('[data-target-missing="forbidden"]')
  expect(box).not.toBeNull()
  expect(box!.textContent).toBe('この画面を見る権限がありません' + request)
  expect(button('もう一度読み込む')).toBeUndefined()
  expect(host.textContent).not.toContain('サーバーの理由文')
}
const conflict = (code?: string, status = 409) => new ApiError(status, 'private-detail', code)

describe('LINE追加の料金が読めないときの理由', () => {
  it.each([
    ['MUSUBO_LINE_ADDITION_RESTARTING', 409, 'お支払いの後の手続きが終わるまで、LINEを追加できません', 'サポートに質問する', '/hq/support'],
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

  it('見積もりの変更が要る時（Worker の QUOTE_REQUIRED）は、何個目かを言わずに契約の変更をサポートへ案内する', async () => {
    calls.addition.get.mockRejectedValue(conflict('MUSUBO_LINE_ADDITION_QUOTE_REQUIRED'))
    // 請求の概要が「11個目」の条件に見えても、code の理由を優先する（12→13 や年払いでは11個目と限らない）。
    calls.billing.summary.mockResolvedValue({ success: true, data: { newPricing: {
      terminationPhase: null, activeLines: Array.from({ length: 12 }, () => ({})), quoteId: null } } })
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('現在の契約では、LINEを追加できません')
    expect(host.textContent).toContain('契約内容の変更が必要です')
    expect(link('サポートに質問する')?.getAttribute('href')).toBe('/hq/support')
    expect(host.textContent).not.toContain('11個目')
    expect(button('もう一度読み込む')).toBeUndefined()
    expect(host.textContent).not.toContain('private-detail')
  })

  it('契約が終了の予約中なら、請求の概要で確かめて予約の取り消しを案内する', async () => {
    calls.addition.get.mockRejectedValue(conflict('MUSUBO_LINE_ADDITION_UNAVAILABLE'))
    calls.billing.summary.mockResolvedValue({ success: true, data: { newPricing: {
      terminationPhase: 'scheduled', activeLines: [{}], quoteId: null } } })
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('利用終了の予約中は、LINEを追加できません')
  })

  it('保留中の追加を再度開いたときも、決済の設定不足を通信の失敗と分ける', async () => {
    nav.query = '?additionId=addition-one'
    calls.addition.get.mockRejectedValue(conflict('MUSUBO_BILLING_NOT_CONFIGURED', 503))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('決済の準備ができていないため、追加できません')
    expect(button('もう一度読み込む')).toBeUndefined()
  })

  it('保留中の追加を再度開いたときも、403は再開できない対象ではなく権限の案内にする', async () => {
    nav.query = '?additionId=addition-one'
    calls.addition.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboLineAddition />)
    expectForbidden('統括の管理者に権限を頼んでください。')
    expect(host.textContent).not.toContain('登録を再開できませんでした')
  })

  it.each([400, 404])('保留中の追加を再度開いたときの%iは、今までどおり再開できない対象として示す', async (status) => {
    nav.query = '?additionId=addition-one'
    calls.addition.get.mockRejectedValue(new ApiError(status))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('登録を再開できませんでした')
    expect(host.textContent).not.toContain('権限がありません')
  })

  it('閲覧のみの人には統括の管理者へ頼む案内を出す', async () => {
    calls.addition.get.mockRejectedValue(new ApiError(403, 'サーバーの理由文'))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('権限がありません')
    expectForbidden('統括の管理者に権限を頼んでください。')
  })

  it('理由の code が無い409（理由を返す前のWorker）は理由を断定せず、再試行と請求の画面への道を出す', async () => {
    calls.addition.get.mockRejectedValueOnce(new ApiError(409, '追加料金を確認できませんでした。時間をおいて再度お試しください'))
      .mockResolvedValueOnce({ success: true, data: {
        activeLineCount: 1,
        price: { addedLineOrdinal: 2, coreIncrementYen: 7900, coreIncrementInterval: 'month',
          headquartersIncrementMonthlyYen: 5500, dueNowYen: 6700, contractedLineCapacity: 2 },
        recurringAfter: { coreYen: 13800, coreInterval: 'month', optionsYen: 5500 },
      } })
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('LINE追加料金を読み込めませんでした')
    for (const reason of ['今の契約では', '使っているLINEがない', 'お支払いの登録を確認できない', '決済の準備ができていない', '利用終了の予約中']) {
      expect(host.textContent).not.toContain(reason)
    }
    expect(link('請求の画面で契約の状態を確かめる')?.getAttribute('href')).toBe('/hq/billing')
    // 再試行と請求の画面への道は、同じ失敗のカードの中の操作として並べる（カードの外に浮かせない）。
    const card = host.querySelector('[data-target-missing="error"]')
    expect(card?.contains(button('もう一度読み込む')!)).toBe(true)
    expect(card?.contains(link('請求の画面で契約の状態を確かめる')!)).toBe(true)
    // 再試行と同じ高さ・余白で並べるため、請求の画面への道も共通のボタン部品（文字だけの形）で出す。
    expect(link('請求の画面で契約の状態を確かめる')?.hasAttribute('data-shared-button')).toBe(true)
    await act(async () => { button('もう一度読み込む')!.click() })
    expect(calls.addition.get).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('2個目のLINEを追加します')
  })

  it('429は待ち秒数を添えて再試行を残し、401は権限や理由と取り違えない', async () => {
    calls.addition.get.mockRejectedValue(new ApiError(429, undefined, undefined, undefined, undefined, 30))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('混み合っています')
    expect(host.textContent).toContain('30秒ほど待って')
    expect(button('もう一度読み込む')).toBeDefined()
    act(() => root.unmount())
    root = createRoot(host)
    calls.addition.get.mockReset()
    calls.addition.get.mockRejectedValue(new ApiError(401))
    await render(<MusuboLineAddition />)
    expect(host.textContent).not.toContain('権限がありません')
    expect(host.textContent).not.toContain('頼んでください')
    expect(button('もう一度読み込む')).toBeDefined()
  })

  it.each(['constructor', 'toString', 'MUSUBO_SOMETHING_NEW'])('知らない code（%s）の409は理由を断定せず、code が無い時と同じく再試行と請求の画面への道を出す', async (code) => {
    calls.addition.get.mockRejectedValue(conflict(code))
    await render(<MusuboLineAddition />)
    expect(host.textContent).toContain('LINE追加料金を読み込めませんでした')
    expect(button('もう一度読み込む')).toBeDefined()
    expect(link('請求の画面で契約の状態を確かめる')?.getAttribute('href')).toBe('/hq/billing')
    expect(host.querySelector('[data-target-missing="error"]')?.contains(link('請求の画面で契約の状態を確かめる')!)).toBe(true)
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
