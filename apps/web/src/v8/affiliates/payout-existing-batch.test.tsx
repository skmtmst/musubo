import { rememberStaffIdentity } from '@/lib/staff-identity-state'
// @vitest-environment happy-dom
/* 同じ締めの振込データがもうある時の画面。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliateShell } from './frame'
import { forgetPayoutExportMemory, holdPayoutExport, readHeldPayoutExport } from './payout-export-memory'

vi.mock('@/lib/session-snapshot', async (original) => ({ ...await original<typeof import('@/lib/session-snapshot')>(), readSessionSnapshot: () => ({ stepUpMethod: 'password' }) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
const toastSpy = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: toastSpy }))
import PaymentTab from './payment'
import { PayoutStepUpDialog } from './payment-dialogs'

const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T14:59:59.999Z' }
const person = { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true }
const batch = (id: string, state = 'created') => ({
  id, lineAccountId: 'acc-1', settlementId: 'stl-1', totalAmount: 70400, currency: 'JPY', lineCount: 40, payeeCount: 38, state, bankFormat: 'zengin_csv',
  fileChecksum: null, version: 3, downloadExpiresAt: null, createdAt: '2026-11-01T00:00:00Z',
})
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const exists = (state: string) => json({ success: false, error: 'この締めの振込データはすでにあります', code: 'PAYOUT_BATCH_ALREADY_EXISTS', data: { batch: batch('b-old', state) } }, 409)
const exportedElsewhere = () => json({ success: false, error: 'この締めの別の振込データはすでに書き出されています', code: 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED', data: { batch: batch('b-first', 'exported') } }, 409)

const closedNotice = () => screen.getByText(/に締めた記録を読み出しました/).textContent

type Sent = { path: string; key: string | null; body: { expectedVersion?: number } }
const server = { create: null as null | (() => Promise<Response> | Response), exportCsv: null as null | (() => Promise<Response> | Response), resume: null as null | ReturnType<typeof batch>, reads: null as null | (() => Promise<Response> | Response), close: null as null | (() => Promise<Response>), stepUp: null as null | (() => Promise<Response>), closed: true, creates: [] as Sent[], exports: [] as Sent[] }

beforeEach(() => {
  rememberStaffIdentity({ id: 'staff-a' } as Parameters<typeof rememberStaffIdentity>[0])
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  Object.assign(server, { create: null, exportCsv: null, resume: null, reads: null, close: null, stepUp: null, closed: true, creates: [], exports: [] })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    if (new URL(String(input)).pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-a', role: 'owner' } })
    const sent = () => ({ path: pathname, key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) as Sent['body'] })
    if (new URL(String(input)).pathname === '/api/affiliate-settlements/unpaid') return json({ success: true, data: { items: [], hasMore: false } })
    if (pathname === '/api/affiliate-payout-batches') { server.creates.push(sent()); return server.create!() }
    if (pathname.endsWith('/export')) { server.exports.push(sent()); return server.exportCsv!() }
    if (pathname === '/api/auth/step-up' && server.stepUp) return server.stepUp()
    if (pathname === '/api/affiliate-settlements' && server.close) return server.close()
    if (pathname === '/api/affiliate-settlements/current' && server.reads) return server.reads()
    if (pathname === '/api/auth/step-up') return json({ success: true, data: { token: 'token', purpose: 'affiliate.payout.export', expiresAt: 'x' } })
    if (pathname === '/api/affiliate-settlements/preview') return json({ success: true, data: { lineAccountId: 'acc-1', ...PERIOD, currency: 'JPY', totalAmount: 1000, conversionCount: 1, affiliates: [person], previewVersion: 'a'.repeat(64) } })
    if (pathname === '/api/affiliate-settlements') return json({ success: true, data: { kind: 'created', settlementId: 'stl-1', totalAmount: 1000, conversionCount: 1, version: 1, closedAt: '2026-10-31T15:00:00Z' } })
    if (pathname === '/api/affiliate-settlements/current' && !server.closed) return json({ success: true, data: null })
    if (pathname === '/api/affiliate-settlements/current') return json({ success: true, data: {
      settlementId: 'stl-1', state: 'closed', version: 1, closedAt: '2026-10-31T15:00:00Z', totalAmount: 1000, conversionCount: 1, ...PERIOD, batch: server.resume, affiliates: [{ ...person, statementIssued: true, statementNotificationStatus: 'sent' }],
    } })
    return json({ success: true, data: [] })
  }))
})
afterEach(() => { cleanup(); forgetPayoutExportMemory(); sessionStorage.clear(); toastSpy.mockClear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const view = (accountId: string, readonly = false) => (
  <AffiliateShell.Provider value={{
    tab: 'payment', readonly, rolePending: false, narrow: false, accountId, accountName: '本店LINE',
    counts: {}, setCount: () => {}, focusAffiliateId: null,
  } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
    <PaymentTab />
  </AffiliateShell.Provider>
)
const pressCsv = async () => {
  const button = await screen.findByRole('button', { name: /^銀行用 CSV/ })
  await waitFor(() => expect(button).toHaveProperty('disabled', false))
  fireEvent.click(button)
}
const confirmExport = async () => {
  const dialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認して書き出す' })) })
  return dialog
}

it('もう作ってある時は新しく作っていないと伝え、すでにある物を開いて書き出せる', async () => {
  server.create = () => exists('created')
  server.exportCsv = () => json({ success: true, data: { ...batch('b-old', 'exported'), downloadUrl: '/dl/x.csv' } })
  render(view('acc-1'))
  await pressCsv()
  const notice = await screen.findByText(/この締めの振込データはすでにあります（38 人・¥70,400）/)
  expect(closedNotice()).toContain('全員分の支払明細を発行済みです。銀行用CSVの準備を続けられます。')
  expect(notice.textContent).not.toContain('失敗')
  fireEvent.click(screen.getByRole('button', { name: 'すでにある振込データを開く' }))
  await confirmExport()
  expect(server.exports).toEqual([expect.objectContaining({ path: '/api/affiliate-payout-batches/b-old/export', body: expect.objectContaining({ expectedVersion: 3 }) })])
  await waitFor(() => expect(screen.getByRole('button', { name: '銀行用 CSV を取り直す…' })).toHaveProperty('disabled', false))
  expect(server.creates).toHaveLength(1)
  expect(closedNotice()).toMatch(/全員分の支払明細を発行済みです。銀行用CSVは書き出し済みです。$/)
})

it('すでにある物が書き出し済みなら、開くボタンを出さず理由を伝える', async () => {
  server.create = () => exists('exported')
  render(view('acc-1'))
  await pressCsv()
  await screen.findByText(/すでにあり、書き出し済みです.*二重の振込を防ぐため/)
  expect(screen.queryByRole('button', { name: 'すでにある振込データを開く' })).toBeNull()
  expect(closedNotice()).toMatch(/全員分の支払明細を発行済みです。銀行用CSVは書き出し済みです。$/)
  expect(screen.getByRole('button', { name: '銀行用 CSV を取り直す…' })).toHaveProperty('disabled', false)
})

it('別の振込データが先に書き出されていたら理由を出し、同じ窓では止まり、閉じた後は先の振込データを取り直せる', async () => {
  server.resume = batch('b-second')
  server.exportCsv = exportedElsewhere
  render(view('acc-1'))
  await pressCsv()
  const dialog = await confirmExport()
  await within(dialog).findByText(/別の振込データ（38 人・¥70,400）が、先に書き出されています。二重の振込を防ぐために止めました/)
  expect(dialog.textContent).not.toContain('失敗')
  expect(within(dialog).queryByRole('button', { name: '確認して書き出す' })).toBeNull()
  expect(within(dialog).queryByLabelText('パスワード')).toBeNull()
  fireEvent.click(within(dialog).getAllByRole('button', { name: '閉じる' }).at(-1)!)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('button', { name: '銀行用 CSV を取り直す…' })).toHaveProperty('disabled', false)
  expect(screen.getByText(/すでにあり、書き出し済みです/)).toBeTruthy()
  expect(closedNotice()).not.toContain('準備')
  expect(server.exports).toHaveLength(1)
  server.exportCsv=()=>received('b-first')
  await pressCsv()
  await confirmExport()
  expect(server.exports[1].path).toBe('/api/affiliate-payout-batches/b-first/export')
  expect(server.creates).toHaveLength(0)
})

it('最初から書き出し済みなら、締めの知らせもそう伝える', async () => {
  server.resume = batch('b-1', 'exported')
  render(view('acc-1'))
  await screen.findByRole('button', { name: '銀行用 CSV を取り直す…' })
  expect(closedNotice()).toMatch(/全員分の支払明細を発行済みです。銀行用CSVは書き出し済みです。$/)
})

it('締めた直後に別の人が書き出していたと分かったら、締めの知らせも書き出し済みに変える', async () => {
  server.closed = false
  server.create = () => exists('exported')
  render(view('acc-1'))
  const close = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(close).toHaveProperty('disabled', false))
  fireEvent.click(close)
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '締める' }))
  await screen.findByText(/件を締めました。明細と銀行用CSVを準備できます。$/)
  await pressCsv()
  await screen.findByText(/件を締めました。明細を準備できます。銀行用CSVは書き出し済みです。$/)
})

it('書き出す前に、口座がいつの内容かを伝える', async () => {
  server.resume = batch('b-1')
  render(view('acc-1'))
  await pressCsv()
  expect(within(await screen.findByRole('dialog')).getByText('口座は、振込データを作った時の内容です。あとから口座を直した人がいても、反映されません。')).toBeTruthy()
})

it('書き出しの返事が途切れて押し直す時は、同じ鍵で同じ物を受け取る', async () => {
  server.resume = batch('b-1')
  server.exportCsv = () => { throw new TypeError('Failed to fetch') }
  render(view('acc-1'))
  await pressCsv()
  const dialog = await confirmExport()
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '確認して書き出す' })).toHaveProperty('disabled', false))
  server.exportCsv = () => json({ success: true, data: { ...batch('b-1', 'exported'), downloadUrl: '/dl/x.csv' } })
  await confirmExport()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(server.exports).toHaveLength(2)
  expect(server.exports[1]!.key).toBe(server.exports[0]!.key)
})

it('ほかの理由で断られた時は、すでにあるとは言わない', async () => {
  server.create = () => json({ success: false, error: '支払対象または再実行キーが競合しました', code: 'VERSION_CONFLICT', data: { batch: batch('b-other') } }, 409)
  render(view('acc-1'))
  await pressCsv()
  await screen.findByRole('alert')
  expect(document.body.textContent).not.toContain('この締めの振込データはすでに')
  expect(screen.getByRole('button', { name: /^銀行用 CSV…/ })).toBeTruthy()
})

it('返事を待つ間に店を替えたら、前の店の振込データを今の店に出さない', async () => {
  let answer!: (response: Response) => void
  server.create = () => new Promise<Response>((resolve) => { answer = resolve })
  const shown = render(view('acc-1'))
  await pressCsv()
  shown.rerender(view('acc-2'))
  await act(async () => { answer(exists('created')); await new Promise((resolve) => setTimeout(resolve, 0)) })
  await waitFor(() => expect(screen.getByRole('button', { name: /^銀行用 CSV…/ })).toBeTruthy())
  expect(document.body.textContent).not.toContain('この締めの振込データはすでに')
})

it('閲覧のみの人には、銀行用 CSV の操作を出さない', async () => {
  render(view('acc-1', true))
  await screen.findByText('山田太郎')
  expect(screen.queryByRole('button', { name: /銀行用 CSV/ })).toBeNull()
})

it('店Aの準備成功の遅着が店Bの確認窓を開かない', async () => {
  let finish!: (response: Response) => void
  server.create = () => new Promise<Response>(resolve => { finish = resolve })
  const ui = render(view('acc-1'))
  await pressCsv()
  await waitFor(() => expect(server.creates).toHaveLength(1))
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  await act(async () => { finish(json({ success: true, data: batch('b-old') }, 201)) })
  expect(screen.queryByRole('dialog', { name: '本人確認をしてください' })).toBeNull()
})

it('店Aの書き出し成功の遅着が店Bでダウンロードを始めない', async () => {
  let finish!: (response: Response) => void
  server.resume = batch('b-old')
  server.exportCsv = () => new Promise<Response>(resolve => { finish = resolve })
  const ui = render(view('acc-1'))
  await pressCsv()
  await confirmExport()
  await waitFor(() => expect(server.exports).toHaveLength(1))
  server.resume = null
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  await act(async () => { finish(json({ success: true, data: { ...batch('b-old', 'exported'), downloadUrl: '/api/affiliate-payout-batches/b-old/download?lineAccountId=acc-1&token=fake' } })) })
  expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled()
})

it('CSV書き出し503では失敗を断定しない', async () => {
  server.resume = batch('b-old')
  server.exportCsv = () => json({ success: false, error: 'unavailable' }, 503)
  render(view('acc-1'))
  await pressCsv()
  await confirmExport()
  await waitFor(() => expect(server.exports).toHaveLength(1))
  expect(document.body.textContent).not.toContain('CSVの出力に失敗しました')
})

/* 返事を待たせて、店を替えた後に返す。 */
function delayed() {
  let answer!: (response: Response) => void
  const wait = () => new Promise<Response>((resolve) => { answer = resolve })
  return { wait, answer: (response: Response) => act(async () => { answer(response); await new Promise((resolve) => setTimeout(resolve, 0)) }) }
}
const received = (id: string) => json({ success: true, data: { ...batch(id, 'exported'), version: 4, downloadUrl: '/dl/x.csv' } })
const clicks = () => vi.mocked(HTMLAnchorElement.prototype.click).mock.calls.length

