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
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliatePaymentConfirmDialog } from './dialogs'
import { AffiliateShell } from './frame'
import PaymentTab from './payment'
import { SentenceLines } from './unconfirmed-bulk'
import AffiliateDrawer from './drawer'
import { beginClose, forgetCloseMemory, readHeldClose, replaceHeldClose } from './settlement-close-memory'
import { OLD_READ_CASES, REPLY_ORDER_CASES, heldReplies, timeOut } from '@/test-utils/reply-order'
import { forgetPaymentConfirmMemory, readHeldPaymentConfirm, replacePaymentConfirm } from './payment-confirm-memory'

// 今年の日付は年を省いて出す。期待値と同じ2026年に時計を置く。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T03:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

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
  /** 同じ期間の、もっと新しい別の締め。台帳はこちらを返す。 */
  otherClose: null as null | { settlementId: string; totalAmount: number },
  currentDown: false,
  holdPreview: false,
  heldPreviews: [] as Array<(response: Response) => void>,
  confirm: lost as () => Response | Promise<Response>,
  close: lost as () => Response | Promise<Response>,
  /** 締めの今の対象。版は対象が変わるたびに変わる。 */
  period: { totalAmount: 1000, conversionCount: 1, previewVersion: 'a'.repeat(64) },
  confirms: [] as Sent[],
  closes: [] as Sent[],
  statements: [] as string[],
  statement: null as null | (() => Response | Promise<Response>),
  deduction: 0 as number | null,
  carried: 0 as number | undefined,
  returned: 0,
  unsynced: null as { count: number; unfixableCount: number; friendNames: string[] } | null,
  listed: true,
  /** 締めを止めている成果の一覧。null は読めない時。 */
  unsyncedItems: null as null | unknown[],
  retries: 0,
  /** LINEの知らせだけが済んでいない成果。 */
  notices: [] as unknown[],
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
  Object.assign(server, { left: { amount: 1000, conversionCount: 1 }, version: 'v1', records: {}, recordsDown: false, recordReads: 0, previewDown: false, closed: false, otherClose: null, currentDown: false, holdPreview: false, heldPreviews: [], confirm: lost, close: lost, period: { totalAmount: 1000, conversionCount: 1, previewVersion: 'a'.repeat(64) }, confirms: [], closes: [], statements: [], statement: null, deduction: 0, carried: 0, returned: 0, listed: true, unsynced: null, unsyncedItems: null, retries: 0, notices: [] })
  setCsrfToken('csrf-test')
  clearApiReadCache()
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(input))
    const body = init?.body ? JSON.parse(String(init.body)) as { idempotencyKey?: string; expectedAmount?: number; targetVersion?: string; expectedPreviewVersion?: string; lineAccountId?: string } : {}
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
    if (pathname === '/api/staff/me') return json({ success: true, data: readStaffIdentity() ?? { id: 'staff-fixture', name: '本人', role: 'owner', permissionKeys: [] } })
    if (pathname === '/api/affiliates/aff-1') return json({ success: true, data: { id: 'aff-1', name: '山田太郎', friendId: null, email: null } })
    if (pathname === '/api/affiliate-statements') { server.statements.push(header ?? ''); return server.statement ? server.statement() : json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }) }
    if (pathname === '/api/affiliate-settlements' && init?.method === 'POST') { server.closes.push({ key: header, version: body.expectedPreviewVersion, account: body.lineAccountId }); return server.close() }
    if (pathname === '/api/affiliate-settlements/unsynced-rewards' && server.unsyncedItems) return json({ success: true, data: { count: server.unsyncedItems.length, unfixableCount: 0, items: server.unsyncedItems, notices: { count: server.notices.length, items: server.notices } } })
    if (pathname.endsWith('/retry')) { server.retries += 1; server.unsynced = null; server.unsyncedItems = []; server.notices = []; return json({ success: true, data: { eventId: 'ev-1' } }) }
    if (pathname === '/api/affiliate-settlements/preview') return server.deduction === null ? lost() : json({ success: true, data: { lineAccountId: 'acc-1', ...PERIOD, currency: 'JPY', ...server.period, totalReturned: server.returned, unsyncedRewards: server.unsynced ?? undefined, approvalNoticesLeft: server.notices.filter((item) => (item as { kind?: string }).kind !== 'unknown').length, approvalNoticesUnknown: server.notices.filter((item) => (item as { kind?: string }).kind === 'unknown').length, carriedDeduction: server.carried === undefined ? undefined : { count: 1, amount: server.carried }, affiliates: server.listed ? [{ ...person, deduction: server.deduction, returned: server.returned }] : [] } })
    if (pathname === '/api/affiliate-settlements/current') {
      if (server.currentDown) return lost()
      return json({ success: true, data: server.closed ? { settlementId: 'stl-1', state: 'closed', version: 1, closedAt: '2026-10-31T15:00:00Z', totalAmount: 1000, conversionCount: 1, ...PERIOD, batch: null, affiliates: [{ ...person, amount: server.otherClose?.totalAmount ?? 1000, statementIssued: false }], ...server.otherClose } : null })
    }
    return json({ success: true, data: [] })
  }))
})
afterEach(async () => {
  for (const release of server.heldPreviews) release(json(previewBody()))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  cleanup(); clearToastsForTest(); verifiedStaffRole(null); vi.unstubAllGlobals(); clearApiReadCache(); localStorage.clear(); forgetPaymentConfirmMemory(); forgetCloseMemory(); sessionStorage.clear()
})

const onConfirmed = vi.fn()
const onClose = vi.fn()
const onShowSettled = vi.fn()
async function openConfirm() {
  onConfirmed.mockReset(); onClose.mockReset(); onShowSettled.mockReset()
  render(<AffiliatePaymentConfirmDialog target={{ id: 'aff-1', name: '山田太郎' }} accountId="acc-1" settlement={null} periodTo={null} onClose={onClose} onConfirmed={onConfirmed} onShowSettled={onShowSettled} />)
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
  const props = { target: { id: 'aff-1', name: '山田太郎' }, settlement: null, periodTo: null, onClose, onConfirmed, onShowSettled }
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
  await screen.findByText(/先に送った支払いは、すでに確定済みでした（¥1,000・1件・.*）。\s*支払明細とLINEの知らせは出ていません。「確定した支払いを見る」から出せます/)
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
  await screen.findByText(/すでに確定済みでした（¥3,000・3件・.*）。\s*支払明細とLINEの知らせの状態は、確認できませんでした/)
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

const FIXED = /先に送った確定の結果が分かるまで、この選択は変えられません/
const statementBox = () => screen.getByRole('checkbox') as HTMLInputElement
it.each([
  ['出さない', false, '今回作れた'],
  ['出さない', false, '済んでいた'],
  ['出す', true, '今回作れた'],
  ['出す', true, '済んでいた'],
] as const)('同じ版を「%s」で送って返事が切れたら、選択を変えられず、%s（%s）時も最初の選択のとおりにする', async (_name, first, outcome) => {
  const button = await openConfirm()
  expect(statementBox().disabled).toBe(false)
  if (!first) fireEvent.click(statementBox())
  fireEvent.click(button)
  await screen.findByText(FIXED)
  expect(statementBox().disabled).toBe(true)
  statementBox().click()
  expect(statementBox().checked).toBe(first)
  expect(Object.values(readHeldPaymentConfirm('acc-1', 'aff-1')!.choices)).toEqual([first])
  server.confirm = outcome === '今回作れた' ? created() : settleButLose
  fireEvent.click(await confirmButton())
  if (outcome === '今回作れた') await waitFor(() => expect(onClose).toHaveBeenCalled())
  else await screen.findByText(first ? /支払明細とLINEの知らせは出ていません/ : /出さない選択で送ったので出していません/)
  expect(server.statements).toHaveLength(first && outcome === '今回作れた' ? 1 : 0)
})

it('版が変われば選び直せ、送った版ごとの選択で明細を出す', async () => {
  fireEvent.click(await openConfirm())
  await screen.findByText(FIXED)
  server.version = 'v2'
  fireEvent.click(await recheck())
  await screen.findByText(/送った時から変わっています/)
  expect(screen.queryByText(FIXED)).toBeNull()
  fireEvent.click(statementBox())
  server.confirm = created()
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(server.statements).toHaveLength(0)
})

it('別の版で選びを変えた後に対象が元の版へ戻ったら、元の版を最初に送った時の選択で送る', async () => {
  fireEvent.click(await openConfirm())
  await screen.findByText(FIXED)
  server.version = 'v2'
  fireEvent.click(await recheck())
  await screen.findByText(/送った時から変わっています/)
  fireEvent.click(statementBox())
  server.confirm = () => { server.version = 'v1'; return conflict() }
  fireEvent.click(await confirmButton())
  await screen.findByText(FIXED)
  expect(statementBox().checked).toBe(true)
  server.confirm = created()
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(server.statements).toHaveLength(1))
})

