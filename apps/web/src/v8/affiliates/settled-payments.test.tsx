// @vitest-environment happy-dom
/* 確定した支払いの欄。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import { readStaffIdentity } from '@/lib/staff-identity-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import type { AffiliateSettlementRecord } from '@/lib/api'
const toastSpy = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: toastSpy }))
import { forgetPaymentConfirmMemory, readHeldPaymentConfirm, replacePaymentConfirm } from './payment-confirm-memory'
import { AffiliatePaymentConfirmDialog } from './dialogs'
import { SettledPayments, SettledPaymentsDrawer } from './settled-payments'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const lost = () => { throw new TypeError('Failed to fetch') }
const record = (over: Partial<AffiliateSettlementRecord> = {}): AffiliateSettlementRecord => ({
  settlementId: 'stl-1', state: 'partial', version: 3, kind: 'single', periodFrom: '2026-12-01T00:00:00Z', periodTo: '2026-12-24T00:00:00Z', closedAt: '2026-12-24T03:00:00Z',
  amount: 31400, conversionCount: 12, statement: null, matchesKey: false, statementIssuable: true, ...over,
})
const STATEMENT = { id: 'st-1', createdAt: '2026-12-24T03:00:00Z', expiresAt: null }
const issued = (notificationStatus: AffiliateSettlementRecord['notificationStatus'], notificationRetryable = false) => record({ statement: STATEMENT, notificationStatus, notificationRetryable })

const server = {
  items: [] as AffiliateSettlementRecord[],
  truncated: false,
  read: null as null | (() => Response | Promise<Response>),
  issue: (() => json({})) as () => Response | Promise<Response>,
  reads: [] as string[],
  sent: [] as Array<{ key: string | null; body: Record<string, unknown> }>,
  confirm: lost as () => Response,
}

beforeEach(() => {
  Object.assign(server, { items: [record()], truncated: false, read: null, reads: [], sent: [], confirm: lost })
  server.issue = () => { server.items = [issued('sent')]; return json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }, 201) }
  setCsrfToken('csrf-test')
  clearApiReadCache()
  verifiedStaffRole('owner')
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/affiliate-payments/aff-1/settlements') { server.reads.push(url.search); return server.read ? server.read() : json({ success: true, data: { items: server.items, truncated: server.truncated } }) }
    if (url.pathname === '/api/affiliate-statements') { server.sent.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) }); return server.issue() }
    if (url.pathname === '/api/affiliate-payments/aff-1/confirm') return server.confirm()
    if (url.pathname === '/api/affiliate-payments/aff-1/preview') return json({ success: true, data: { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, conversionCount: 1, targetVersion: 'v1', periodFrom: null, periodTo: '2026-12-31T14:59:59.999Z', closeDate: null, paymentDate: null, bankDestination: null, breakdown: [] } })
    if (url.pathname === '/api/staff/me') return json({ success: true, data: readStaffIdentity() })
    return json({ success: true, data: [] })
  }))
})
afterEach(() => { cleanup(); forgetPaymentConfirmMemory(); sessionStorage.clear(); toastSpy.mockClear(); vi.unstubAllGlobals(); clearApiReadCache(); verifiedStaffRole(null) })

const show = (props: Partial<React.ComponentProps<typeof SettledPayments>> = {}) =>
  render(<SettledPayments person={{ id: 'aff-1', name: '山田太郎', lineLinked: true }} accountId="acc-1" readonly={false} {...props} />)
const open = async (name = '明細を作る') => { fireEvent.click(await screen.findByRole('button', { name })); return screen.findByRole('dialog') }

it.each([
  ['明細がまだ', record(), '明細はまだ作っていません', '明細を作る'],
  ['知らせ済み', issued('sent'), '明細を作り、LINEで知らせました', null],
  ['送り直せる失敗', issued('failed', true), '明細は作りました。LINEの知らせは送れませんでした', '知らせだけ送り直す'],
  ['送り直せない失敗', issued('failed'), '明細は作りました。LINEの知らせは送れませんでした', null],
  ['届いたか不明', issued('unknown'), '明細は作りました。知らせが届いたか確認できません。本人に確かめてください', null],
  ['LINE未連携', issued('skipped'), '明細は作りました。LINEにつながっていないため知らせていません', null],
  ['明細を作れない確定', record({ statementIssuable: false }), 'この確定からは明細を作れません', null],
])('%sの確定は、状態と今できる操作だけを出す', async (_name, item, text, action) => {
  server.items = [item]
  show()
  expect(await screen.findByText(text)).toBeTruthy()
  expect(screen.getByText('¥31,400（12 件）')).toBeTruthy()
  expect(screen.queryAllByRole('button').map((button) => button.textContent)).toEqual(action ? [action] : [])
})

it('明細を作ると、その確定の版で1回だけ送り、最新の状態を出す', async () => {
  show()
  const dialog = await open()
  expect(dialog.textContent).toContain('¥31,400（12 件）の明細を作ります。この方のLINEにも知らせます。')
  const go = within(dialog).getByRole('button', { name: '明細を作って知らせる' })
  act(() => { go.click(); go.click() })
  expect(await screen.findByText('明細を作り、LINEで知らせました')).toBeTruthy()
  expect(server.sent).toHaveLength(1)
  expect(server.sent[0]!.body).toEqual({ lineAccountId: 'acc-1', settlementId: 'stl-1', affiliateId: 'aff-1', expectedVersion: 3 })
  expect(server.sent[0]!.key).toBeTruthy()
  expect(screen.queryByRole('button', { name: '明細を作る' })).toBeNull()
})

it('LINEにつながっていない人には、知らせが届かないことを押す前に伝える', async () => {
  show({ person: { id: 'aff-1', name: '山田太郎', lineLinked: false } })
  const dialog = await open()
  expect(dialog.textContent).toContain('LINEにつながっていないため、知らせは届きません。')
  expect(within(dialog).getByRole('button', { name: '明細を作る' })).toBeTruthy()
})

it.each([
  ['通信が切れた', lost],
  ['5xx', () => json({ success: false, error: '不調' }, 503)],
])('明細を作る返事が%s時は、作れなかったと言わず、最新の状態を出して勝手に送らない', async (_name, answer) => {
  server.issue = () => { server.items = [issued('sent')]; return answer() }
  show()
  fireEvent.click(within(await open()).getByRole('button', { name: '明細を作って知らせる' }))
  expect(await screen.findByText(/明細を作れたか、確認できませんでした。下に、読み直した今の状態を出しています。/)).toBeTruthy()
  expect(screen.getByText('明細を作り、LINEで知らせました')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(server.sent).toHaveLength(1)
})

it('返事が切れたあと読み直しもできない時は、今の状態を推測で出さない', async () => {
  server.issue = () => { server.read = lost; return lost() }
  show()
  fireEvent.click(within(await open()).getByRole('button', { name: '明細を作って知らせる' }))
  expect(await screen.findByText(/通信を確かめて、読み直してください。/)).toBeTruthy()
  expect(screen.queryByText('明細はまだ作っていません')).toBeNull()
  server.read = null
  fireEvent.click(screen.getByRole('button', { name: /読み込み直す|もう一度/ }))
  expect(await screen.findByText('明細はまだ作っていません')).toBeTruthy()
})

it('断られた時は、窓を開いたまま理由を出す', async () => {
  server.issue = () => json({ success: false, error: '明細対象が更新されています' }, 409)
  show()
  const dialog = await open()
  fireEvent.click(within(dialog).getByRole('button', { name: '明細を作って知らせる' }))
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toMatch(/\S/))
  expect(screen.queryByText(/確認できませんでした/)).toBeNull()
})

it('送れなかった知らせは、明細を作り直さないと伝えて送り直す', async () => {
  server.items = [issued('failed', true)]
  show()
  const dialog = await open('知らせだけ送り直す')
  expect(dialog.textContent).toContain('明細は作り直しません。')
  fireEvent.click(within(dialog).getByRole('button', { name: '送り直す' }))
  expect(await screen.findByText('明細を作り、LINEで知らせました')).toBeTruthy()
  expect(server.sent).toHaveLength(1)
})

it('直前の確定の鍵で、その確定に印を付ける', async () => {
  server.items = [record({ matchesKey: true }), record({ settlementId: 'stl-2' })]
  show({ settlementKey: 'confirm-key-1' })
  expect(await screen.findByText('さきほどの確定')).toBeTruthy()
  expect(server.reads[0]).toContain('settlementKey=confirm-key-1')
  expect(screen.queryByText(/見つかりません/)).toBeNull()
})

it('直前の確定が見つからない時は、確定できていないと言い切らず読み直せる', async () => {
  show({ settlementKey: 'confirm-key-1' })
  expect(await screen.findByText(/さきほどの確定の記録は見つかりません。/)).toBeTruthy()
  server.items = [record({ matchesKey: true })]
  fireEvent.click(screen.getByRole('button', { name: '読み直す' }))
  expect(await screen.findByText('さきほどの確定')).toBeTruthy()
})

it('件数が多くて切れた時は、出している件数を伝える', async () => {
  server.truncated = true
  show()
  expect(await screen.findByText('新しい 1 件だけを出しています。')).toBeTruthy()
})

it.each([
  ['閲覧のみ', () => {}, true],
  ['店の担当者', () => { verifiedStaffRole('staff') }, false],
])('%sの人には記録を読みに行かず、見られる人を伝える', async (_name, prepare, readonly) => {
  prepare()
  show({ readonly })
  expect(await screen.findByText('確定した支払いは、オーナーと管理者だけが見られます。')).toBeTruthy()
  await act(async () => {})
  expect(server.reads).toHaveLength(0)
})

it('別の人へ切り替えたあとに届いた前の人の記録は出さない', async () => {
  let release = (_response: Response) => {}
  server.read = () => new Promise<Response>((resolve) => { release = resolve })
  const view = show()
  await waitFor(() => expect(server.reads).toHaveLength(1))
  view.rerender(<SettledPayments person={{ id: 'aff-2', name: '佐藤' }} accountId="acc-1" readonly={false} />)
  await act(async () => { release(json({ success: true, data: { items: [record()], truncated: false } })) })
  expect(screen.queryByText('¥31,400（12 件）')).toBeNull()
})

const confirmDialog = (onShowSettled = vi.fn(), onClose = vi.fn()) => {
  render(<AffiliatePaymentConfirmDialog target={{ id: 'aff-1', name: '山田太郎' }} accountId="acc-1" settlement={null} periodTo={null} onClose={onClose} onConfirmed={() => {}} onShowSettled={onShowSettled} />)
  return { onShowSettled, onClose }
}

it.each([
  ['成功', () => json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }, 201), /^山田太郎 の支払明細を作り/],
  ['503', () => json({ success: false }, 503), /^山田太郎 の明細を作れたか、確認できていません/],
  ['断り', () => json({ success: false, error: '締め内容が更新されています' }, 409), /^山田太郎：/],
])('明細を作る返事（%s）が別の人へ切り替えたあとに届いても、前の人の記録や知らせを今の欄へ出さない', async (_name, answer, toast) => {
  let finish = (_: Response) => {}
  server.issue = () => new Promise<Response>((resolve) => { finish = resolve })
  const real = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => new URL(String(input)).pathname === '/api/affiliate-payments/aff-2/settlements'
    ? json({ success: true, data: { items: [record({ settlementId: 'stl-9', amount: 777, conversionCount: 1 })], truncated: false } })
    : real(input, init)))
  const props = { accountId: 'acc-1', readonly: false }
  const ui = render(<SettledPayments {...props} person={{ id: 'aff-1', name: '山田太郎', lineLinked: true }} />)
  fireEvent.click(within(await open()).getByRole('button', { name: '明細を作って知らせる' }))
  ui.rerender(<SettledPayments {...props} person={{ id: 'aff-2', name: '鈴木花子', lineLinked: true }} />)
  await screen.findByText('¥777（1 件）')
  const before = server.reads.length
  await act(async () => { finish(answer()); await new Promise((resolve) => setTimeout(resolve, 30)) })
  expect(server.reads).toHaveLength(before)
  expect(toastSpy.mock.lastCall?.[0]).toMatch(toast)
  expect(screen.getByText('¥777（1 件）')).toBeTruthy()
  expect(screen.queryByText('¥31,400（12 件）')).toBeNull()
  expect(screen.queryByText(/明細を作れたか/)).toBeNull()
  expect(screen.queryByText('締め内容が更新されています')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '明細を作る' }))
  expect(within(await screen.findByRole('dialog')).getByRole('button', { name: '明細を作って知らせる' })).toHaveProperty('disabled', false)
})

it('開いたままの再描画・画面へ戻る操作では、確定した支払いを読み直さない', async () => {
  const ui = show()
  await screen.findByText('¥31,400（12 件）')
  ui.rerender(<SettledPayments person={{ id: 'aff-1', name: '山田太郎', lineLinked: true }} accountId="acc-1" readonly={false} />)
  await act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); await new Promise((resolve) => setTimeout(resolve, 30)) })
  expect(server.reads).toHaveLength(1)
})

it.each([
  ['見つかれば外す', 'confirm-key-1', true, true],
  ['見つからなければ残す', 'confirm-key-1', false, false],
  ['別の確定の控えには触れない', 'confirm-key-2', true, false],
])('結果待ちの確定の控えは、同じ鍵の記録が%s', async (_name, heldKey, matchesKey, released) => {
  replacePaymentConfirm('acc-1', 'aff-1', null, { key: heldKey, operation: 'op-1', statementKey: 'st-key', name: '山田太郎', version: 'v1', choices: { v1: true }, unsure: true })
  server.items = [record({ matchesKey })]
  show({ settlementKey: 'confirm-key-1' })
  await screen.findByText('¥31,400（12 件）')
  expect(readHeldPaymentConfirm('acc-1', 'aff-1') === null).toBe(released)
})

it('確定の返事が切れても記録が見つかれば、その操作の鍵で確定した支払いを開ける', async () => {
  const { onShowSettled, onClose } = confirmDialog()
  const button = await screen.findByRole('button', { name: /¥1,000 で確定する/ })
  expect(screen.queryByRole('button', { name: '確定した支払いを見る' })).toBeNull()
  server.items = [record({ matchesKey: true })]
  fireEvent.click(button)
  await screen.findByText(/すでに確定済みでした（¥31,400・12件・.*「確定した支払いを見る」から出せます/)
  fireEvent.click(screen.getByRole('button', { name: '確定した支払いを見る' }))
  const call = vi.mocked(fetch).mock.calls.find(([input]) => String(input).endsWith('/confirm'))
  expect(onShowSettled).toHaveBeenCalledWith(JSON.parse(String(call![1]!.body)).idempotencyKey)
  expect(onClose).toHaveBeenCalled()
  expect(server.sent).toHaveLength(0)
})

it('確定のあと明細の返事だけが切れたら、作れなかったと言わず、その確定の鍵で確定した支払いへ案内する', async () => {
  server.confirm = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', amount: 1000, conversionCount: 1, closedAt: '2026-12-24T03:00:00Z', targetVersion: 'v1' } }, 201)
  server.issue = lost
  const { onShowSettled } = confirmDialog()
  fireEvent.click(await screen.findByRole('button', { name: /¥1,000 で確定する/ }))
  await screen.findByText(/支払明細とLINEの知らせが済んだかは、確認できませんでした。/)
  const key = readHeldPaymentConfirm('acc-1', 'aff-1')!.key
  fireEvent.click(screen.getByRole('button', { name: '確定した支払いを見る' }))
  expect(onShowSettled).toHaveBeenCalledWith(key)
})

it.each([
  ['成功', () => json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }, 201)],
  ['途切れ', () => json({ success: false }, 503)],
  ['断り', () => json({ success: false, error: '締め内容が更新されています' }, 409)],
])('明細を作る返事（%s）を待つ間に店を切り替えたら、送るのは元の店の1回だけで、別の店の欄は変えない', async (_name, answer) => {
  let finish = (_: Response) => {}
  server.issue = () => new Promise<Response>((resolve) => { finish = resolve })
  const person = { id: 'aff-1', name: '山田太郎', lineLinked: true }
  const ui = render(<SettledPayments person={person} accountId="acc-1" readonly={false} />)
  fireEvent.click(within(await open()).getByRole('button', { name: '明細を作って知らせる' }))
  server.items = [record({ settlementId: 'stl-9', amount: 777, conversionCount: 1 })]
  ui.rerender(<SettledPayments person={person} accountId="acc-2" readonly={false} />)
  await screen.findByText('¥777（1 件）')
  const before = server.reads.length
  await act(async () => { finish(answer()); await new Promise((resolve) => setTimeout(resolve, 30)) })
  expect(server.reads).toHaveLength(before)
  expect(server.sent.map(({ body }) => [body.lineAccountId, body.settlementId])).toEqual([['acc-1', 'stl-1']])
  expect(screen.getByText('明細はまだ作っていません')).toBeTruthy()
  expect(screen.queryByText(/確認できませんでした|締め内容が更新されています/)).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('確定の権限が無い担当者には、確定のボタンを灰色にして理由を付け、押しても送らない', async () => {
  verifiedStaffRole('staff')
  confirmDialog()
  const button = await screen.findByRole('button', { name: /¥1,000 で確定する/ })
  expect(button.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(button)
  await act(async () => {})
  expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/confirm'))).toBe(false)
})

it('支払いの一覧から開く引き出しは、対象が無い間は何も出さない', async () => {
  const view = render(<SettledPaymentsDrawer target={null} accountId="acc-1" readonly={false} onClose={() => {}} />)
  expect(view.container.textContent).toBe('')
  view.rerender(<SettledPaymentsDrawer target={{ id: 'aff-1', name: '山田太郎' }} accountId="acc-1" readonly={false} onClose={() => {}} />)
  expect(await screen.findByText('明細はまだ作っていません')).toBeTruthy()
})
