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
import AffiliateDrawer from './drawer'
import { forgetPaymentConfirmMemory } from './payment-confirm-memory'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const lost = () => { throw new TypeError('Failed to fetch') }
type Sent = { key: string | null; amount?: number; version?: string; account?: string }
type Settled = { amount: number; conversionCount: number; targetVersion: string; closedAt: string; statement: null | { id: string }; notificationStatus?: string }
const server = {
  left: { amount: 1000, conversionCount: 1 },
  version: 'v1',
  /** 確定の鍵ごとの、済んだ記録。 */
  records: {} as Record<string, Settled>,
  recordsDown: false,
  recordReads: 0,
  previewDown: false,
  closed: false,
  currentDown: false,
  holdPreview: false,
  heldPreviews: [] as Array<(response: Response) => void>,
  confirm: lost as () => Response | Promise<Response>,
  close: lost as () => Response,
  confirms: [] as Sent[],
  closes: [] as Sent[],
  statements: [] as string[],
  statement: null as null | (() => Response),
  deduction: 0 as number | null,
  carried: 0 as number | undefined,
  listed: true,
}
const previewBody = (left = server.left) => ({ success: true, data: {
  affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', ...left, targetVersion: server.version, periodFrom: null, periodTo: '2026-10-31T14:59:59.999Z', closeDate: null, paymentDate: null, bankDestination: null,
  breakdown: [{ offerName: '案件A', conversions: 1, unitReward: 1000, subtotal: 1000 }],
} })
const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T14:59:59.999Z' }
const person = { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true }

beforeEach(() => {
  verifiedStaffRole('owner')
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  Object.assign(server, { left: { amount: 1000, conversionCount: 1 }, version: 'v1', records: {}, recordsDown: false, recordReads: 0, previewDown: false, closed: false, currentDown: false, holdPreview: false, heldPreviews: [], confirm: lost, close: lost, confirms: [], closes: [], statements: [], statement: null, deduction: 0, carried: 0, listed: true })
  setCsrfToken('csrf-test')
  clearApiReadCache()
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input))
    const body = init?.body ? JSON.parse(String(init.body)) as { idempotencyKey?: string; expectedAmount?: number; targetVersion?: string; lineAccountId?: string } : {}
    const header = new Headers(init?.headers).get('Idempotency-Key')
    if (pathname === '/api/affiliate-payments/aff-1/confirm') { server.confirms.push({ key: body.idempotencyKey ?? null, amount: body.expectedAmount, version: body.targetVersion, account: body.lineAccountId }); return server.confirm() }
    if (pathname === '/api/affiliate-payments/aff-1/settlements') {
      server.recordReads += 1
      if (server.recordsDown) return lost()
      const record = server.records[searchParams.get('settlementKey') ?? '']
      return json({ success: true, data: { items: record ? [{ ...record, matchesKey: true }] : [], truncated: false } })
    }
    if (pathname === '/api/affiliate-payments/aff-1/preview') {
      if (server.previewDown) return lost()
      if (server.holdPreview) return new Promise<Response>((resolve) => { server.heldPreviews.push(resolve) })
      return json(previewBody())
    }
    if (pathname === '/api/affiliate-payments') return json({ success: true, data: [] })
    if (pathname === '/api/affiliates/aff-1') return json({ success: true, data: { id: 'aff-1', name: '山田太郎', friendId: null, email: null } })
    if (pathname === '/api/affiliate-statements') { server.statements.push(header ?? ''); return server.statement ? server.statement() : json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }) }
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
const missing = /先に送った確定の記録は、まだ見つかりません（処理中のことがあります）/
const confirmButton = (amount = '1,000') => screen.findByRole('button', { name: new RegExp(`¥${amount} で確定する`) })
const noConfirm = () => expect(screen.queryByRole('button', { name: /で確定する/ })).toBeNull()
const recheck = () => screen.findByRole('button', { name: '確定できたか確かめる' })
const conflict = () => json({ success: false, code: 'SETTLEMENT_CHANGED', error: 'x' }, 409)
const created = (amount = 1000) => () => json({ success: true, data: { kind: 'created', settlementId: 'stl-9', amount, conversionCount: 1, closedAt: '2026-10-20T00:00:00.000Z', targetVersion: server.version } })
const EMPTY = { amount: 0, conversionCount: 0 }
/** 確定は済んだのに、返事だけが途切れた。 */
function settleButLose(over: Partial<Settled> = {}) {
  const sent = server.confirms[server.confirms.length - 1]!
  server.records[sent.key!] = { amount: sent.amount!, conversionCount: 1, targetVersion: sent.version!, closedAt: '2026-10-20T00:00:00.000Z', statement: null, ...over }
  server.left = EMPTY
  return lost()
}
function renderConfirm(accountId = 'acc-1') {
  const props = { target: { id: 'aff-1', name: '山田太郎' }, settlement: null, periodTo: null, onClose, onConfirmed }
  const view = render(<AffiliatePaymentConfirmDialog {...props} accountId={accountId} />)
  return { ...view, move: (next: string) => view.rerender(<AffiliatePaymentConfirmDialog {...props} accountId={next} />) }
}
const reopened = [
  ['閉じて', () => {}],
  ['画面を読み直して', () => forgetPaymentConfirmMemory()],
] as const