it('閉じて開いた窓で版が違えば、最後の選択を初めの値にし、選び直せる', async () => {
  const button = await openConfirm()
  fireEvent.click(statementBox())
  server.confirm = () => { server.version = 'v2'; return lost() }
  fireEvent.click(button)
  await screen.findByText(/送った時から変わっています/)
  cleanup()
  await openConfirm()
  expect(statementBox().checked).toBe(false)
  expect(statementBox().disabled).toBe(false)
})

it('控えは、鍵と操作の番号のどちらが違っても、書かず消さない', () => {
  const held = { key: 'k', operation: 'o', statementKey: 's', name: '山田太郎', version: 'v1', choices: { v1: true }, unsure: true }
  expect(replacePaymentConfirm('acc-1', 'aff-1', null, held)).toBe(true)
  for (const expected of [null, { ...held, key: 'k2' }, { ...held, operation: 'o2' }]) {
    expect(replacePaymentConfirm('acc-1', 'aff-1', expected, null)).toBe(false)
    expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toEqual(held)
  }
  expect(replacePaymentConfirm('acc-1', 'aff-1', held, null)).toBe(true)
  expect(replacePaymentConfirm('acc-1', 'aff-1', held, held)).toBe(false)
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toBeNull()
})

/** 返事を手で返せる要求。 */
function pending() {
  let answer!: (response: Response) => void
  const wait = new Promise<Response>((resolve) => { answer = resolve })
  return { ask: () => wait, answer: (make: () => Response) => act(async () => {
    let response: Response
    try { response = make() } catch { response = json({ success: false }, 503) }
    answer(response)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }) }
}
const refused = () => json({ success: false, error: '断り' }, 403)
const line = (notificationStatus: string, notificationRetryable = false) => () => json({ success: true, data: { id: 'st-1' }, notificationStatus, notificationRetryable })
type Reply = readonly [name: string, step: 'confirm' | 'statement', answer: () => Response]
const REPLIES: Reply[] = [
  ['確定：成功', 'confirm', () => created()()],
  ['確定：断り', 'confirm', refused],
  ['確定：版違い', 'confirm', conflict],
  ['確定：途切れ', 'confirm', lost],
  ['明細：成功・LINE成功', 'statement', line('sent')],
  ['明細：断り', 'statement', refused],
  ['明細：途切れ', 'statement', lost],
  ['LINE：失敗（送り直せる）', 'statement', line('failed', true)],
  ['LINE：不明', 'statement', line('unknown')],
]
/** K2 の返事だけが来た時に、控えに残るべきもの。null は控えなし。 */
const AFTER: Record<string, null | 'unsure' | 'confirmed' | 'refused'> = {
  '確定：成功': null, '確定：断り': null, '確定：版違い': 'refused', '確定：途切れ': 'unsure', '明細：成功・LINE成功': null,
  '明細：断り': 'confirmed', '明細：途切れ': 'confirmed', 'LINE：失敗（送り直せる）': 'confirmed', 'LINE：不明': null,
}
const PAIRS = REPLIES.flatMap((first) => REPLIES.flatMap((second) => (['K1が先', 'K2が先'] as const).map((order) => [first[0], second[0], order, first, second] as const)))
/** 押して、指定した段の返事を待っている所まで進める。 */
async function sendUntil(step: Reply[1]) {
  const wait = pending()
  const [confirms, statements] = [server.confirms.length, server.statements.length]
  server.confirm = step === 'confirm' ? wait.ask : created()
  server.statement = step === 'statement' ? wait.ask as () => Promise<Response> : null
  fireEvent.click(await screen.findByRole('button', { name: /で確定する/ }))
  await waitFor(() => expect(step === 'confirm' ? server.confirms.length : server.statements.length).toBe((step === 'confirm' ? confirms : statements) + 1))
  return wait
}

it.each(PAIRS)('別の報酬を新しい鍵で送った後に、前の鍵の返事が届いても控えを触らない（前「%s」・後「%s」・%s）', async (_first, secondName, order, first, second) => {
  const view = renderConfirm()
  const k1 = await sendUntil(first[1])
  view.unmount()
  const key1 = server.confirms[0]!.key!
  server.records[key1] = { amount: 1000, conversionCount: 1, targetVersion: 'v1', closedAt: '2026-10-20T00:00:00.000Z', statement: null }
  server.version = 'v2'
  renderConfirm()
  await screen.findByText(/すでに確定済みでした（¥1,000/)
  const k2 = await sendUntil(second[1])
  const key2 = server.confirms[1]!.key!
  expect(key2).not.toBe(key1)
  const during = readHeldPaymentConfirm('acc-1', 'aff-1')
  expect(during?.key).toBe(key2)
  if (order === 'K1が先') {
    await k1.answer(first[2])
    expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toEqual(during)
  }
  await k2.answer(second[2])
  if (order === 'K2が先') await k1.answer(first[2])
  const after = readHeldPaymentConfirm('acc-1', 'aff-1')
  const expected = AFTER[secondName]
  if (expected === null) expect(after).toBeNull()
  else expect(after).toMatchObject({ key: key2, unsure: expected === 'unsure' })
  expect(Boolean(after?.confirmed)).toBe(expected === 'confirmed')
  forgetPaymentConfirmMemory()
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toEqual(after)
})

it.each(REPLIES.filter(([, step]) => step === 'confirm'))('同じ鍵で2回目を送った後に、1回目の返事（%s）が届いても、2回目の控えを触らない', async (_name, _step, answer) => {
  const view = renderConfirm()
  const once = await sendUntil('confirm')
  view.unmount()
  renderConfirm()
  await screen.findByText(missing)
  await sendUntil('confirm')
  expect(server.confirms[1]!.key).toBe(server.confirms[0]!.key)
  const during = readHeldPaymentConfirm('acc-1', 'aff-1')
  await once.answer(answer)
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toEqual(during)
  expect(server.statements).toHaveLength(0)
})

it('窓を開いた後に控えが別の操作に替わっていたら、送らずに今の控えから確かめ直す', async () => {
  const button = await openConfirm()
  const other = { key: 'other-key', operation: 'other', statementKey: 's', name: '山田太郎', version: 'v0', choices: { v0: false }, unsure: true }
  expect(replacePaymentConfirm('acc-1', 'aff-1', null, other)).toBe(true)
  fireEvent.click(button)
  await screen.findByText(/送った時から変わっています/)
  expect(server.confirms).toHaveLength(0)
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toEqual(other)
  fireEvent.click(await confirmButton())
  await waitFor(() => expect(server.confirms[0]?.key).toBe('other-key'))
})