it.each([
  ['書き出しの返事', () => {}],
  ['画面の読み直しの後の、書き出しの返事', () => forgetPayoutExportMemory()],
])('%sが店を替えた後に届いても、元の店に戻れば同じ鍵で受け取れる', async (_name, between) => {
  const late = delayed()
  server.resume = batch('b-old')
  server.exportCsv = late.wait
  const ui = render(view('acc-1'))
  await pressCsv()
  await confirmExport()
  await waitFor(() => expect(server.exports).toHaveLength(1))
  server.resume = null
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  await late.answer(received('b-old'))
  expect(clicks()).toBe(0)
  expect(toastSpy).toHaveBeenCalledWith(expect.stringContaining('ファイルは、その店に戻ると受け取れます'), { tone: 'info' })
  await waitFor(() => expect(screen.getByRole('button', { name: '銀行用 CSV…' })).toHaveProperty('disabled', false))

  between()
  server.resume = { ...batch('b-old', 'exported'), version: 4 }
  server.exportCsv = () => received('b-old')
  ui.rerender(view('acc-1'))
  fireEvent.click(await screen.findByRole('button', { name: '銀行用 CSV を受け取る…' }))
  const dialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
  expect(within(dialog).getByText(/書き出し済みですが、ファイルをまだ受け取っていません/)).toBeTruthy()
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認して受け取る' })) })
  await waitFor(() => expect(clicks()).toBe(1))
  expect(server.exports[1]).toEqual(server.exports[0])
  expect(await screen.findByRole('button', { name: '銀行用 CSV を取り直す…' })).toHaveProperty('disabled', false)
})