it.each([
  ['通信が切れた', lost],
  ['5xx', () => json({ success: false, error: '一時的な不調' }, 503)],
])('支払いの確定で%s時は、できなかったと言わず、記録が無いことだけを伝えて同じ鍵で送り直せる', async (_name, answer) => {
  server.confirm = answer
  fireEvent.click(await openConfirm())
  await screen.findByText(missing)
  expect(document.body.textContent).not.toMatch(/確定できませんでした|未到達|届いていません/)
  expect(onConfirmed).toHaveBeenCalledTimes(1)
  server.confirm = created()
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(server.confirms[1]).toEqual(server.confirms[0])
})

it.each([
  ['同じ額の別の成果', { amount: 1000, conversionCount: 1 }],
  ['同じ額の別の件数', { amount: 1000, conversionCount: 2 }],
])('記録が無く、対象が%sに変わっていれば、変わったと伝え、同じ鍵のまま今の版で送る', async (_name, left) => {
  server.confirm = () => { server.version = 'v2'; server.left = left; return lost() }
  fireEvent.click(await openConfirm())
  await screen.findByText(/確定する対象は、送った時から変わっています。今の内容を確かめてから押してください/)
  server.confirm = created()
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(server.confirms).toHaveLength(2))
  expect(server.confirms.map((sent) => sent.version)).toEqual(['v1', 'v2'])
  expect(server.confirms[1]!.key).toBe(server.confirms[0]!.key)
})

it.each(reopened)('確定が済んで報酬が0件になっても、%s開き直せば、読むだけで済んでいたと分かる', async (_name, between) => {
  server.confirm = settleButLose
  server.recordsDown = true
  fireEvent.click(await openConfirm())
  await screen.findByText(/先に送った確定が済んだか、確認できませんでした。確かめられるまで、確定はできません/)
  noConfirm()
  cleanup()
  between()
  renderConfirm()
  const button = await recheck()
  noConfirm()
  server.recordsDown = false
  fireEvent.click(button)
  await screen.findByText(/先に送った支払いは、すでに確定済みでした（¥1,000・1件・.*）。支払明細とLINEの知らせは出ていません。まだこの画面からは出せません/)
  noConfirm()
  expect(screen.queryByRole('button', { name: '確定できたか確かめる' })).toBeNull()
  expect(server.confirms).toHaveLength(1)
  expect(server.statements).toHaveLength(0)
})

it('記録が無く報酬も0件なら、確かめる口だけを出し、成果が戻った時も同じ鍵で送る', async () => {
  server.confirm = () => { server.left = EMPTY; return lost() }
  fireEvent.click(await openConfirm())
  await screen.findByText(/今、確定できる報酬はありません。少し待ってから、もう一度確かめてください/)
  noConfirm()
  server.left = { amount: 1000, conversionCount: 1 }
  fireEvent.click(await recheck())
  const button = await confirmButton()
  expect(server.confirms).toHaveLength(1)
  server.confirm = created()
  fireEvent.click(button)
  await waitFor(() => expect(server.confirms).toHaveLength(2))
  expect(server.confirms[1]!.key).toBe(server.confirms[0]!.key)
})