/** 人を替えられる窓。親と同じく、閉じる時は target を null にする。 */
function renderSwitchable() {
  const props = { accountId: 'acc-1', settlement: null, periodTo: null, onClose, onConfirmed, onShowSettled }
  const view = render(<AffiliatePaymentConfirmDialog {...props} target={{ id: 'aff-1', name: '山田太郎' }} />)
  return (target: { id: string; name: string } | null) => view.rerender(<AffiliatePaymentConfirmDialog {...props} target={target} />)
}

it('対象が変わったと断られた後の読み直し中に窓を替えたら、前の知らせを新しい窓へ出さない', async () => {
  const show = renderSwitchable()
  const button = await confirmButton()
  server.confirm = () => { server.holdPreview = true; return conflict() }
  fireEvent.click(button)
  await waitFor(() => expect(server.heldPreviews).toHaveLength(1))
  server.holdPreview = false
  clearApiReadCache()
  show(null)
  show({ id: 'aff-1', name: '山田太郎' })
  await screen.findByRole('checkbox')
  await act(async () => { server.heldPreviews[0]!(json(previewBody())); await new Promise((resolve) => setTimeout(resolve, 20)) })
  await confirmButton()
  expect(document.body.textContent).not.toContain('今回の送信では確定していません')
})

it('明細の返事を待つ間に窓を替えたら、前の明細の誤りを新しい窓の欄へ出さない', async () => {
  const show = renderSwitchable()
  await confirmButton()
  const wait = await sendUntil('statement')
  show(null)
  server.version = 'v2'
  show({ id: 'aff-1', name: '山田太郎' })
  await screen.findByRole('checkbox')
  await wait.answer(() => json({ success: false, error: 'x', fieldErrors: { issueStatement: '前の窓の誤り' } }, 400))
  expect(document.body.textContent).not.toContain('前の窓の誤り')
  expect(onClose).not.toHaveBeenCalled()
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
  onConfirmed.mockReset(); onClose.mockReset(); onShowSettled.mockReset()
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
  await screen.findByText(/すでに確定済みでした（¥1,000・1件・.*）。\s*支払明細とLINEの知らせは出ていません/)
  expect(server.confirms).toHaveLength(1)
  expect(server.statements).toHaveLength(0)
  await waitFor(() => expect(screen.queryByRole('button', { name: '今の状態を確かめる' })).toBeNull())
})

