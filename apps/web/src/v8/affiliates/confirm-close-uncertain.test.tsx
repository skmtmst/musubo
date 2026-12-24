// @vitest-environment happy-dom
/* 「支払いを確定」「期間を締める」の返事が途切れた時。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliatePaymentConfirmDialog } from './dialogs'
import { AffiliateShell } from './frame'
import PaymentTab from './payment'
import { forgetPaymentConfirmMemory } from './payment-confirm-memory'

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
  settled: { amount: 5000, conversionCount: 3 } as null | { amount: number; conversionCount: number },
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
  deduction: 0 as number | null,
  carried: 0 as number | undefined,
  listed: true,
}
const previewBody = (left = server.left) => ({ success: true, data: {
  affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', ...left, periodFrom: null, periodTo: '2026-10-31T14:59:59.999Z', closeDate: null, paymentDate: null, bankDestination: null,
  breakdown: [{ offerName: '案件A', conversions: 1, unitReward: 1000, subtotal: 1000 }],
} })
const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T14:59:59.999Z' }
const person = { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true }

beforeEach(() => {
  verifiedStaffRole('owner')
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  Object.assign(server, { left: { amount: 1000, conversionCount: 1 }, settled: { amount: 5000, conversionCount: 3 }, previewDown: false, closed: false, currentDown: false, holdPreview: false, heldPreviews: [], confirm: lost, close: lost, confirms: [], closes: [], statements: [], deduction: 0, carried: 0, listed: true })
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
    if (pathname === '/api/affiliate-payments') return server.settled ? json({ success: true, data: [{ affiliateId: 'aff-1', settledReward: server.settled.amount, settledConversions: server.settled.conversionCount }] }) : json({ success: false, error: 'x' }, 503)
    if (pathname === '/api/staff/me') return json({ success: true, data: readStaffIdentity() ?? { id: 'staff-fixture', name: '本人', role: 'owner', permissionKeys: [] } })
    if (pathname === '/api/affiliates/aff-1') return json({ success: true, data: { id: 'aff-1', name: '山田太郎', friendId: null, email: null } })
    if (pathname === '/api/affiliate-statements') { server.statements.push(header ?? ''); return json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }) }
    if (pathname === '/api/affiliate-settlements' && init?.method === 'POST') { server.closes.push({ key: header }); return server.close() }
    if (pathname === '/api/affiliate-settlements/preview') return server.deduction === null ? lost() : json({ success: true, data: { lineAccountId: 'acc-1', ...PERIOD, currency: 'JPY', totalAmount: 1000, conversionCount: 1, carriedDeduction: server.carried === undefined ? undefined : { count: 1, amount: server.carried }, affiliates: server.listed ? [{ ...person, deduction: server.deduction }] : [], previewVersion: 'a'.repeat(64) } })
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
  cleanup(); verifiedStaffRole(null); vi.unstubAllGlobals(); clearApiReadCache(); localStorage.clear(); forgetPaymentConfirmMemory(); sessionStorage.clear()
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

const settleAll = () => { server.left = { amount: 0, conversionCount: 0 }; server.settled = { amount: 6000, conversionCount: 4 }; return lost() }
it.each([
  ['送った分と同じだけ増えていても、この操作の分とは言い切らない', settleAll, /今の確定済みは ¥6,000（4 件）です。窓を開いた時から ¥1,000（1 件）増えています。この操作の分かは、ここでは分かりません。支払いの一覧で確かめてください。この操作では、支払明細とLINEの知らせは出していません/],
  ['増えていなくても、まだ確定されていないとは言い切らない', () => { server.left = { amount: 0, conversionCount: 0 }; return lost() }, /今の確定済みは ¥5,000（3 件）です。窓を開いた時から増えていません。反映が遅れていることもあるので、少し待ってもう一度読み直してください/],
  ['違う額だけ増えていれば、言い切らない', () => { server.left = { amount: 0, conversionCount: 0 }; server.settled = { amount: 5700, conversionCount: 4 }; return lost() }, /窓を開いた時から ¥700（1 件）増えています。この操作の分かは、ここでは分かりません/],
  ['確定済みの金額が読めなければ、読めないと言う', () => { server.left = { amount: 0, conversionCount: 0 }; server.settled = null; return lost() }, /確定済みの金額は読めませんでした/],
])('確定できる報酬が残っていない時、%sと伝え、送り直す口を出さない', async (_name, answer, text) => {
  server.confirm = answer
  fireEvent.click(await openConfirm())
  await screen.findByText(text)
  expect(document.body.textContent).not.toMatch(/確定は済んで|まだ確定されていません/)
  expect(screen.queryByRole('button', { name: /で確定する|結果を確かめる|送り直す/ })).toBeNull()
  expect(server.statements).toHaveLength(0)
})

it('報酬が残っていない時の読み直しは読むだけで、同じ金額の成果が戻っても、本人が金額を見て押すまで確定しない', async () => {
  server.confirm = () => { server.left = { amount: 0, conversionCount: 0 }; return lost() }
  fireEvent.click(await openConfirm())
  const reread = await screen.findByRole('button', { name: '今の状態を読み直す' })
  server.left = { amount: 1000, conversionCount: 1 }
  fireEvent.click(reread)
  await screen.findByRole('button', { name: /¥1,000 で確定する/ })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  expect(server.confirms).toHaveLength(1)
})

const conflict = (code: string) => () => json({ success: false, code, error: 'x' }, 409)
const resend = () => screen.findByRole('button', { name: /先に送った ¥1,000 の確定を送り直す/ })
async function loseThenChange() {
  server.confirm = () => { server.left = { amount: 500, conversionCount: 1 }; return lost() }
  fireEvent.click(await openConfirm())
  await screen.findByText(/まだ確定していない報酬が ¥500 あります。先に送った ¥1,000 の確定が済んだか分かるまで、今の金額では確定できません/)
}

it.each([
  ['済んでいれば、鍵の照合で済んでいたと伝え', 'IDEMPOTENCY_CONFLICT', /先に送った ¥1,000（1 件）の確定は、済んでいました/],
  ['済んでいなければ、内容が変わったと伝え', 'SETTLEMENT_CHANGED', /支払いを確定できませんでした。金額か件数が変わっています/],
])('残っている報酬の金額が変わっていても、同じ鍵と同じ金額の送り直しだけを許す。%s、その後だけ今の金額で確定できる', async (_name, code, text) => {
  await loseThenChange()
  expect(screen.queryByRole('button', { name: /¥500 で確定する/ })).toBeNull()
  server.confirm = conflict(code)
  fireEvent.click(await resend())
  await screen.findByText(text)
  expect(server.confirms[1]).toEqual(server.confirms[0])
  expect(screen.queryByText(unsureNote)).toBeNull()

  server.confirm = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-9', amount: 500, conversionCount: 1, closedAt: 'x' } })
  fireEvent.click(await screen.findByRole('button', { name: /¥500 で確定する/ }))
  await waitFor(() => expect(server.confirms).toHaveLength(3))
  expect(server.confirms[2]!.amount).toBe(500)
  expect(server.confirms[2]!.key).not.toBe(server.confirms[0]!.key)
})

it.each([
  ['閉じて', () => {}],
  ['画面を読み直して', () => forgetPaymentConfirmMemory()],
])('確定できたか分からないまま%s開き直しても、新しい鍵では送らせない', async (_name, between) => {
  fireEvent.click(await openConfirm())
  await screen.findByText(/まだ確定していない報酬が ¥1,000 あります/)
  cleanup()
  between()
  const button = await openConfirm()
  expect(screen.getByText(unsureNote)).toBeTruthy()
  server.confirm = () => json({ success: true, data: { kind: 'duplicate', settlementId: 'stl-9', amount: 1000, conversionCount: 1, closedAt: 'x' } })
  fireEvent.click(button)
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(server.confirms[1]).toEqual(server.confirms[0])

  cleanup()
  await openConfirm()
  expect(screen.queryByText(unsureNote)).toBeNull()
})

it('送り直しが照合の前に断られた時は、済んだか分からないままにし、鍵を替えない', async () => {
  fireEvent.click(await openConfirm())
  await screen.findByText(/まだ確定していない報酬が ¥1,000 あります/)
  server.confirm = () => json({ success: false, error: '回数の上限です' }, 429)
  const button = () => screen.getByRole('button', { name: /¥1,000 で確定する/ })
  fireEvent.click(button())
  await screen.findByText(/先に送った確定が済んだかは、まだ分かりません/)
  expect(screen.getByText(unsureNote)).toBeTruthy()
  await waitFor(() => expect(button()).toHaveProperty('disabled', false))
  fireEvent.click(button())
  await waitFor(() => expect(server.confirms).toHaveLength(3))
  expect(new Set(server.confirms.map((sent) => sent.key)).size).toBe(1)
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

it('確定の後に親の一覧が読む時も、送る前に始まった読み取りに相乗りしない', async () => {
  const button = await openConfirm()
  clearApiReadCache()
  server.holdPreview = true
  void api.affiliates.paymentPreview('aff-1', 'acc-1')
  await waitFor(() => expect(server.heldPreviews).toHaveLength(1))
  server.holdPreview = false
  const parentRead = vi.fn()
  onConfirmed.mockImplementation(() => { void api.affiliates.paymentPreview('aff-1', 'acc-1').then(parentRead) })
  fireEvent.click(button)
  await waitFor(() => expect(parentRead).toHaveBeenCalledTimes(1))
})

it('確定の窓は、1件ずつの確定で起きることだけを書く', async () => {
  await openConfirm()
  const text = screen.getByRole('dialog').textContent ?? ''
  expect(text).toContain('確定すると、この金額で固定されます。')
  expect(text).toContain('1件ずつ確定した分は、振込用CSVに入りません。')
  expect(text).toContain('「支払明細を発行しました。確定額: ¥1,000」と、明細を開くリンクを送ります。')
  expect(text).not.toMatch(/振込用のデータに入ります|お振込みします/)
})

it('本人が押した読み直しも、取得中の古い読み取りに相乗りしない', async () => {
  server.confirm = () => { server.left = { amount: 0, conversionCount: 0 }; return lost() }
  fireEvent.click(await openConfirm())
  const reread = await screen.findByRole('button', { name: '今の状態を読み直す' })
  clearApiReadCache()
  server.holdPreview = true
  void api.affiliates.paymentPreview('aff-1', 'acc-1')
  await waitFor(() => expect(server.heldPreviews).toHaveLength(1))
  server.holdPreview = false
  server.left = { amount: 1000, conversionCount: 1 }
  fireEvent.click(reread)
  await screen.findByText(/まだ確定していない報酬が ¥1,000 あります/)
})

it('確認できない後に押し直して断られたら、確認できないの知らせは消える', async () => {
  fireEvent.click(await openConfirm())
  await screen.findByText(/まだ確定していない報酬が ¥1,000 あります/)
  server.confirm = () => json({ success: false, code: 'SETTLEMENT_CHANGED', error: '金額が変わりました' }, 409)
  fireEvent.click(screen.getByRole('button', { name: /¥1,000 で確定する/ }))
  await screen.findByText(/支払いを確定できませんでした。金額か件数が変わっています/)
  expect(screen.queryByText(unsureNote)).toBeNull()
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
  await within(dialog).findByText(/読み直したところ、まだ締められていません/)
  expect(within(dialog).getByText(closeNote)).toBeTruthy()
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

const DEDUCTED = (amount: string) => `取り消し分 ${amount} は、この確定では差し引かれません。月末の締めで差し引きます。`
const SHOP_ONLY = 'この店に、差し引ききれていない取り消し分があります。この人の分かは、ここでは分かりません。月末の締めで確かめてください。'
const UNREADABLE = '取り消し分が残っているか、確認できませんでした。残っていても、この確定では差し引かれません。'
/* この人の元の報酬は ¥1,000。差し引きがそれより小さければ、この人の取り消し分は全部引けている。 */
it.each([
  ['この人の残りだけがある', { deduction: 300, carried: 0 }, DEDUCTED('¥300')],
  ['この人の分は引ききれ、ほかの人の残りがある', { deduction: 300, carried: 500 }, DEDUCTED('¥300')],
  ['報酬と同じ額まで引き、店にも残りがある', { deduction: 1000, carried: 500 }, `${DEDUCTED('¥1,000')}これより多く残っているかは、ここでは分かりません。`],
  ['この人が締めの見込みにいなくて、店に残りがある', { listed: false, carried: 500 }, SHOP_ONLY],
  ['見込みを読めない', { deduction: null }, UNREADABLE],
  ['店の残りを返さない古い応答で、この人もいない', { listed: false, carried: undefined }, UNREADABLE],
])('取り消し分の知らせ：%s時は、分かることだけを伝える', async (_name, state, text) => {
  Object.assign(server, state)
  await openConfirm()
  expect(screen.getByText(/取り消し分/).textContent).toBe(`要確認：${text}`)
})

it.each([
  ['店にも残りが無い', { carried: 0 }],
  ['ほかの人の残りだけが店にある', { carried: 500 }],
  ['この人が見込みにいなくて、店にも残りが無い', { listed: false, carried: 0 }],
])('取り消し分の知らせ：この人の残りが0で、%s時は出さない', async (_name, state) => {
  Object.assign(server, state)
  await openConfirm()
  expect(screen.queryByText(/取り消し分/)).toBeNull()
})