it('済んでいたと分かった後に別の報酬が残っていれば、新しい鍵で確定できる', async () => {
  server.confirm = () => { try { settleButLose() } catch { server.left = { amount: 500, conversionCount: 1 }; server.version = 'v2' } return lost() }
  fireEvent.click(await openConfirm())
  await screen.findByText(/すでに確定済みでした（¥1,000/)
  server.confirm = created(500)
  fireEvent.click(await confirmButton('500'))
  await waitFor(() => expect(server.confirms).toHaveLength(2))
  expect(server.confirms[1]!.key).not.toBe(server.confirms[0]!.key)
})

it('記録は読めても今の対象を読めなければ、確定させない', async () => {
  const button = await openConfirm()
  server.previewDown = true
  fireEvent.click(button)
  await screen.findByText(missing)
  await recheck()
  noConfirm()
  server.previewDown = false
  fireEvent.click(await recheck())
  await confirmButton()
})

it.each(reopened)('明細とLINEの選択は、%s開き直しても、送った時のまま', async (_name, between) => {
  const button = await openConfirm()
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(button)
  await screen.findByText(missing)
  cleanup()
  between()
  await openConfirm()
  expect(screen.getByRole('checkbox')).toHaveProperty('checked', false)
  server.confirm = created()
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(server.statements).toHaveLength(0)
})

it('新しい版が断られた後に旧い版が確定していたら、最初に押した時の選択で伝える', async () => {
  const button = await openConfirm()
  fireEvent.click(screen.getByRole('checkbox'))
  server.confirm = () => { server.version = 'v2'; return lost() }
  fireEvent.click(button)
  await screen.findByText(/送った時から変わっています/)
  fireEvent.click(screen.getByRole('checkbox'))
  server.confirm = () => { try { settleButLose({ targetVersion: 'v1' }) } catch { /* 旧い版だけが確定した */ } return conflict() }
  fireEvent.click(await confirmButton())
  await screen.findByText(/すでに確定済みでした.*支払明細とLINEの知らせは、出さない選択で送ったので出していません/)
  expect(server.confirms[1]!.key).toBe(server.confirms[0]!.key)
  expect(document.body.textContent).not.toContain('今回の送信では確定していません')
  expect(server.statements).toHaveLength(0)
})

it.each([
  ['知らせた', { statement: { id: 'st-1' }, notificationStatus: 'sent' }, /支払明細を作り、LINEで知らせました/],
  ['知らせが失敗した', { statement: { id: 'st-1' }, notificationStatus: 'failed' }, /支払明細は作りました。LINEの知らせは送れていません/],
  ['知らせが不明', { statement: { id: 'st-1' }, notificationStatus: 'unknown' }, /支払明細は作りました。LINEの知らせが届いたかは、確認できませんでした/],
])('済んでいた確定の明細が、%s状態なら、そのとおりに伝える', async (_name, over, text) => {
  server.confirm = () => settleButLose(over)
  fireEvent.click(await openConfirm())
  await screen.findByText(text)
  expect(document.body.textContent).not.toContain('出ていません')
})

it('済んでいたという返事の後に記録を読めなければ、明細はまだとは言わず、確認できないと伝える', async () => {
  const button = await openConfirm()
  server.recordsDown = true
  server.confirm = () => { server.left = EMPTY; return json({ success: true, data: { kind: 'duplicate', settlementId: 'stl-9', amount: 3000, conversionCount: 3, closedAt: '2026-10-20T00:00:00.000Z', targetVersion: 'v0' } }) }
  fireEvent.click(button)
  await screen.findByText(/すでに確定済みでした（¥3,000・3件・.*）。支払明細とLINEの知らせの状態は、確認できませんでした/)
  expect(document.body.textContent).not.toContain('出ていません')
  expect(server.statements).toHaveLength(0)
})

