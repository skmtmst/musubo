// @vitest-environment happy-dom
/* 「支払いを確定」「期間を締める」の返事が途切れた時。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliatePaymentConfirmDialog } from './dialogs'
import { AffiliateShell } from './frame'
import PaymentTab from './payment'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const lost = () => { throw new TypeError('Failed to fetch') }
type Sent = { key: string | null; amount?: number }
const server = {
  left: { amount: 1000, conversionCount: 1 },
  previewDown: false,
  closed: false,
  currentDown: false,
  holdPreview: false,
  heldPreviews: [] as Array<(response: Response) => void>,
  confirm: lost as () => Response,
  close: lost as () => Response,
  confirms: [] as Sent[],
  closes: [] as Sent[],
  statements: [] as string[],
}
const previewBody = (left = server.left) => ({ success: true, data: {
  affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', ...left, periodFrom: null, periodTo: '2026-10-31T14:59:59.999Z', closeDate: null, paymentDate: null, bankDestination: null,
  breakdown: [{ offerName: '案件A', conversions: 1, unitReward: 1000, subtotal: 1000 }],
} })
const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T14:59:59.999Z' }
const person = { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true }

beforeEach(() => {
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  Object.assign(server, { left: { amount: 1000, conversionCount: 1 }, previewDown: false, closed: false, currentDown: false, holdPreview: false, heldPreviews: [], confirm: lost, close: lost, confirms: [], closes: [], statements: [] })
  setCsrfToken('csrf-test')
  clearApiReadCache()
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    const body = init?.body ? JSON.parse(String(init.body)) as { idempotencyKey?: string; expectedAmount?: number } : {}
    const header = new Headers(init?.headers).get('Idempotency-Key')
    if (pathname === '/api/affiliate-payments/aff-1/confirm') { server.confirms.push({ key: body.idempotencyKey ?? null, amount: body.expectedAmount }); return server.confirm() }
    if (pathname === '/api/affiliate-payments/aff-1/preview') {
      if (server.previewDown) return lost()
      if (server.holdPreview) return new Promise<Response>((resolve) => { server.heldPreviews.push(resolve) })
      return json(previewBody())
    }
    if (pathname === '/api/affiliates/aff-1') return json({ success: true, data: { id: 'aff-1', name: '山田太郎', friendId: null, email: null } })
    if (pathname === '/api/affiliate-statements') { server.statements.push(header ?? ''); return json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }) }
    if (pathname === '/api/affiliate-settlements' && init?.method === 'POST') { server.closes.push({ key: header }); return server.close() }
    if (pathname === '/api/affiliate-settlements/preview') return json({ success: true, data: { lineAccountId: 'acc-1', ...PERIOD, currency: 'JPY', totalAmount: 1000, conversionCount: 1, affiliates: [person], previewVersion: 'a'.repeat(64) } })
    if (pathname === '/api/affiliate-settlements/current') {
      if (server.currentDown) return lost()
      return json({ success: true, data: server.closed ? { settlementId: 'stl-1', state: 'closed', version: 1, closedAt: '2026-10-31T15:00:00Z', totalAmount: 1000, conversionCount: 1, ...PERIOD, batch: null, affiliates: [{ ...person, statementIssued: false }] } : null })
    }
    return json({ success: true, data: [] })
  }))
})
afterEach(async () => {
  for (const release of server.heldPreviews) release(json(previewBody()))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  cleanup(); vi.unstubAllGlobals(); clearApiReadCache(); localStorage.clear()
})

const onConfirmed = vi.fn()
const onClose = vi.fn()
async function openConfirm() {
  onConfirmed.mockReset(); onClose.mockReset()
  render(<AffiliatePaymentConfirmDialog target={{ id: 'aff-1', name: '山田太郎' }} accountId="acc-1" settlement={null} periodTo={null} onClose={onClose} onConfirmed={onConfirmed} />)
  return screen.findByRole('button', { name: /¥1,000 で確定する/ })
}
const unsureNote = /支払いを確定できたか、確認できませんでした。/

it.each([
  ['通信が切れた', lost],
  ['5xx', () => json({ success: false, error: '一時的な不調' }, 503)],
])('支払いの確定で%s時は、できなかったと言わず、残っている報酬を示して同じ鍵で送り直せる', async (_name, answer) => {
  server.confirm = answer
  fireEvent.click(await openConfirm())
  const note = await screen.findByText(/まだ確定していない報酬が ¥1,000 あります/)
  expect(note.textContent).toMatch(unsureNote)
  expect(document.body.textContent).not.toContain('確定できませんでした。内容を')
  expect(onConfirmed).toHaveBeenCalledTimes(1)
  server.confirm = () => json({ success: true, data: { kind: 'duplicate', settlementId: 'stl-9', amount: 1000, conversionCount: 1, closedAt: 'x' } })
  fireEvent.click(screen.getByRole('button', { name: /¥1,000 で確定する/ }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(server.confirms).toHaveLength(2)
  expect(server.confirms[1]!.key).toBe(server.confirms[0]!.key)
})

it('確定できる報酬が残っていなければ、送った内容の結果を同じ鍵で確かめ、済んでいれば明細まで進む', async () => {
  server.confirm = () => { server.left = { amount: 0, conversionCount: 0 }; return lost() }
  fireEvent.click(await openConfirm())
  await screen.findByText(/確定できる報酬は残っていません。/)
  expect(server.statements).toHaveLength(0)
  server.confirm = () => json({ success: true, data: { kind: 'duplicate', settlementId: 'stl-9', amount: 1000, conversionCount: 1, closedAt: 'x' } })
  fireEvent.click(screen.getByRole('button', { name: '確定の結果を確かめる' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(server.confirms[1]).toEqual(server.confirms[0])
  expect(server.statements).toHaveLength(1)
})

it('確かめた結果、この操作では確定していなければそう伝え、もう一度は出さない', async () => {
  server.confirm = () => { server.left = { amount: 0, conversionCount: 0 }; return lost() }
  fireEvent.click(await openConfirm())
  const check = await screen.findByRole('button', { name: '確定の結果を確かめる' })
  server.confirm = () => json({ success: false, code: 'NOTHING_TO_SETTLE', error: '確定できる報酬はありません' }, 409)
  fireEvent.click(check)
  await screen.findByText(/この操作では確定していませんでした/)
  expect(screen.queryByRole('button', { name: '確定の結果を確かめる' })).toBeNull()
  expect(server.statements).toHaveLength(0)
})

it('残っている報酬の金額が変わっていたら、新しい鍵と今の金額で送る', async () => {
  server.confirm = () => { server.left = { amount: 500, conversionCount: 1 }; return lost() }
  fireEvent.click(await openConfirm())
  await screen.findByText(/まだ確定していない報酬が ¥500 あります/)
  fireEvent.click(screen.getByRole('button', { name: /¥500 で確定する/ }))
  await waitFor(() => expect(server.confirms).toHaveLength(2))
  expect(server.confirms[1]!.amount).toBe(500)
  expect(server.confirms[1]!.key).not.toBe(server.confirms[0]!.key)
})

it('確定の後の読み直しもできなければ確定ボタンを出さず、読み直せたら今の状態を示す', async () => {
  const button = await openConfirm()
  server.previewDown = true
  fireEvent.click(button)
  await screen.findByText(/今の状態も読み直せませんでした/)
  expect(screen.queryByRole('button', { name: /で確定する/ })).toBeNull()
  server.previewDown = false
  fireEvent.click(screen.getByRole('button', { name: /もう一度/ }))
  await screen.findByText(/まだ確定していない報酬が ¥1,000 あります/)
})

it('確定の後の読み直しは、送る前に始まった読み取りに相乗りしない', async () => {
  const button = await openConfirm()
  clearApiReadCache()
  server.holdPreview = true
  void api.affiliates.paymentPreview('aff-1', 'acc-1')
  await waitFor(() => expect(server.heldPreviews).toHaveLength(1))
  server.holdPreview = false
  server.confirm = () => { server.left = { amount: 0, conversionCount: 0 }; return lost() }
  fireEvent.click(button)
  await screen.findByText(/確定できる報酬は残っていません。/)
})

it('断られた時は、確認できないとは言わない', async () => {
  server.confirm = () => json({ success: false, code: 'SETTLEMENT_CHANGED', error: '金額が変わりました' }, 409)
  fireEvent.click(await openConfirm())
  await screen.findByText(/支払いを確定できませんでした。内容を読み直してください/)
  expect(screen.queryByText(unsureNote)).toBeNull()
})

const closeNote = /期間を締められたか、確認できませんでした。/
async function openClose() {
  render(
    <AffiliateShell.Provider value={{ tab: 'payment', readonly: false, rolePending: false, narrow: false, accountId: 'acc-1', accountName: '本店LINE', counts: {}, setCount: () => {}, focusAffiliateId: null } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
      <PaymentTab />
    </AffiliateShell.Provider>,
  )
  const open = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(open).toHaveProperty('disabled', false))
  fireEvent.click(open)
  const dialog = await screen.findByRole('dialog')
  return { dialog, submit: within(dialog).getByRole('button', { name: '締める' }) }
}

it('締めの返事が途切れても、台帳で締め済みと分かれば窓を閉じて締めた記録を出す', async () => {
  server.close = () => { server.closed = true; return lost() }
  const { submit } = await openClose()
  fireEvent.click(submit)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(server.closes).toHaveLength(1)
})

it('台帳がまだ締められていなければそう伝え、同じ鍵で送り直せる', async () => {
  const { dialog, submit } = await openClose()
  fireEvent.click(submit)
  const note = await within(dialog).findByText(/この期間はまだ締められていません/)
  expect(note.textContent).toMatch(closeNote)
  expect(dialog.textContent).not.toContain('失敗')
  server.close = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', totalAmount: 1000, conversionCount: 1, version: 1, closedAt: '2026-10-31T15:00:00Z' } })
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  fireEvent.click(submit)
  await screen.findByText(/件を締めました/)
  expect(server.closes[1]!.key).toBe(server.closes[0]!.key)
})

it('台帳も読めなければ締めるを押せず、読み直すと今の状態に進む', async () => {
  const { dialog, submit } = await openClose()
  server.currentDown = true
  fireEvent.click(submit)
  await within(dialog).findByText(/今の状態も読み直せませんでした/)
  expect(submit).toHaveProperty('disabled', true)
  server.currentDown = false
  server.closed = true
  const reread = within(dialog).getByRole('button', { name: '今の状態を読み直す' })
  await waitFor(() => expect(reread).toHaveProperty('disabled', false))
  fireEvent.click(reread)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(server.closes).toHaveLength(1)
})
