// @vitest-environment happy-dom
/* 同じ締めの振込データがもうある時の画面。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliateShell } from './frame'

vi.mock('@/lib/session-snapshot', async (original) => ({ ...await original<typeof import('@/lib/session-snapshot')>(), readSessionSnapshot: () => ({ stepUpMethod: 'password' }) }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
import PaymentTab from './payment'

const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T14:59:59.999Z' }
const person = { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true }
const batch = (id: string, state = 'created') => ({
  id, lineAccountId: 'acc-1', settlementId: 'stl-1', totalAmount: 70400, currency: 'JPY', lineCount: 38, state, bankFormat: 'zengin_csv',
  fileChecksum: null, version: 3, downloadExpiresAt: null, createdAt: '2026-11-01T00:00:00Z',
})
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const exists = (state: string) => json({ success: false, error: 'この締めの振込データはすでにあります', code: 'PAYOUT_BATCH_ALREADY_EXISTS', data: { batch: batch('b-old', state) } }, 409)
const exportedElsewhere = () => json({ success: false, error: 'この締めの別の振込データはすでに書き出されています', code: 'PAYOUT_SETTLEMENT_ALREADY_EXPORTED', data: { batch: batch('b-first', 'exported') } }, 409)

const closedNotice = () => screen.getByText(/に締めた記録を読み出しました/).textContent

type Sent = { path: string; key: string | null; body: { expectedVersion?: number } }
const server = { create: null as null | (() => Promise<Response> | Response), exportCsv: null as null | (() => Promise<Response> | Response), resume: null as null | ReturnType<typeof batch>, closed: true, creates: [] as Sent[], exports: [] as Sent[] }

beforeEach(() => {
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  Object.assign(server, { create: null, exportCsv: null, resume: null, closed: true, creates: [], exports: [] })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    const sent = () => ({ path: pathname, key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) as Sent['body'] })
    if (pathname === '/api/affiliate-payout-batches') { server.creates.push(sent()); return server.create!() }
    if (pathname.endsWith('/export')) { server.exports.push(sent()); return server.exportCsv!() }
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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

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
  const notice = await screen.findByText(/この締めの振込データはすでにあります（38 件・¥70,400）/)
  expect(closedNotice()).toContain('明細と銀行用CSVの準備を続けられます。')
  expect(notice.textContent).not.toContain('失敗')
  fireEvent.click(screen.getByRole('button', { name: 'すでにある振込データを開く' }))
  await confirmExport()
  expect(server.exports).toEqual([expect.objectContaining({ path: '/api/affiliate-payout-batches/b-old/export', body: expect.objectContaining({ expectedVersion: 3 }) })])
  await waitFor(() => expect(screen.getByRole('button', { name: '銀行用 CSV は出力済み' })).toHaveProperty('disabled', true))
  expect(server.creates).toHaveLength(1)
  expect(closedNotice()).toMatch(/1 人分が発行済みです。銀行用CSVは書き出し済みです。$/)
})

it('すでにある物が書き出し済みなら、開くボタンを出さず理由を伝える', async () => {
  server.create = () => exists('exported')
  render(view('acc-1'))
  await pressCsv()
  await screen.findByText(/すでにあり、書き出し済みです.*二重の振込を防ぐため/)
  expect(screen.queryByRole('button', { name: 'すでにある振込データを開く' })).toBeNull()
  expect(closedNotice()).toMatch(/1 人分が発行済みです。銀行用CSVは書き出し済みです。$/)
  expect(screen.getByRole('button', { name: '銀行用 CSV は出力済み' })).toHaveProperty('disabled', true)
})

it('別の振込データが先に書き出されていたら理由を出し、同じ窓でも閉じた後でも押し直せない', async () => {
  server.resume = batch('b-second')
  server.exportCsv = exportedElsewhere
  render(view('acc-1'))
  await pressCsv()
  const dialog = await confirmExport()
  await within(dialog).findByText(/別の振込データ（38 件・¥70,400）が、先に書き出されています。二重の振込を防ぐために止めました/)
  expect(dialog.textContent).not.toContain('失敗')
  expect(within(dialog).queryByRole('button', { name: '確認して書き出す' })).toBeNull()
  expect(within(dialog).queryByLabelText('パスワード')).toBeNull()
  fireEvent.click(within(dialog).getAllByRole('button', { name: '閉じる' }).at(-1)!)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('button', { name: '銀行用 CSV は出力済み' })).toHaveProperty('disabled', true)
  expect(screen.getByText(/すでにあり、書き出し済みです/)).toBeTruthy()
  expect(closedNotice()).not.toContain('準備')
  expect(server.exports).toHaveLength(1)
})

it('最初から書き出し済みなら、締めの知らせもそう伝える', async () => {
  server.resume = batch('b-1', 'exported')
  render(view('acc-1'))
  await screen.findByRole('button', { name: '銀行用 CSV は出力済み' })
  expect(closedNotice()).toMatch(/1 人分が発行済みです。銀行用CSVは書き出し済みです。$/)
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