it('対象が変わったと断られただけなら、確認できないとは言わず、開き直しても同じ鍵で送る', async () => {
  server.confirm = conflict
  fireEvent.click(await openConfirm())
  await screen.findByText(/今回の送信では確定していません/)
  expect(screen.queryByText(missing)).toBeNull()
  cleanup()
  const button = await openConfirm()
  expect(screen.queryByText(missing)).toBeNull()
  fireEvent.click(button)
  await waitFor(() => expect(server.confirms).toHaveLength(2))
  expect(server.confirms[1]!.key).toBe(server.confirms[0]!.key)
})

it('送り直しが照合の前に断られた時は、済んだか分からないままにし、鍵を替えない', async () => {
  fireEvent.click(await openConfirm())
  await screen.findByText(missing)
  server.confirm = () => json({ success: false, error: '回数の上限です' }, 429)
  fireEvent.click(await confirmButton())
  await screen.findByText(/先に送った確定が済んだかは、まだ分かりません/)
  expect(screen.getByText(missing)).toBeTruthy()
  await waitFor(async () => expect(await confirmButton()).toHaveProperty('disabled', false))
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(server.confirms).toHaveLength(3))
  await waitFor(async () => expect(await confirmButton()).toHaveProperty('disabled', false))
  cleanup()
  const button = await openConfirm()
  expect(screen.getByText(missing)).toBeTruthy()
  fireEvent.click(button)
  await waitFor(() => expect(server.confirms).toHaveLength(4))
  expect(new Set(server.confirms.map((sent) => sent.key)).size).toBe(1)
})

it('同じ版を選択だけ変えてもう一度送り、済んでいたと分かったら、最初に押した時の選択で伝える', async () => {
  const button = await openConfirm()
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(button)
  await screen.findByText(missing)
  fireEvent.click(screen.getByRole('checkbox'))
  server.confirm = settleButLose
  fireEvent.click(await confirmButton())
  await screen.findByText(/出さない選択で送ったので出していません/)
})

it('控えは店ごとに持ち、別の店の窓には出さない', async () => {
  fireEvent.click(await openConfirm())
  await screen.findByText(missing)
  cleanup()
  renderConfirm('acc-2')
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(server.confirms).toHaveLength(2))
  expect(server.confirms[1]!.key).not.toBe(server.confirms[0]!.key)
})