it('本人確認を待つ間に店を替えたら、書き出しを送らない', async () => {
  const late = delayed()
  server.resume = batch('b-old')
  server.stepUp = late.wait
  const ui = render(view('acc-1'))
  await pressCsv()
  await confirmExport()
  server.resume = null
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  await late.answer(json({ success: true, data: { token: 'token', purpose: 'affiliate.payout.export', expiresAt: 'x' } }))
  expect(server.exports).toHaveLength(0)
})

it('書き出しの返事が途切れても、今の状態が書き出し済みなら、失敗と言わず受け取りへ進める', async () => {
  server.resume = batch('b-1')
  server.exportCsv = () => { server.resume = { ...batch('b-1', 'exported'), version: 4 }; return json({ success: false }, 503) }
  render(view('acc-1'))
  await pressCsv()
  const dialog = await confirmExport()
  await within(dialog).findByText(/書き出し済みですが、ファイルをまだ受け取っていません/)
  expect(server.exports).toHaveLength(1)
  server.exportCsv = () => received('b-1')
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認して受け取る' })) })
  await waitFor(() => expect(clicks()).toBe(1))
  expect(server.exports[1]).toEqual(server.exports[0])
})

it('書き出せたか分からず今の状態も読めない時は、読めるまで書き出しを送らせない', async () => {
  server.resume = batch('b-1')
  server.exportCsv = () => { server.reads = () => json({ success: false }, 503); return json({ success: false }, 503) }
  render(view('acc-1'))
  await pressCsv()
  const dialog = await confirmExport()
  await within(dialog).findByText(/今の状態も読み直せませんでした/)
  expect(within(dialog).getByRole('button', { name: '確認して書き出す' })).toHaveProperty('disabled', true)
  server.reads = null
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '今の状態を読み直す' })) })
  await within(dialog).findByText(/まだ書き出されていません/)
  expect(within(dialog).getByRole('button', { name: '確認して書き出す' })).toHaveProperty('disabled', false)
  expect(server.exports).toHaveLength(1)
})