it('支払いの一覧から、済んでいた確定を開いて明細の状態を見られ、店を切り替えたら閉じる', async () => {
  server.confirm = lost
  fireEvent.click(await openConfirm())
  await screen.findByText(missing)
  cleanup()
  try { settleButLose() } catch { /* 返事だけが途切れた */ }
  const page = renderPayment('acc-1')
  fireEvent.click(await recheck())
  fireEvent.click(await screen.findByRole('button', { name: '確定した支払いを見る' }))
  const drawer = await screen.findByRole('dialog')
  await within(drawer).findByText('¥1,000（1 件）')
  expect(within(drawer).getByText('山田太郎')).toBeTruthy()
  expect(server.statements).toHaveLength(0)
  page.move('acc-2')
  await waitFor(() => expect(screen.queryByText('¥1,000（1 件）')).toBeNull())
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('確定の権限が無い担当者には、一覧の知らせの確かめるボタンも押せない形にする', async () => {
  fireEvent.click(await openConfirm())
  await screen.findByText(missing)
  cleanup()
  verifiedStaffRole('staff')
  renderPayment('acc-1')
  const button = await recheck()
  expect(button.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(button)
  expect(screen.queryByRole('dialog')).toBeNull()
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

it('紹介者の詳細の「支払い」では、今回の締めと確定した支払いを共通の詳細の並びに置き、同じ間隔で分ける', async () => {
  const affiliate = { id: 'aff-1', name: '山田太郎', code: 'aff-1', isActive: true, createdAt: '2026-10-01T00:00:00Z' } as React.ComponentProps<typeof AffiliateDrawer>['affiliate']
  render(<AffiliateDrawer affiliate={affiliate} accountId="acc-1" readonly={false} startInEdit={false} startInPayment linkBaseUrl="https://example.invalid" onClose={() => {}} onChanged={() => {}} onStopRequest={() => {}} />)
  const settled = await screen.findByRole('region', { name: '確定した支払い' })
  const current = screen.getByRole('region', { name: '今回の締め' })
  // 共通の詳細の並びの直下に置けば、並びの間隔がそのまま2つの間に入る。
  expect(current.parentElement).toBe(settled.parentElement)
  expect(current.parentElement?.hasAttribute('data-detail-content')).toBe(true)
})

it('明細の返事が途切れたら、確定は済んだと伝え、確認できないと言って明細だけをやり直せる', async () => {
  server.confirm = created()
  server.statement = lost
  fireEvent.click(await openConfirm())
  await screen.findByText(/支払いは確定しました（¥1,000・1件）。\s*支払明細とLINEの知らせが済んだかは、確認できませんでした/)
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
function renderPayment(accountId: string, readonly = false) {
  const page = (id: string) => (
    <AffiliateShell.Provider value={{ tab: 'payment', readonly, rolePending: false, narrow: false, accountId: id, accountName: '本店LINE', counts: {}, setCount: () => {}, focusAffiliateId: null } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
      <PaymentTab />
    </AffiliateShell.Provider>
  )
  const view = render(page(accountId))
  return { move: (next: string) => view.rerender(page(next)) }
}
async function openClose() {
  const page = renderPayment('acc-1')
  const open = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(open).toHaveProperty('disabled', false))
  fireEvent.click(open)
  const dialog = await screen.findByRole('dialog')
  return { page, dialog, submit: within(dialog).getByRole('button', { name: '締める' }) }
}

it('締めの返事が途切れても、台帳で締め済みと分かれば窓を閉じて締めた記録を出す', async () => {
  server.close = () => { server.closed = true; return lost() }
  const { submit } = await openClose()
  fireEvent.click(submit)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(server.closes).toHaveLength(1)
})

it('台帳に記録が無くても、締めていないとは言わず、送った時の額のまま同じ鍵で送り直せる', async () => {
  const { dialog, submit } = await openClose()
  fireEvent.click(submit)
  server.period = { totalAmount: 700, conversionCount: 1, previewVersion: 'b'.repeat(64) }
  await within(dialog).findByText('締めた記録は、まだ見つかりません。')
  expect(within(dialog).getByText(closeNote)).toBeTruthy()
  expect(within(dialog).getByText('少し待って、読み直してください。')).toBeTruthy()
  expect(within(dialog).getByText('¥1,000')).toBeTruthy()
  await screen.findByText('締めたか確認中です')
  expect(document.body.textContent).not.toMatch(/締められていません|締めていません/)
  expect(dialog.textContent).not.toContain('失敗')
  server.close = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', totalAmount: 1000, conversionCount: 1, version: 1, closedAt: '2026-10-31T15:00:00Z' } })
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  fireEvent.click(submit)
  await screen.findByText(/件を締めました/)
  expect(server.closes[1]).toEqual(server.closes[0])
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

const refuseClose = (code: string) => () => json({ success: false, code, error: '締める成果か差し引きが変わりました。何も締めていません' }, 409)
const closedNow = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', totalAmount: 700, conversionCount: 1, version: 1, closedAt: '2026-10-31T15:00:00Z' } })

it('締める内容が変わって断られたら、締めていないと伝え、今の額に替えて、同じ鍵と今の版で送り直せる', async () => {
  const { dialog, submit } = await openClose()
  server.close = () => { server.period = { totalAmount: 700, conversionCount: 1, previewVersion: 'b'.repeat(64) }; return refuseClose('VERSION_CONFLICT')() }
  fireEvent.click(submit)
  await within(dialog).findByText('今の内容に替えました。')
  expect(within(dialog).getByText('締める成果か差し引きが変わったため、締めていません。')).toBeTruthy()
  expect(within(dialog).getByText('¥700')).toBeTruthy()
  expect(within(dialog).queryByText('¥1,000')).toBeNull()
  server.close = closedNow
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  fireEvent.click(submit)
  await screen.findByText(/件を締めました/)
  expect(server.closes[1]).toEqual({ ...server.closes[0], version: 'b'.repeat(64) })
})

it('締められる成果が無くなっていたら、そう伝えて締めるを押せない形にする', async () => {
  const { dialog, submit } = await openClose()
  server.close = () => { server.period = { totalAmount: 0, conversionCount: 0, previewVersion: 'c'.repeat(64) }; return refuseClose('NOTHING_TO_CLOSE')() }
  fireEvent.click(submit)
  await within(dialog).findByText('今、締められる成果はありません。')
  expect(submit).toHaveProperty('disabled', true)
})

it('ほかの人が先に締めていて断られたら、窓を閉じて締めた記録を出す', async () => {
  const { submit } = await openClose()
  server.close = () => { server.closed = true; return refuseClose('NOTHING_TO_CLOSE')() }
  fireEvent.click(submit)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([
  ['閉じて', () => {}],
  ['画面を読み直して', () => forgetCloseMemory()],
])('返事が途切れた締めは、%s開き直しても同じ鍵で送り、済んだ後は別の鍵にする', async (_name, between) => {
  const first = await openClose()
  fireEvent.click(first.submit)
  await within(first.dialog).findByText('締めた記録は、まだ見つかりません。')
  for (const answer of [closedNow, closedNow]) {
    cleanup()
    between()
    server.close = answer
    const again = await openClose()
    expect(Boolean(within(again.dialog).queryByText(closeNote))).toBe(server.closes.length === 1)
    fireEvent.click(again.submit)
    await screen.findByText(/件を締めました/)
  }
  expect(server.closes[1]!.key).toBe(server.closes[0]!.key)
  expect(server.closes[2]!.key).not.toBe(server.closes[0]!.key)
})

it.each([
  ['締めた返事', closedNow],
  ['断る返事', refuseClose('VERSION_CONFLICT')],
  ['途切れた返事', () => json({ success: false, error: 'x' }, 503)],
])('店を替えた後に届いた%sは、次の店にも、元の店へ戻った画面にも出さない', async (_name, answer) => {
  const { page, submit } = await openClose()
  let release!: (response: Response) => void
  server.close = () => new Promise<Response>((resolve) => { release = resolve })
  fireEvent.click(submit)
  await waitFor(() => expect(server.closes).toHaveLength(1))
  page.move('acc-2')
  await screen.findByText('まだ締めていません')
  expect(screen.queryByRole('dialog')).toBeNull()
  page.move('acc-1')
  await screen.findByText('締めたか確認中です')
  const open = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(open).toHaveProperty('disabled', false))
  fireEvent.click(open)
  const dialog = await screen.findByRole('dialog')
  const before = dialog.textContent
  await act(async () => { release(answer()); await new Promise((resolve) => setTimeout(resolve, 20)) })
  expect(screen.getByRole('dialog').textContent).toBe(before)
  expect(within(dialog).getByText(closeNote)).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: '締める' })).toHaveProperty('disabled', false)
})

/** 前に送った 1,000 円の締めが、記録を読んだ後に成立し、その後に 700 円の成果が増えた。 */
const ORIGINAL = { kind: 'duplicate', settlementId: 'stl-1', totalAmount: 1000, conversionCount: 1, version: 1, closedAt: '2026-10-31T15:00:00Z' }
async function closeLandsLate() {
  const { page, dialog, submit } = await openClose()
  fireEvent.click(submit)
  await within(dialog).findByText('締めた記録は、まだ見つかりません。')
  server.period = { totalAmount: 700, conversionCount: 2, previewVersion: 'b'.repeat(64) }
  server.close = () => json({ success: true, data: ORIGINAL })
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  return { page, dialog, submit }
}

it('途切れた締めが後から済み、別の成果が増えていても、済んだ締めの額と記録だけを明細の対象にする', async () => {
  const { submit } = await closeLandsLate()
  render(<ToastHost />)
  server.closed = true
  fireEvent.click(submit)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(screen.getByText('10/01〜10/31 は、前に送った操作で締めてありました（¥1,000・1 件）。')).toBeTruthy()
  expect(server.closes[1]).toEqual(server.closes[0])
  expect(document.body.textContent).not.toContain('締めの記録を追記しました')
  fireEvent.click(await screen.findByRole('button', { name: '支払明細をまとめて出す' }))
  const issue = await screen.findByRole('dialog')
  expect(issue.textContent).toContain('¥1,000')
  expect(issue.textContent).not.toContain('¥700')
})

it('済んだ締めの記録をまだ読めなければ、元の額と件数を出したまま、明細へも次の締めへも進ませない', async () => {
  await closeLandsLate()
  cleanup()
  const { dialog, submit } = await openClose()
  expect(within(dialog).getByText('¥700')).toBeTruthy()
  fireEvent.click(submit)
  await within(dialog).findByText('前に送った操作で、締めてありました（¥1,000・1 件）。')
  await within(dialog).findByText('締めた記録を、まだ読み出せていません。')
  expect(dialog.textContent).toMatch(/10\/01〜10\/31 は締めてあります/)
  expect(within(dialog).getByText('1 件')).toBeTruthy()
  expect(within(dialog).getByText('¥1,000')).toBeTruthy()
  expect(dialog.textContent).not.toContain('¥700')
  expect(dialog.textContent).toContain('締めた時の額で固定されています')
  expect(dialog.textContent).not.toContain('締めると、')
  expect(within(dialog).queryByRole('button', { name: /^(締める|やめる)$/ })).toBeNull()
  expect(within(dialog).getByText('閉じる').closest('button')).toHaveProperty('disabled', false)
  expect(screen.queryByText('締めました')).toBeNull()
  const issue = screen.getByRole('button', { name: '支払明細をまとめて出す' })
  expect(issue.getAttribute('aria-disabled') === 'true' || (issue as HTMLButtonElement).disabled).toBe(true)
  server.closed = true
  const reread = within(dialog).getByRole('button', { name: '今の状態を読み直す' })
  await waitFor(() => expect(reread).toHaveProperty('disabled', false))
  fireEvent.click(reread)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(server.closes).toHaveLength(2)
})

it('結果が分からない間に、締めと関係の無い理由で断られても、分からないままにして鍵を替えない', async () => {
  const { dialog, submit } = await closeLandsLate()
  server.close = () => json({ success: false, error: '回数の上限です' }, 429)
  fireEvent.click(submit)
  await waitFor(() => expect(server.closes).toHaveLength(2))
  await within(dialog).findByText(closeNote)
  cleanup()
  const again = await openClose()
  expect(within(again.dialog).getByText(closeNote)).toBeTruthy()
  fireEvent.click(again.submit)
  await waitFor(() => expect(server.closes).toHaveLength(3))
  expect(new Set(server.closes.map((sent) => sent.key)).size).toBe(1)
})

it('一度も途切れていない締めが、締めと関係の無い理由で断られただけなら、確認中とは言わない', async () => {
  server.close = () => json({ success: false, error: '権限がありません' }, 403)
  const { dialog, submit } = await openClose()
  fireEvent.click(submit)
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  expect(within(dialog).queryByText(closeNote)).toBeNull()
  cleanup()
  expect(within((await openClose()).dialog).queryByText(closeNote)).toBeNull()
})

it('初めての締めに、締めていないと答えが返ったら、次に開く窓では確認中とは言わない', async () => {
  const { dialog, submit } = await openClose()
  server.period = { totalAmount: 700, conversionCount: 2, previewVersion: 'b'.repeat(64) }
  server.close = refuseClose('VERSION_CONFLICT')
  fireEvent.click(submit)
  await within(dialog).findByText('今の内容に替えました。')
  expect(within(dialog).getByText('¥700')).toBeTruthy()
  cleanup()
  expect(within((await openClose()).dialog).queryByText(closeNote)).toBeNull()
})

const earlierNote = '前に送った締めが済んだかは、まだ確認できません。'
it.each([
  ['対象が変わった', 'VERSION_CONFLICT', 700, '押しても、二重には締めません。'],
  ['締める成果が無い', 'NOTHING_TO_CLOSE', 0, '今、締められる成果はありません。'],
  ['成果が多すぎる', 'TOO_MANY_TO_CLOSE', 700, '担当へ連絡してください。'],
  ['差し引きの残りがある', 'DEDUCTION_LEFT', 700, '担当へ連絡してください。'],
  ['反映が終わっていない成果がある', 'REWARD_SYNC_LEFT', 700, 'ページを読み直して確かめてください。'],
])('前の締めが分からない間に次が断られても（%s）、締めていないとは言わず、分からないまま残し、後から済んだ記録を出す', async (_name, code, totalAmount, text) => {
  const { dialog, submit } = await closeLandsLate()
  const { key } = server.closes[0]!
  server.period = { totalAmount, conversionCount: totalAmount ? 2 : 0, previewVersion: 'b'.repeat(64) }
  server.close = refuseClose(code)
  fireEvent.click(submit)
  await within(dialog).findByText(text)
  expect(within(dialog).getByText(earlierNote)).toBeTruthy()
  expect(dialog.textContent).not.toMatch(/締めていません|締めてあります/)
  expect(Boolean(within(dialog).queryByRole('button', { name: '締める' }))).toBe(!['TOO_MANY_TO_CLOSE', 'DEDUCTION_LEFT', 'REWARD_SYNC_LEFT'].includes(code))
  expect(readHeldClose('acc-1', PERIOD)).toMatchObject({ key, unsure: true })
  await screen.findByText('締めたか確認中です')
  server.closed = true
  const reread = within(dialog).getByRole('button', { name: '今の状態を読み直す' })
  await waitFor(() => expect(reread).toHaveProperty('disabled', false))
  fireEvent.click(reread)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(server.closes).toHaveLength(2)
})

it('前の締めが分からない間に多すぎると断られ、その時に前の締めが済んでいれば、その記録を出す', async () => {
  const { submit } = await closeLandsLate()
  server.close = () => { server.closed = true; return refuseClose('TOO_MANY_TO_CLOSE')() }
  fireEvent.click(submit)
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(screen.queryByRole('dialog')).toBeNull()
})

/** 次の1回だけ、読み取りの返事を送る前の中身のまま止める。 */
async function holdRead(path: string, read: () => Promise<unknown>) {
  const normal = vi.mocked(fetch).getMockImplementation()!
  const stale = await (await normal(`http://x${path}`)).json() as unknown
  let release!: () => void
  vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { release = () => resolve(json(stale)) }))
  const old = read()
  await waitFor(() => expect(release).toBeTruthy())
  return async () => { release(); expect(await old).toEqual(stale) }
}
const holdLedger = () => holdRead('/api/affiliate-settlements/current', () => api.affiliates.settlementCurrent('acc-1', PERIOD))

it.each([
  ['返事が途切れた', lost],
  ['断られた', refuseClose('NOTHING_TO_CLOSE')],
])('締めの%s後の照合は、送る前に始まった台帳の読み取りに相乗りしない', async (_name, answer) => {
  const { submit } = await openClose()
  const release = await holdLedger()
  server.close = () => { server.closed = true; return answer() }
  fireEvent.click(submit)
  await screen.findByText(/に締めた記録を読み出しました/)
  await release()
})

it('本人が押した読み直しも、その前に始まった台帳の読み取りに相乗りしない', async () => {
  const { dialog, submit } = await openClose()
  fireEvent.click(submit)
  await within(dialog).findByText('締めた記録は、まだ見つかりません。')
  const release = await holdLedger()
  server.closed = true
  const reread = within(dialog).getByRole('button', { name: '今の状態を読み直す' })
  await waitFor(() => expect(reread).toHaveProperty('disabled', false))
  fireEvent.click(reread)
  await screen.findByText(/に締めた記録を読み出しました/)
  await release()
})

it('断られた後の今の対象も、送る前に始まった読み取りに相乗りしない', async () => {
  const { dialog, submit } = await openClose()
  const release = await holdRead('/api/affiliate-settlements/preview', () => api.affiliates.settlementPreview('acc-1', PERIOD))
  server.period = { totalAmount: 700, conversionCount: 1, previewVersion: 'b'.repeat(64) }
  server.close = refuseClose('VERSION_CONFLICT')
  fireEvent.click(submit)
  await within(dialog).findByText('今の内容に替えました。')
  expect(within(dialog).getByText('¥700')).toBeTruthy()
  await release()
})

it('同じ期間に別の新しい締めがあれば、前に送った締めの続きとして明細へ進まず、今の締めを示す', async () => {
  const { dialog, submit } = await closeLandsLate()
  server.closed = true
  server.otherClose = { settlementId: 'stl-2', totalAmount: 700 }
  fireEvent.click(submit)
  await within(dialog).findByText('同じ期間に、別の締め（¥700・1 件）もあります。')
  expect(within(dialog).getByText('前に送った操作で、締めてありました（¥1,000・1 件）。')).toBeTruthy()
  expect(within(dialog).getByText('前の締めの明細は、その人の「確定した支払い」から出せます。')).toBeTruthy()
  fireEvent.click(within(dialog).getByText('閉じる'))
  fireEvent.click(await screen.findByRole('button', { name: '支払明細をまとめて出す' }))
  const issue = await screen.findByRole('dialog')
  expect(issue.textContent).toContain('¥700')
  expect(issue.textContent).not.toContain('¥1,000')
})

it('確かめた台帳をそのまま使い、直後に別の締めが増えても、明細の対象を黙って替えない', async () => {
  const { submit } = await closeLandsLate()
  server.closed = true
  fireEvent.click(submit)
  await screen.findByText(/に締めた記録を読み出しました/)
  server.otherClose = { settlementId: 'stl-2', totalAmount: 700 }
  fireEvent.click(await screen.findByRole('button', { name: '支払明細をまとめて出す' }))
  const issue = await screen.findByRole('dialog')
  expect(issue.textContent).toContain('¥1,000')
  fireEvent.click(within(issue).getByRole('button', { name: '支払明細を発行する' }))
  await within(issue).findAllByText(/店または締めの状態が変わりました/)
  expect(server.statements).toHaveLength(0)
})

it('一覧の締めが別の締めに替わったら、替わったことを知らせる', async () => {
  server.closed = true
  server.confirm = created()
  renderPayment('acc-1')
  await screen.findByText(/に締めた記録を読み出しました/)
  expect(screen.queryByText(/別の締めもあります/)).toBeNull()
  server.otherClose = { settlementId: 'stl-2', totalAmount: 700 }
  clearApiReadCache()
  fireEvent.click(await screen.findByRole('button', { name: /操作/ }))
  fireEvent.click(await screen.findByText('明細を見る'))
  fireEvent.click(await confirmButton())
  await screen.findByText(/出していた締め（¥1,000・1 件）から、新しい締め（¥700・1 件）に替えました/)
})

it('成果が多すぎて断られたら、締めていないと言い、押し直させない', async () => {
  const { dialog, submit } = await openClose()
  server.close = refuseClose('TOO_MANY_TO_CLOSE')
  fireEvent.click(submit)
  await within(dialog).findByText('成果が多すぎて、一度に締められません。')
  expect(within(dialog).getByText('何も締めていません。')).toBeTruthy()
  expect(within(dialog).getByText('担当へ連絡してください。')).toBeTruthy()
  expect(within(dialog).queryByRole('button', { name: '締める' })).toBeNull()
  fireEvent.click(within(dialog).getByText('閉じる'))
  await screen.findByText('まだ締めていません')
})

it.each([
  ['人数と額', { affiliateCount: 2, amount: 1100 }, true],
  ['中身の無い返事', undefined, false],
  ['額だけ無い返事', { affiliateCount: 2 }, false],
])('もう一度返す分があって断られたら、内容が変わったとは言わず、理由を出して押し直させない（%s）', async (_name, data, known) => {
  const { dialog, submit } = await openClose()
  server.close = () => json({ success: false, code: 'DEDUCTION_LEFT', error: 'x', data }, 409)
  fireEvent.click(submit)
  await within(dialog).findByText('まだ締められません。')
  expect(dialog.textContent).toContain('差し引いた分を、もう一度返す必要がある人がいるため、まだ締められません。')
  expect(within(dialog).getByText('何も締めていません。')).toBeTruthy()
  expect(Boolean(within(dialog).queryByText('対象は 2 人、¥1,100 です。'))).toBe(known)
  expect(/対象は/.test(dialog.textContent ?? '')).toBe(known)
  expect(dialog.textContent).not.toMatch(/変わった|替えました/)
  expect(within(dialog).queryByRole('button', { name: '締める' })).toBeNull()
  fireEvent.click(within(dialog).getByText('閉じる'))
  await screen.findByText('まだ締めていません')
})

const FIX = /「成果承認」のタブの「よく使う絞り込み」で、「認めなかった」か「認めた」を選びます。その成果の「…」から［残りの処理をやり直す］を押してください。/
const CONTACT = '運営へお問い合わせください。'
it.each([
  ['直せる物だけ', { count: 2, unfixableCount: 0, friendNames: ['田中', '佐藤'] }, ['成果承認から直せるのは 2 件です。', '対象：田中、佐藤', '終わると締められます。'], true],
  ['名前より多い件数', { count: 5, unfixableCount: 0, friendNames: ['田中', '佐藤', '鈴木'] }, ['対象：田中、佐藤、鈴木 ほか 2 件'], true],
  ['直せない物が混ざる', { count: 3, unfixableCount: 2, friendNames: ['田中'] }, ['成果承認から直せるのは 1 件です。', '対象：田中', 'ほかの 2 件は、この画面からは直せません。', CONTACT], true],
  ['直せない物だけ', { count: 2, unfixableCount: 2, friendNames: [] }, ['残りの 2 件は、この画面からは直せません。', CONTACT], false],
  ['名前の無い返事', { count: 1, unfixableCount: 0 }, ['成果承認から直せるのは 1 件です。'], true],
  ['直せるか分からない返事', { count: 1 }, ['ページを読み直して確かめてください。'], false],
  ['中身の無い返事', undefined, ['ページを読み直して確かめてください。'], false],
])('反映が終わっていない成果があって断られたら、理由と、直せる分だけの直し方を出して押し直させない（%s）', async (_name, data, lines, fixable) => {
  const { dialog, submit } = await openClose()
  server.close = () => json({ success: false, code: 'REWARD_SYNC_LEFT', error: 'x', data }, 409)
  fireEvent.click(submit)
  await within(dialog).findByText('まだ締められません。')
  expect(dialog.textContent).toContain('取り消しか承認の反映が終わっていない成果があるため、まだ締められません。')
  for (const line of ['何も締めていません。', ...lines]) expect(await within(dialog).findByText(line)).toBeTruthy()
  expect(FIX.test(dialog.textContent ?? '')).toBe(fixable)
  expect(Boolean(within(dialog).queryByText('終わると締められます。'))).toBe(fixable && !lines.includes(CONTACT))
  expect(dialog.textContent).not.toMatch(/変わった|替えました|担当へ/)
  expect(within(dialog).queryByRole('button', { name: '締める' })).toBeNull()
  fireEvent.click(within(dialog).getByText('閉じる'))
  await screen.findByText('まだ締めていません')
})

it('知らせは1文ごとに行を替え、「、」で続く部分だけ同じ行に並べる', () => {
  const { container } = render(<SentenceLines sentences={['理由があるため、', '締められません。', '対象：田中', '何も締めていません。']} />)
  expect(container.innerHTML.replace(/ class="[^"]*"/g, '')).toBe('<span>理由があるため、</span><span>締められません。</span><br><span>対象：田中</span><br><span>何も締めていません。</span>')
})

it.each([
  ['直せる', { count: 1, unfixableCount: 0, friendNames: ['田中'] }, '対象：田中'],
  ['直せない', { count: 1, unfixableCount: 1, friendNames: [] }, CONTACT],
])('見込みで反映の残り（%s）が分かれば、理由と次にすることを出し、［期間を締める］を押せなくする', async (_name, unsynced, text) => {
  server.unsynced = unsynced
  renderPayment('acc-1')
  await screen.findByText(text)
  const open = screen.getByRole('button', { name: /期間を締める/ })
  expect(open).toHaveProperty('disabled', true)
  expect(open.getAttribute('title')).toBe('反映が終わっていない成果があります')
  expect(Boolean(screen.queryByText('終わると締められます。'))).toBe(unsynced.unfixableCount === 0)
})

it('閲覧のみの人には、反映の残りの理由だけを出し、押せない操作は案内しない', async () => {
  server.unsynced = { count: 1, unfixableCount: 0, friendNames: ['田中'] }
  renderPayment('acc-1', true)
  await screen.findByText('まだ締められません。')
  expect(screen.queryByText(/残りの処理をやり直す|対象：/)).toBeNull()
})

const UNSYNCED_ITEM = { eventId: 'ev-1', affiliateName: '山田太郎', amount: 1200, occurredAt: '2026-10-05T03:00:00.000Z', kind: 'reversal', friendName: '田中', place: 'here', fixable: true }
const retryOne = async (within_: ReturnType<typeof within>) => {
  fireEvent.click(await within_.findByRole('button', { name: /残りの処理をやり直す/ }))
  const confirm = await screen.findByRole('dialog', { name: '残りの処理をやり直しますか？' })
  await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'やり直す' })) })
  expect(server.retries).toBe(1)
}
it('見込みの知らせの中でやり直すと、知らせが消えて［期間を締める］を押せる', async () => {
  Object.assign(server, { unsynced: { count: 1, unfixableCount: 0, friendNames: ['田中'] }, unsyncedItems: [UNSYNCED_ITEM] })
  renderPayment('acc-1')
  await retryOne(within(document.body))
  await waitFor(() => expect(screen.getByRole('button', { name: /期間を締める/ })).toHaveProperty('disabled', false))
  expect(screen.queryByText('まだ締められません。')).toBeNull()
})

it.each([['締める前', false], ['締めた後', true]])('LINEの知らせだけが残った時（%s）は、締めを止めず、支払いの画面に残して、もう一度送れる', async (_name, closed) => {
  Object.assign(server, { closed, unsyncedItems: [], notices: [{ eventId: 'ev-1', affiliateName: '山田太郎', amount: 1200, occurredAt: '2026-10-05T03:00:00.000Z', kind: 'refused', friendName: null, place: 'other' }] })
  renderPayment('acc-1')
  await screen.findByText('締めは止めません。')
  expect(screen.queryByText('まだ締められません。')).toBeNull()
  if (!closed) expect(screen.getByRole('button', { name: /期間を締める/ })).toHaveProperty('disabled', false)
  await retryOne(within(document.body))
  await waitFor(() => expect(screen.queryByText('締めは止めません。')).toBeNull())
})

it('届いたか分からない知らせだけの時は、警告にせず知らせるだけにし、一覧と確かめ方は残す。締めは止めない', async () => {
  Object.assign(server, { unsyncedItems: [], notices: [{ eventId: 'ev-1', affiliateName: '山田太郎', amount: 1200, occurredAt: '2026-10-05T03:00:00.000Z', kind: 'unknown', friendName: null, place: 'other' }] })
  renderPayment('acc-1')
  const heading = await screen.findByText('届いたか分からない承認の知らせがあります。')
  expect(heading.closest('[data-tone]')?.getAttribute('data-tone')).toBe('info')
  expect(document.querySelector('[data-tone="warn"]')).toBeNull()
  expect(screen.queryByText('承認の知らせが、LINEで届いていないかもしれません。')).toBeNull()
  await screen.findByText('届いたか分からない知らせは、紹介者に届いたかを直接聞いて確かめてください。')
  expect(screen.getByText('届いたか確かめてください')).toBeTruthy()
  expect(screen.getByRole('button', { name: /期間を締める/ })).toHaveProperty('disabled', false)
  expect(screen.queryByText('まだ締められません。')).toBeNull()
})

it('締めの窓で断られた時も、その場でやり直せて、締めは勝手に送り直さない', async () => {
  const { dialog, submit } = await openClose()
  server.close = () => { server.unsynced = { count: 1, unfixableCount: 0, friendNames: ['田中'] }; server.unsyncedItems = [UNSYNCED_ITEM]; return json({ success: false, code: 'REWARD_SYNC_LEFT', error: 'x', data: server.unsynced }, 409) }
  fireEvent.click(submit)
  /* 反映が済むと、払う額が変わる。 */
  server.period = { ...server.period, totalAmount: 2345 }
  await retryOne(within(dialog))
  await within(dialog).findByText('反映は終わりました。もう一度、期間を締められます。')
  expect(server.closes).toHaveLength(1)
  await within(dialog).findByText('¥2,345')
  fireEvent.click(within(dialog).getByText('閉じる'))
  await waitFor(() => expect(screen.getByRole('button', { name: /期間を締める/ })).toHaveProperty('disabled', false))
})

it('前に送った締めが分からない間は、反映の残りがあっても窓を開いて確かめられる', async () => {
  beginClose('acc-1', PERIOD)
  server.unsynced = { count: 1, unfixableCount: 0, friendNames: ['田中'] }
  const { dialog } = await openClose()
  expect(within(dialog).getByRole('button', { name: '今の状態を読み直す' })).toBeTruthy()
})

it('支払いの確定では、反映の残りがあると、取り消し分が無いとは言わない', async () => {
  server.unsynced = { count: 1, unfixableCount: 0, friendNames: ['田中'] }
  await openConfirm()
  await screen.findByText(/取り消し分が残っているか、確認できませんでした/)
})

it('締めの控えは、鍵と操作の番号のどちらが違っても、書かず消さない', () => {
  const { sent, before } = beginClose('acc-1', PERIOD)
  expect(before).toBeNull()
  for (const expected of [null, { ...sent, key: 'k2' }, { ...sent, operation: 'o2' }]) {
    expect(replaceHeldClose('acc-1', PERIOD, expected, null)).toBe(false)
    expect(readHeldClose('acc-1', PERIOD)).toEqual(sent)
  }
  const again = beginClose('acc-1', PERIOD)
  expect(again.sent).toMatchObject({ key: sent.key, unsure: true })
  expect(replaceHeldClose('acc-1', PERIOD, sent, { ...sent, unsure: false })).toBe(false)
  forgetCloseMemory()
  expect(readHeldClose('acc-1', PERIOD)).toEqual(again.sent)
  expect(readHeldClose('acc-2', PERIOD)).toBeNull()
  expect(replaceHeldClose('acc-1', PERIOD, again.sent, null)).toBe(true)
  expect(readHeldClose('acc-1', PERIOD)).toBeNull()
})

it.each(REPLY_ORDER_CASES)('締めを送って$change、2回目を送る：1回目 $first・2回目 $second（$arrival）なら、画面は2回目の返事で決まり、1回目の分からなさは2回目が済むまで残る', async ({ change, arrival, first, second }) => {
  const replies = heldReplies()
  server.close = replies.ask
  const make = (kind: typeof first) => () => {
    if (kind === '時間切れ') return timeOut()
    if (kind === '503') return json({ success: false, error: 'x' }, 503)
    if (kind === '大きさで断られる') return refuseClose('TOO_MANY_TO_CLOSE')()
    return kind === '409' ? refuseClose('VERSION_CONFLICT')() : closedNow()
  }
  const reply = (index: number, kind: typeof first) => act(() => replies.reply(index, make(kind)))
  const { page, submit } = await openClose()
  fireEvent.click(submit)
  await waitFor(() => expect(replies.sent()).toBe(1))
  if (change === '画面を読み込む') { cleanup(); forgetCloseMemory() } else page.move('acc-2')
  if (arrival === '1回目が、2回目を送る前に着く') await reply(0, first)
  let current: { dialog: HTMLElement; submit: HTMLElement }
  if (change === '画面を読み込む') current = await openClose()
  else {
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    page.move('acc-1')
    const open = await screen.findByRole('button', { name: /期間を締める/ })
    await waitFor(() => expect(open).toHaveProperty('disabled', false))
    fireEvent.click(open)
    const dialog = await screen.findByRole('dialog')
    current = { dialog, submit: within(dialog).getByRole('button', { name: '締める' }) }
  }
  expect(within(current.dialog).getByText(closeNote)).toBeTruthy()
  fireEvent.click(current.submit)
  await waitFor(() => expect(replies.sent()).toBe(2))
  const key = server.closes[0]!.key
  expect(server.closes[1]!.key).toBe(key)

  const held = () => readHeldClose('acc-1', PERIOD)
  const settled = () => {
    if (second === '成功') { expect(held()).toBeNull(); expect(screen.getByText(/件を締めました/)).toBeTruthy(); return }
    expect(held()).toMatchObject({ key, unsure: true })
    if (second === '409' || second === '大きさで断られる') expect(within(current.dialog).getByText(earlierNote)).toBeTruthy()
    expect(within(current.dialog).getByText(second === '409' ? '今の内容に替えました。' : second === '大きさで断られる' ? '担当へ連絡してください。' : closeNote)).toBeTruthy()
  }
  if (arrival === '1回目が先に着く') {
    const before = held()
    await reply(0, first)
    expect(held()).toEqual(before)
    expect(current.submit.getAttribute('aria-busy') === 'true' || (current.submit as HTMLButtonElement).disabled).toBe(true)
  }
  await reply(1, second)
  await waitFor(settled)
  if (arrival === '2回目が先に着く') { await reply(0, first); settled() }
  if (second === '成功') return
  cleanup()
  forgetCloseMemory()
  expect(within((await openClose()).dialog).getByText(closeNote)).toBeTruthy()
})

/*
 * 締めの鍵の状態の表。行＝送る前の状態、列＝届いた返事、升＝移る先。
 * 控えを下ろす（次から新しい鍵）のは成立だけ。「不明」は、後の送信が断られただけでは消えない。
 */
const BEFORE_SEND = ['未送信', '不成立', '不明'] as const
const REPLY_RESULTS: Array<[string, () => Response, '成立' | '記録待ち' | '断り' | '不明']> = [
  ['締めた', () => closedNow(), '成立'],
  ['済んでいた・台帳が読める', () => { server.closed = true; return json({ success: true, data: ORIGINAL }) }, '成立'],
  ['済んでいた・台帳がまだ読めない', () => json({ success: true, data: ORIGINAL }), '記録待ち'],
  ['鍵が別の内容で使われている', () => refuseClose('IDEMPOTENCY_CONFLICT')(), '成立'],
  ['版違い', () => refuseClose('VERSION_CONFLICT')(), '断り'],
  ['対象なし', () => refuseClose('NOTHING_TO_CLOSE')(), '断り'],
  ['大きさ', () => refuseClose('TOO_MANY_TO_CLOSE')(), '断り'],
  ['差し引きの残り', () => refuseClose('DEDUCTION_LEFT')(), '断り'],
  ['反映の残り', () => refuseClose('REWARD_SYNC_LEFT')(), '断り'],
  ['権限なし403', () => json({ success: false, error: '権限がありません' }, 403), '断り'],
  ['回数の上限429', () => json({ success: false, error: '回数の上限です' }, 429), '断り'],
  ['サーバーの失敗503', () => json({ success: false, error: 'x' }, 503), '不明'],
  ['時間切れ', () => timeOut(), '不明'],
  ['通信断', () => lost(), '不明'],
  ['途中で切れた本文', () => new Response('{"success":tr', { status: 200, headers: { 'Content-Type': 'application/json' } }), '不明'],
]
it.each(BEFORE_SEND.flatMap((before) => REPLY_RESULTS.map(([name, answer, result]) => ({ before, name, answer, result }))))('締めの鍵の状態：$beforeで送り、$nameの返事なら、決まった状態へ移る', async ({ before, answer, result }) => {
  const { submit } = await openClose()
  if (before !== '未送信') {
    server.close = before === '不成立' ? refuseClose('VERSION_CONFLICT') : lost
    fireEvent.click(submit)
    await waitFor(() => expect(server.closes).toHaveLength(1))
    await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  }
  const held = () => readHeldClose('acc-1', PERIOD)
  expect(before === '未送信' ? held() : held()?.unsure).toBe(before === '未送信' ? null : before === '不明')
  const count = server.closes.length
  server.close = () => {
    expect(held()?.unsure).toBe(true)
    return answer()
  }
  fireEvent.click(submit)
  await waitFor(() => expect(server.closes).toHaveLength(count + 1))
  const { key } = server.closes[count]!
  if (count) expect(key).toBe(server.closes[0]!.key)
  const unsure = result === '断り' ? before === '不明' : true
  await waitFor(() => {
    if (result === '成立') expect(held()).toBeNull()
    else expect(held()).toMatchObject({ key, unsure })
    expect(document.querySelector('[role="dialog"] [aria-busy="true"]')).toBeNull()
  })
  const dialog = screen.queryByRole('dialog')
  if (dialog && result !== '成立' && unsure) expect(dialog.textContent).not.toMatch(/締めていません/)
})

it.each(OLD_READ_CASES)('前の窓の照合の読み取りが遅れて返っても、今の窓は今の照合だけで決まる：$change、1回目 $first・2回目 $second（$arrival）', async ({ change, arrival, first, second }) => {
  const { page, submit } = await openClose()
  const normal = vi.mocked(fetch).getMockImplementation()!
  const waiting: Array<() => void> = []
  let holding = true
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const response = await normal(input, init)
    if (!holding || !/affiliate-settlements\/(current|preview)/.test(String(input))) return response
    return new Promise<Response>((resolve) => { waiting.push(() => resolve(response)) })
  })
  const release = () => act(async () => { waiting.splice(0).forEach((send) => send()); await new Promise((resolve) => setTimeout(resolve, 5)) })
  server.close = first === '409' ? refuseClose('VERSION_CONFLICT') : lost
  fireEvent.click(submit)
  await waitFor(() => expect(waiting).toHaveLength(first === '409' ? 2 : 1))
  holding = false
  if (change === '画面を読み込む') { cleanup(); forgetCloseMemory() } else page.move('acc-2')
  if (change === '窓を開け直す') { await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull()); page.move('acc-1') } else renderPayment('acc-1')
  const open = await screen.findByRole('button', { name: /期間を締める/ })
  await waitFor(() => expect(open).toHaveProperty('disabled', false))
  fireEvent.click(open)
  const dialog = await screen.findByRole('dialog')
  const before = dialog.textContent
  if (arrival === '2回目を送る前に返る') { await release(); expect(dialog.textContent).toBe(before) }
  server.period = { totalAmount: 700, conversionCount: 1, previewVersion: 'b'.repeat(64) }
  server.close = () => {
    if (second === '成立したのに途切れる') { server.closed = true; return lost() }
    return refuseClose(second === '409' ? 'VERSION_CONFLICT' : 'TOO_MANY_TO_CLOSE')()
  }
  if (arrival === '新しい照合より先に返る') holding = true
  fireEvent.click(within(dialog).getByRole('button', { name: '締める' }))
  await waitFor(() => expect(server.closes).toHaveLength(2))
  if (arrival === '新しい照合より先に返る') {
    /* 1回目が409なら不明は残らず、大きさの断りでは照合しない。 */
    const reads = second === '409' ? 2 : second === '大きさで断られる' && first === '409' ? 0 : 1
    const old = first === '409' ? 2 : 1
    await waitFor(() => expect(waiting).toHaveLength(old + reads))
    const oldReads = waiting.splice(0, old)
    await act(async () => { oldReads.forEach((send) => send()); await new Promise((resolve) => setTimeout(resolve, 5)) })
    if (reads) expect(within(dialog).getByText('今の状態を読み直しています。')).toBeTruthy()
    holding = false
    await release()
  }
  const settled = () => {
    if (second === '成立したのに途切れる') { expect(screen.getByText(/に締めた記録を読み出しました/)).toBeTruthy(); expect(screen.queryByRole('dialog')).toBeNull(); return }
    expect(within(dialog).getByText(second === '409' ? '今の内容に替えました。' : '担当へ連絡してください。')).toBeTruthy()
    if (second === '409') expect(within(dialog).getByText('¥700')).toBeTruthy()
  }
  await waitFor(settled)
  await release()
  settled()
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