it.each([
  ['店を切り替えた', (view: ReturnType<typeof renderConfirm>) => view.move('acc-2')],
  ['画面を離れた', (view: ReturnType<typeof renderConfirm>) => view.unmount()],
])('%s後に確定の返事が届いても、明細とLINEへ進まず、前の店に「確定済み・明細はまだ」と残す', async (_name, leave) => {
  let answer!: (response: Response) => void
  server.confirm = () => new Promise<Response>((resolve) => { answer = resolve })
  onConfirmed.mockReset(); onClose.mockReset()
  const view = renderConfirm()
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(server.confirms).toHaveLength(1))
  leave(view)
  const sent = server.confirms[0]!
  server.records[sent.key!] = { amount: 1000, conversionCount: 1, targetVersion: 'v1', closedAt: '2026-10-20T00:00:00.000Z', statement: null }
  server.left = EMPTY
  await act(async () => { answer(created()()); await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(server.statements).toHaveLength(0)
  expect(onClose).not.toHaveBeenCalled()
  expect(onConfirmed).not.toHaveBeenCalled()

  cleanup()
  renderPayment('acc-2')
  await screen.findByRole('button', { name: /期間を締める/ })
  expect(screen.queryByText(/山田太郎 への支払いは確定しました/)).toBeNull()
  cleanup()
  renderPayment('acc-1')
  await screen.findByText(/山田太郎 への支払いは確定しました。支払明細とLINEの知らせが済んだかは、まだ確かめられていません/)
  fireEvent.click(screen.getByRole('button', { name: '今の状態を確かめる' }))
  await screen.findByText(/すでに確定済みでした（¥1,000・1件・.*）。支払明細とLINEの知らせは出ていません/)
  expect(server.confirms).toHaveLength(1)
  expect(server.statements).toHaveLength(0)
  await waitFor(() => expect(screen.queryByRole('button', { name: '今の状態を確かめる' })).toBeNull())
})

it('報酬が0件になって一覧から消えた人も、支払いの一覧と詳細から確かめられる', async () => {
  server.confirm = () => { server.left = EMPTY; server.listed = false; return lost() }
  fireEvent.click(await openConfirm())
  await recheck()
  cleanup()
  renderPayment('acc-1')
  await screen.findByText(/山田太郎 への支払いを確定できたか、まだ確かめられていません/)
  fireEvent.click(await recheck())
  await within(await screen.findByRole('dialog')).findByText(missing)
  cleanup()
  const affiliate = { id: 'aff-1', name: '山田太郎', code: 'aff-1', isActive: true, createdAt: '2026-10-01T00:00:00Z' } as React.ComponentProps<typeof AffiliateDrawer>['affiliate']
  render(<AffiliateDrawer affiliate={affiliate} accountId="acc-1" readonly={false} startInEdit={false} linkBaseUrl="https://example.invalid" onClose={() => {}} onChanged={() => {}} onStopRequest={() => {}} />)
  fireEvent.click(await recheck())
  await screen.findByText(missing)
  expect(server.confirms).toHaveLength(1)
})

it('明細の返事が途切れたら、確定は済んだと伝え、確認できないと言って明細だけをやり直せる', async () => {
  server.confirm = created()
  server.statement = lost
  fireEvent.click(await openConfirm())
  await screen.findByText(/支払いは確定しました（¥1,000・1件）。支払明細とLINEの知らせが済んだかは、確認できませんでした/)
  noConfirm()
  server.statement = null
  fireEvent.click(screen.getByRole('button', { name: '明細とLINEの知らせだけをやり直す' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(server.confirms).toHaveLength(1)
  expect(server.statements).toHaveLength(2)
  expect(server.statements[1]).toBe(server.statements[0])
})

/** 押す前から取得中の、古い読み取りを1つ残しておく。 */
async function leaveOldRead() {
  clearApiReadCache()
  server.holdPreview = true
  void api.affiliates.paymentPreview('aff-1', 'acc-1')
  await waitFor(() => expect(server.heldPreviews).toHaveLength(1))
  server.holdPreview = false
}

it('確定の後の読み直しは、送る前に始まった読み取りに相乗りしない', async () => {
  const button = await openConfirm()
  await leaveOldRead()
  server.confirm = () => { server.left = EMPTY; return lost() }
  fireEvent.click(button)
  await screen.findByText(/今、確定できる報酬はありません/)
})

it('確定の後に親の一覧が読む時も、送る前に始まった読み取りに相乗りしない', async () => {
  const button = await openConfirm()
  await leaveOldRead()
  const parentRead = vi.fn()
  onConfirmed.mockImplementation(() => { void api.affiliates.paymentPreview('aff-1', 'acc-1').then(parentRead) })
  fireEvent.click(button)
  await waitFor(() => expect(parentRead).toHaveBeenCalledTimes(1))
})

it('本人が押した確かめも、取得中の古い読み取りに相乗りしない', async () => {
  server.confirm = () => { server.left = EMPTY; return lost() }
  fireEvent.click(await openConfirm())
  const button = await recheck()
  await leaveOldRead()
  server.left = { amount: 1000, conversionCount: 1 }
  fireEvent.click(button)
  await confirmButton()
})

it('確定の窓は、1件ずつの確定で起きることだけを書く', async () => {
  await openConfirm()
  const text = screen.getByRole('dialog').textContent ?? ''
  expect(text).toContain('確定すると、この金額で固定されます。')
  expect(text).toContain('1件ずつ確定した分は、振込用CSVに入りません。')
  expect(text).toContain('「支払明細を発行しました。確定額: ¥1,000」と、明細を開くリンクを送ります。')
  expect(text).not.toMatch(/振込用のデータに入ります|お振込みします/)
})

const closeNote = /期間を締められたか、確認できませんでした。/
function renderPayment(accountId: string) {
  render(
    <AffiliateShell.Provider value={{ tab: 'payment', readonly: false, rolePending: false, narrow: false, accountId, accountName: '本店LINE', counts: {}, setCount: () => {}, focusAffiliateId: null } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
      <PaymentTab />
    </AffiliateShell.Provider>,
  )
}
async function openClose() {
  renderPayment('acc-1')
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