const down = () => json({ success: false }, 503)
const csvDialog = () => screen.findByRole('dialog', { name: '本人確認をしてください' })
const exportButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: /^確認して(書き出す|受け取る)$/ })
async function loseExport() {
  server.resume = batch('b-1')
  server.exportCsv = () => { server.reads = down; return down() }
  const ui = render(view('acc-1'))
  await pressCsv()
  const dialog = await confirmExport()
  await within(dialog).findByText(/今の状態も読み直せませんでした/)
  return { ui, dialog }
}
const typePassword = (dialog: HTMLElement) => fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })

it('書き出せたか分からないまま窓を閉じてもう一度開いても、今の状態を読めるまで書き出しを送らせず、読み直す口を残す', async () => {
  const { dialog } = await loseExport()
  fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  await pressCsv()
  const again = await csvDialog()
  typePassword(again)
  await within(again).findByText(/今の状態も読み直せませんでした/)
  expect(exportButton(again)).toHaveProperty('disabled', true)
  await act(async () => { fireEvent.click(within(again).getByRole('button', { name: '今の状態を読み直す' })) })
  expect(exportButton(again)).toHaveProperty('disabled', true)
  expect(server.exports).toHaveLength(1)

  server.reads = null
  await act(async () => { fireEvent.click(within(again).getByRole('button', { name: '今の状態を読み直す' })) })
  await within(again).findByText(/まだ書き出されていません/)
  server.exportCsv = () => received('b-1')
  await act(async () => { fireEvent.click(exportButton(again)) })
  await waitFor(() => expect(clicks()).toBe(1))
  expect(server.exports[1]).toEqual(server.exports[0])
})