const RETURNED = '前に差し引いた分のうち ¥300 は、月末の締めで返します。この確定には入りません。'
it.each([
  ['返す分だけがある', { returned: 300 }, RETURNED],
  ['取り消し分もある', { returned: 300, deduction: 200, carried: 500 }, `${DEDUCTED('¥200')}${RETURNED}`],
  ['元の報酬を超えて引いても、返す分までに収まる', { returned: 300, deduction: 1200, carried: 500 }, `${DEDUCTED('¥1,200')}${RETURNED}`],
])('1件ずつの確定に、返す分は入らないと伝える：%s', async (_name, state, text) => {
  Object.assign(server, state)
  await openConfirm()
  expect(screen.getByText(/この確定には入りません/).textContent).toBe(`要確認：${text}`)
})

it('成果が無く返す分だけでも締められ、内訳を出す', async () => {
  Object.assign(server, { returned: 300, period: { totalAmount: 300, conversionCount: 0, previewVersion: 'a'.repeat(64) } })
  const { dialog, submit } = await openClose()
  expect(within(dialog).getByText('元の報酬 ¥0 ＋ 返す分 ¥300')).toBeTruthy()
  server.close = refuseClose('VERSION_CONFLICT')
  fireEvent.click(submit)
  await within(dialog).findByText('今の内容に替えました。')
  expect(server.closes).toHaveLength(1)
  expect(within(dialog).queryByText('今、締められる成果はありません。')).toBeNull()
})

it.each([
  ['SETTLEMENT_CARRY_PENDING', '前に締めた報酬の差し引きが残っています。「月次で締める」から確定してください。'],
  ['SETTLEMENT_REWARDS_UNSYNCED', '報酬の記録を確かめています。少し待ってから、もう一度お試しください。'],
])('個別確定が %s の時は案内を表示して明細を作らない', async (code, message) => {
  server.confirm = () => json({ success: false, code, error: message }, 409)
  fireEvent.click(await openConfirm())
  await screen.findByText(message)
  expect(server.statements).toEqual([])
  expect(onShowSettled).not.toHaveBeenCalled()
  expect(onConfirmed).not.toHaveBeenCalled()
})