it('もう一度開いた窓で、今の状態を読んでいる間も、書き出しを送らせない', async () => {
  const { dialog } = await loseExport()
  fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' }))
  const late = delayed()
  server.reads = late.wait as unknown as () => Response
  await pressCsv()
  const again = await csvDialog()
  typePassword(again)
  await within(again).findByText(/今の状態を読み直しています/)
  expect(exportButton(again)).toHaveProperty('disabled', true)
  await late.answer(json({ success: true, data: { settlementId: 'stl-1', batch: { ...batch('b-1', 'exported'), version: 4 }, affiliates: [person] } }))
  await within(again).findByText(/書き出し済みですが、ファイルをまだ受け取っていません/)
  typePassword(again)
  expect(within(again).getByRole('button', { name: '確認して受け取る' })).toHaveProperty('disabled', false)
})

it('書き出せたか分からないまま店を替えて戻り、もう一度窓を開いても、今の状態を読めるまで書き出しを送らせない', async () => {
  const { ui } = await loseExport()
  Object.assign(server, { reads: null, resume: null })
  ui.rerender(view('acc-2'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  server.resume = batch('b-1')
  ui.rerender(view('acc-1'))
  const open = await screen.findByRole('button', { name: /^銀行用 CSV/ })
  await waitFor(() => expect(open).toHaveProperty('disabled', false))
  server.reads = down
  fireEvent.click(open)
  const again = await csvDialog()
  typePassword(again)
  await within(again).findByText(/今の状態も読み直せませんでした/)
  expect(exportButton(again)).toHaveProperty('disabled', true)
  expect(server.exports).toHaveLength(1)
})

it('控えと違う版の振込データが書き出されていなければ、控えを捨てて今の版で送る', async () => {
  const { dialog } = await loseExport()
  fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' }))
  server.reads = null
  server.resume = { ...batch('b-1'), version: 5 }
  await pressCsv()
  const again = await csvDialog()
  await within(again).findByText(/まだ書き出されていません/)
  typePassword(again)
  server.exportCsv = () => received('b-1')
  await act(async () => { fireEvent.click(exportButton(again)) })
  await waitFor(() => expect(clicks()).toBe(1))
  expect(server.exports[1]!.body.expectedVersion).toBe(5)
  expect(server.exports[1]!.key).not.toBe(server.exports[0]!.key)
})

it('控えの無い振込データは、窓を開いたらすぐ書き出せる', async () => {
  server.resume = batch('b-1')
  render(view('acc-1'))
  await pressCsv()
  const dialog = await csvDialog()
  server.reads = down
  typePassword(dialog)
  expect(exportButton(dialog)).toHaveProperty('disabled', false)
  expect(within(dialog).queryByRole('alert')).toBeNull()
})

it('振込データの準備の返事が途切れても失敗と言わず、できていれば本人確認へ進み、分からなければ同じ鍵で送り直せる', async () => {
  server.create = () => json({ success: false }, 503)
  render(view('acc-1'))
  await pressCsv()
  await screen.findByText(/振込データを作れたか、確認できませんでした。もう一度押しても、二重には作りません/)
  expect(document.body.textContent).not.toMatch(/失敗しました|失敗：/)
  server.create = () => { server.resume = batch('b-1'); return json({ success: false }, 503) }
  await pressCsv()
  await screen.findByRole('dialog', { name: '本人確認をしてください' })
  expect(server.creates[1]!.key).toBe(server.creates[0]!.key)
})

it('前の店の準備の返事は、今の店で進行中の準備の「処理中」を外さない', async () => {
  const first = delayed()
  const second = delayed()
  server.create = first.wait
  const ui = render(view('acc-1'))
  await pressCsv()
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  server.create = second.wait
  await pressCsv()
  await first.answer(json({ success: true, data: batch('b-old') }, 201))
  for (const button of screen.getAllByRole('button', { name: /処理中/ })) expect(button).toHaveProperty('disabled', true)
  await second.answer(json({ success: true, data: batch('b-new') }, 201))
  await screen.findByRole('dialog', { name: '本人確認をしてください' })
  expect(server.creates).toHaveLength(2)
})

it.each([
  ['成功', () => json({ success: true, data: { kind: 'created', settlementId: 'stl-old', totalAmount: 9999, conversionCount: 9, version: 1, closedAt: '2026-10-31T15:00:00Z' } }), /切り替え前の店の期間を締めました/],
  ['503', () => json({ success: false }, 503), /切り替え前の店の締めが済んだか、確認できていません/],
])('期間を締めた返事（%s）が店を替えた後に届いても、今の店を締めたことにしない', async (_name, answer, toast) => {
  const late = delayed()
  server.closed = false
  server.close = late.wait
  const ui = render(view('acc-1'))
  const close = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(close).toHaveProperty('disabled', false))
  fireEvent.click(close)
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '締める' }))
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  await late.answer(answer())
  expect(screen.getByText('まだ締めていません')).toBeTruthy()
  expect(screen.queryByText(/件を締めました/)).toBeNull()
  expect(toastSpy).toHaveBeenCalledWith(expect.stringMatching(toast), expect.anything())
})

it('店を替えずに画面を離れただけなら、切り替え前の店の知らせを出さない', async () => {
  const late = delayed()
  server.closed = false
  server.close = late.wait
  const ui = render(view('acc-1'))
  const close = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(close).toHaveProperty('disabled', false))
  fireEvent.click(close)
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '締める' }))
  toastSpy.mockClear()
  ui.unmount()
  await late.answer(json({ success: false }, 503))
  expect(toastSpy).not.toHaveBeenCalled()
})

const closeResult = (kind: string) => json({ success: true, data: { kind, settlementId: 'stl-old', totalAmount: 9999, conversionCount: 9, version: 1, closedAt: '2026-10-31T15:00:00Z' } })
const otherLedger = () => json({ success: true, data: { settlementId: 'stl-other', state: 'closed', version: 1, closedAt: '2026-10-31T15:00:00Z', totalAmount: 1000, conversionCount: 1, ...PERIOD, batch: null, affiliates: [] } })
const noLedger = () => json({ success: true, data: null })
const UNSURE = '切り替え前の店の締めが済んだか、確認できていません。その店に戻って確かめてください。'
it.each([
  ['503の後、別の締めの台帳があった', () => json({ success: false }, 503), otherLedger, UNSURE],
  ['503の後、台帳が無かった', () => json({ success: false }, 503), noLedger, UNSURE],
  ['503の後、台帳を読めなかった', () => json({ success: false }, 503), () => json({ success: false }, 503), UNSURE],
  ['対象が変わったと断られた後、台帳が無かった', () => json({ success: false, error: '変わりました', code: 'VERSION_CONFLICT' }, 409), noLedger, UNSURE],
  ['締めてあると答えた後、台帳を読めなかった', () => closeResult('duplicate'), () => json({ success: false }, 503), '切り替え前の店の期間を締めました。その店に戻ると続けられます。'],
  ['締めてあると答えた後、台帳があった', () => closeResult('duplicate'), otherLedger, '切り替え前の店の期間を締めました。その店に戻ると続けられます。'],
])('%s時、締めを確かめている間に店を替えていたら、前の店の知らせを1回だけ出す', async (_name, answer, ledger, message) => {
  const late = delayed()
  const asked = vi.fn(late.wait)
  server.closed = false
  server.close = async () => { server.reads = asked; return answer() }
  const ui = render(view('acc-1'))
  const close = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(close).toHaveProperty('disabled', false))
  fireEvent.click(close)
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '締める' }))
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
  server.reads = null
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  toastSpy.mockClear()
  await late.answer(ledger())
  await waitFor(() => expect(toastSpy).toHaveBeenCalled())
  expect(toastSpy.mock.calls.map(([text]) => text)).toEqual([message])
  expect(screen.getByText('まだ締めていません')).toBeTruthy()
})

it('締めを確かめている間に画面を離れただけなら、切り替え前の店の知らせを出さない', async () => {
  const late = delayed()
  const asked = vi.fn(late.wait)
  server.closed = false
  server.close = async () => { server.reads = asked; return json({ success: false }, 503) }
  const ui = render(view('acc-1'))
  const close = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(close).toHaveProperty('disabled', false))
  fireEvent.click(close)
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '締める' }))
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
  toastSpy.mockClear()
  ui.unmount()
  await late.answer(noLedger())
  expect(toastSpy).not.toHaveBeenCalled()
})

it('書き出しを待つ間に店を替え、振り込む人がいないと分かった時は、ファイルを受け取れるとは言わない', async () => {
  const late = delayed()
  server.resume = batch('b-old')
  server.exportCsv = late.wait
  const ui = render(view('acc-1'))
  await pressCsv()
  await confirmExport()
  await waitFor(() => expect(server.exports).toHaveLength(1))
  server.resume = null
  ui.rerender(view('acc-2'))
  await screen.findByText('山田太郎')
  await late.answer(json({ success: true, data: { id: 'b-old', state: 'exported', version: 4, totalAmount: 0, payeeCount: 0, downloadUrl: null } }))
  expect(toastSpy.mock.calls.map(([text]) => text)).toEqual(['本店LINEに、振込する人はいません。銀行用のファイルはありません。'])
})

/* 台帳の返事と同じ形。全員が0円の締めは、振込なしの人だけが並ぶ。 */
const zeroLedger = (counts: object, state = 'exported') => () => json({ success: true, data: {
  settlementId: 'stl-1', state: 'closed', version: 1, closedAt: '2026-10-31T15:00:00Z', totalAmount: 0, conversionCount: 1, ...PERIOD,
  affiliates: [{ ...person, amount: 0, transferRequired: false, bankProfileRegistered: false, statementIssued: false }],
  batch: { id: 'b-zero', state, lineCount: 3, version: 4, totalAmount: 0, ...counts },
} })
const NO_FILE = /振込する人はいません。銀行用のファイルはありません。/
it.each([['控えがある', true], ['控えが無い', false]])('振り込む人が0人の書き出し済みデータは、%s時も受け取りを案内せず、画面を読み直しても同じ', async (_name, kept) => {
  if (kept) holdPayoutExport('b-zero', { key: 'k-zero', version: 3 })
  holdPayoutExport('b-other', { key: 'k-other', version: 3 })
  server.reads = zeroLedger({ payeeCount: 0 })
  for (let visit = 0; visit < 2; visit += 1) {
    const ui = render(view('acc-1'))
    await screen.findByText(NO_FILE)
    const button = screen.getByRole('button', { name: '銀行用 CSV…' })
    expect(button).toHaveProperty('disabled', true)
    expect(document.body.textContent).not.toMatch(/受け取る|受け取れ|出力済み|書き出し済み|準備も作成済み/)
    ui.unmount()
    forgetPayoutExportMemory()
    rememberStaffIdentity({ id: 'staff-a' } as Parameters<typeof rememberStaffIdentity>[0])
  }
  expect(readHeldPayoutExport('b-other')).toMatchObject({ key: 'k-other', version: 3, staffId: 'staff-a' })
  expect([server.creates.length, server.exports.length]).toEqual([0, 0])
})

it.each([
  ['人数が分からない', { totalAmount: 1000 }, true, '銀行用 CSV を受け取る…'],
  ['人数が分からず額も0円の', { totalAmount: 0 }, false, '銀行用 CSV を取り直す…'],
  ['0人なのに額がある', { payeeCount: 0, totalAmount: 500 }, true, '銀行用 CSV を受け取る…'],
])('%s返事は、振り込む人がいないとは言わない', async (_name, counts, kept, label) => {
  if (kept) holdPayoutExport('b-zero', { key: 'k-zero', version: 3 })
  server.resume = { ...batch('b-zero', 'exported'), ...counts, payeeCount: (counts as { payeeCount?: number }).payeeCount } as ReturnType<typeof batch>
  render(view('acc-1'))
  await screen.findByRole('button', { name: label })
  expect(document.body.textContent).not.toMatch(NO_FILE)
})

it('書き出しの返事が途切れ、読み直して0人の書き出し済みと分かったら、受け取りを案内せず窓を閉じる', async () => {
  holdPayoutExport('b-other', { key: 'k-other', version: 3 })
  server.resume = batch('b-zero')
  server.exportCsv = () => json({ success: false }, 503)
  render(view('acc-1'))
  await pressCsv()
  server.reads = zeroLedger({ payeeCount: 0 })
  await confirmExport()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(toastSpy.mock.calls.map(([text]) => text)).toContain('振込する人はいません。銀行用のファイルはありません。')
  expect(screen.getByRole('button', { name: '銀行用 CSV…' })).toHaveProperty('disabled', true)
  expect(document.body.textContent).not.toMatch(/受け取る|受け取れます/)
  expect([readHeldPayoutExport('b-zero'), readHeldPayoutExport('b-other')]).toEqual([null, { key: 'k-other', version: 3, staffId: 'staff-a' }])
})

it.each(['created', 'exported'])('もうある振込データ（%s）が0人の時は、開くボタンも書き出し済みの知らせも出さない', async (state) => {
  server.create = () => json({ success: false, code: 'PAYOUT_BATCH_ALREADY_EXISTS', error: 'x', data: { batch: { ...batch('b-zero', state), payeeCount: 0, totalAmount: 0 } } }, 409)
  render(view('acc-1'))
  await pressCsv()
  await waitFor(() => expect(screen.getAllByText(NO_FILE).length).toBeGreaterThan(0))
  expect(screen.queryByRole('button', { name: 'すでにある振込データを開く' })).toBeNull()
  expect(document.body.textContent).not.toMatch(/書き出し済みです（|受け取る/)
})

it.each([
  ['準備の返事が途切れ、台帳に作成済みがあった', () => { server.reads = zeroLedger({ payeeCount: 0 }, 'created'); return json({ success: false }, 503) }],
  ['準備の返事が途切れ、台帳に書き出し済みがあった', () => { server.reads = zeroLedger({ payeeCount: 0 }); return json({ success: false }, 503) }],
  ['準備の返事で受け取った', () => json({ success: true, data: { ...batch('b-zero'), payeeCount: 0, totalAmount: 0 } })],
])('%s振込データが0人の時は、本人確認の窓を開かず、振込する人はいないと知らせる', async (_name, create) => {
  server.create = create
  server.stepUp = vi.fn(async () => json({ success: false }, 500))
  render(view('acc-1'))
  await pressCsv()
  await waitFor(() => expect(screen.getAllByText(NO_FILE).length).toBeGreaterThan(0))
  await waitFor(() => expect(screen.getByRole('button', { name: '銀行用 CSV…' })).toHaveProperty('disabled', true))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: 'すでにある振込データを開く' })).toBeNull()
  expect(server.stepUp).not.toHaveBeenCalled()
  expect([server.creates.length, server.exports.length]).toEqual([1, 0])
})

it.each(['created', 'exported'])('窓を開いて0人（%s）と分かった時は、読んだ状態のまま渡し、書き出したことにしない', async (state) => {
  holdPayoutExport('b-zero', { key: 'k-zero', version: 3 })
  server.reads = zeroLedger({ payeeCount: 0 }, state)
  const [onFoundExported, onExported, onClose] = [vi.fn(), vi.fn(), vi.fn()]
  const opened = batch('b-zero') as unknown as React.ComponentProps<typeof PayoutStepUpDialog>['batch']
  render(<PayoutStepUpDialog batch={opened} accountId="acc-1" period={PERIOD} onFoundExported={onFoundExported} onExported={onExported} onClose={onClose} />)
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(onFoundExported.mock.calls).toEqual([[expect.objectContaining({ id: 'b-zero', state, payeeCount: 0 })]])
  expect(onExported).not.toHaveBeenCalled()
  expect(toastSpy.mock.calls).toEqual([['振込する人はいません。銀行用のファイルはありません。']])
  expect(readHeldPayoutExport('b-zero')).toBeNull()
  expect(server.exports).toHaveLength(0)
})
