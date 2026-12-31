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

// 今年の日付は年を省いて出す。期待値と同じ2026年に時計を置く。
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T03:00:00Z') }) })
afterEach(() => { vi.useRealTimers() })

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const lost = () => { throw new TypeError('Failed to fetch') }
const record = (over: Partial<AffiliateSettlementRecord> = {}): AffiliateSettlementRecord => ({
  settlementId: 'stl-1', state: 'partial', version: 3, kind: 'single', periodFrom: '2026-12-01T00:00:00Z', periodTo: '2026-12-24T00:00:00Z', closedAt: '2026-12-24T03:00:00Z',
  amount: 31400, conversionCount: 12, statement: null, matchesKey: false, statementIssuable: true, ...over,
})
const STATEMENT = { id: 'st-1', createdAt: '2026-12-24T03:00:00Z', expiresAt: null }
const issued = (notificationStatus: AffiliateSettlementRecord['notificationStatus'], notificationRetryable = false, over: Partial<AffiliateSettlementRecord> = {}) => record({ statement: STATEMENT, statementState: 'ready', notificationStatus, notificationRetryable, notificationRecorded: true, ...over })
/* 延ばした期限は、30日後の日本時間のその日の終わり。 */
const [EXPIRED, UNTIL] = ['2026-11-30T03:00:00.000Z', '2027-01-23T14:59:59.999Z']
const expired = (over: Partial<AffiliateSettlementRecord> = {}) => issued('sent', false, { statement: { ...STATEMENT, expiresAt: EXPIRED }, statementExpired: true, ...over })
const extended = (status: AffiliateSettlementRecord['notificationStatus'] = 'sent', retryable = false, over: Partial<AffiliateSettlementRecord> = {}) =>
  issued(status, retryable, { statement: { ...STATEMENT, expiresAt: UNTIL }, statementExtendedAt: '2026-12-24T03:00:00.000Z', ...over })
const EXTEND = '期限を30日延ばして知らせ直す'

const server = {
  items: [] as AffiliateSettlementRecord[],
  truncated: false,
  me: null as ReturnType<typeof readStaffIdentity>,
  read: null as null | (() => Response | Promise<Response>),
  issue: (() => json({})) as () => Response | Promise<Response>,
  reads: [] as string[],
  sent: [] as Array<{ key: string | null; body: Record<string, unknown> }>,
  resend: (() => json({})) as () => Response | Promise<Response>,
  resent: [] as Array<{ path: string; body: Record<string, unknown> }>,
  extend: (() => json({})) as () => Response | Promise<Response>,
  extended: [] as Array<{ path: string; body: Record<string, unknown> }>,
  confirm: lost as () => Response,
}

beforeEach(() => {
  Object.assign(server, { items: [record()], truncated: false, read: null, reads: [], sent: [], resent: [], extended: [], confirm: lost })
  server.extend = () => { server.items = [extended()]; return json({ success: true, data: { statementId: 'st-1', expiresAt: UNTIL }, notificationAttempted: true, notificationStatus: 'sent', notificationRetryable: false, notificationRecorded: true }) }
  server.resend = () => { server.items = [issued('sent')]; return json({ success: true, data: { statementId: 'st-1' }, notificationAttempted: true, notificationStatus: 'sent', notificationRetryable: false, notificationRecorded: true }) }
  server.issue = () => { server.items = [issued('sent')]; return json({ success: true, data: { id: 'st-1' }, notificationStatus: 'sent' }, 201) }
  setCsrfToken('csrf-test')
  clearApiReadCache()
  verifiedStaffRole('owner')
  server.me = readStaffIdentity()
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/affiliate-payments/aff-1/settlements') { server.reads.push(url.search); return server.read ? server.read() : json({ success: true, data: { items: server.items, truncated: server.truncated } }) }
    if (url.pathname === '/api/affiliate-statements') { server.sent.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: JSON.parse(String(init?.body)) }); return server.issue() }
    if (url.pathname.endsWith('/resend-notice')) { server.resent.push({ path: url.pathname, body: JSON.parse(String(init?.body)) }); return server.resend() }
    if (url.pathname.endsWith('/extend')) { server.extended.push({ path: url.pathname, body: JSON.parse(String(init?.body)) }); return server.extend() }
    if (url.pathname === '/api/affiliate-payments/aff-1/confirm') return server.confirm()
    if (url.pathname === '/api/affiliate-payments/aff-1/preview') return json({ success: true, data: { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, conversionCount: 1, targetVersion: 'v1', periodFrom: null, periodTo: '2026-12-31T14:59:59.999Z', closeDate: null, paymentDate: null, bankDestination: null, breakdown: [] } })
    if (url.pathname === '/api/staff/me') return server.me ? json({ success: true, data: server.me }) : json({ success: false, error: '一時的な不調' }, 503)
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
  ['作っている途中', record({ statement: STATEMENT, statementState: 'preparing' }), '明細を作っている途中です。少し待って読み直してください', '読み直す'],
  ['作る途中で止まった', record({ statement: STATEMENT, statementState: 'stalled' }), '明細を作る途中で止まりました。もう一度作れます', '明細を作る'],
  ['知らせの記録が無い', issued('unknown', false, { notificationRecorded: false }), '明細は作りました。知らせたかは記録がありません', null],
  ['リンクの期限切れ', issued('failed', false, { statementLinkState: 'expired' }), '明細のリンクの期限が切れています。LINEの知らせは送れません', null],
  ['リンクの期限まで1日未満', issued('failed', false, { statementLinkState: 'ending' }), '明細のリンクの期限まで1日を切っています。LINEの知らせは送れません', null],
  ['LINEの設定が無い店', issued('failed', false, { statementLinkState: 'store_unready' }), 'この店はLINEの設定が終わっていません。LINEの知らせは送れません', null],
  ['リンクを開けない人', issued('failed', false, { statementLinkState: 'unopenable' }), '明細のリンクを開けない状態です。LINEの知らせは送れません', null],
  ['期限が切れた明細', expired(), 'リンクの期限が11/30に切れました', EXTEND],
  ['知らせが送れないまま期限が切れた明細', expired({ notificationStatus: 'failed', statementLinkState: 'expired' }), 'リンクの期限が11/30に切れました', EXTEND],
  ['知らせの記録が無いまま期限が切れた明細', expired({ notificationStatus: 'unknown', notificationRecorded: false }), 'リンクの期限が11/30に切れました', EXTEND],
  ['期限を延ばした明細', extended(), '12/24 に期限を 2027/1/23 まで延ばし、LINEで知らせました', null],
  ['延ばしたが知らせは送れない明細', extended('failed', true), '12/24 に期限を 2027/1/23 まで延ばしました。LINEの知らせは送れませんでした', '知らせだけ送り直す'],
  ['延ばしたがLINEにつながっていないので知らせていない明細', extended('skipped'), '12/24 に期限を 2027/1/23 まで延ばしました。LINEにつながっていないため知らせていません', null],
  ['延ばしたが知らせが届いたか不明の明細', extended('unknown'), '12/24 に期限を 2027/1/23 まで延ばしました。知らせが届いたか確認できません。本人に確かめてください', null],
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

it('断られた時は、一覧を読み直して理由と今の版を出し、次は新しい版で送る', async () => {
  server.issue = () => { server.items = [record({ version: 4, amount: 30000 })]; return json({ success: false, error: '締め内容が更新されています', code: 'VERSION_CONFLICT' }, 409) }
  show()
  const go = () => within(screen.getByRole('dialog')).getByRole('button', { name: '明細を作って知らせる' })
  await open()
  fireEvent.click(go())
  expect(await screen.findByText('¥30,000（12 件）')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('下に、読み直した今の状態を出しています。')
  expect(screen.queryByText(/確認できませんでした/)).toBeNull()
  expect(server.reads).toHaveLength(2)
  await open()
  fireEvent.click(go())
  await waitFor(() => expect(server.sent.map((item) => item.body.expectedVersion)).toEqual([3, 4]))
})

it('送れなかった知らせは、明細を作り直さないと伝え、明細のIDを付けた口だけで送り直す', async () => {
  server.items = [issued('failed', true)]
  show()
  const dialog = await open('知らせだけ送り直す')
  expect(dialog.textContent).toContain('明細は作り直しません。')
  fireEvent.click(within(dialog).getByRole('button', { name: '送り直す' }))
  expect(await screen.findByText('明細を作り、LINEで知らせました')).toBeTruthy()
  expect(server.resent).toEqual([{ path: '/api/affiliate-statements/st-1/resend-notice', body: { lineAccountId: 'acc-1', settlementId: 'stl-1', affiliateId: 'aff-1' } }])
  expect(server.sent).toEqual([])
})

it('送り直す間に明細が無くなっていたら、作り直さず、今の状態を出す', async () => {
  server.items = [issued('failed', true)]
  server.resend = () => { server.items = [record()]; return json({ success: false, error: '送り直す明細が見つかりません。知らせは送っていません', code: 'STATEMENT_NOT_FOUND' }, 404) }
  show()
  fireEvent.click(within(await open('知らせだけ送り直す')).getByRole('button', { name: '送り直す' }))
  expect(await screen.findByText('明細はまだ作っていません')).toBeTruthy()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(server.sent).toEqual([])
})

it('一覧を開いている間にリンクの期限が切れたら、送らず理由を出し、送り直しのボタンを消す', async () => {
  server.items = [issued('failed', true)]
  server.resend = () => { server.items = [issued('failed', false, { statementLinkState: 'expired' })]; return json({ success: false, error: '明細のリンクの期限が切れています。知らせは送っていません', code: 'STATEMENT_LINK_EXPIRED' }, 409) }
  show()
  fireEvent.click(within(await open('知らせだけ送り直す')).getByRole('button', { name: '送り直す' }))
  await screen.findByText('明細のリンクの期限が切れています。LINEの知らせは送れません')
  expect(screen.getByRole('alert').textContent).toContain('明細のリンクの期限が切れています。知らせは送っていません。下に、読み直した今の状態を出しています。')
  expect(screen.queryByRole('button', { name: '知らせだけ送り直す' })).toBeNull()
})

it('別の画面で先に送れていた時は、すでに送れていたと伝える', async () => {
  server.items = [issued('failed', true)]
  server.resend = () => { server.items = [issued('sent')]; return json({ success: true, data: { statementId: 'st-1' }, notificationAttempted: false, notificationStatus: 'sent' }) }
  show()
  fireEvent.click(within(await open('知らせだけ送り直す')).getByRole('button', { name: '送り直す' }))
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith('山田太郎 へのLINEの知らせは、すでに送れていました。'))
})

it('作っている途中の明細は、読み直すだけで何も送らない', async () => {
  server.items = [record({ statement: STATEMENT, statementState: 'preparing' })]
  show()
  server.items = [issued('sent')]
  fireEvent.click(await screen.findByRole('button', { name: '読み直す' }))
  expect(await screen.findByText('明細を作り、LINEで知らせました')).toBeTruthy()
  expect([server.sent, server.resent]).toEqual([[], []])
})

it('権限を読めるまでは、一覧も操作も出さず、読めなければ読み直せて、読めた後に出す', async () => {
  const me = server.me
  server.me = null
  verifiedStaffRole(null)
  show()
  expect(screen.getByLabelText('権限を確かめています')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(await screen.findByText('権限を確かめられませんでした')).toBeTruthy()
  expect(server.reads).toEqual([])
  server.me = me
  fireEvent.click(screen.getByRole('button'))
  expect(await screen.findByRole('button', { name: '明細を作る' })).toBeTruthy()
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

const confirmDialog = (onShowSettled = vi.fn(), onClose = vi.fn(), onConfirmed = vi.fn()) => {
  render(<AffiliatePaymentConfirmDialog target={{ id: 'aff-1', name: '山田太郎' }} accountId="acc-1" settlement={null} periodTo={null} onClose={onClose} onConfirmed={onConfirmed} onShowSettled={onShowSettled} />)
  return { onShowSettled, onClose, onConfirmed }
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

it('確定の後に知らせだけ送れなかった時は、明細のIDを付けた口だけで送り直し、明細は作らない', async () => {
  server.confirm = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', amount: 1000, conversionCount: 1, closedAt: '2026-12-24T03:00:00Z', targetVersion: 'v1' } }, 201)
  server.issue = () => json({ success: true, data: { id: 'st-7' }, notificationStatus: 'failed', notificationRetryable: true, notificationRecorded: true }, 201)
  confirmDialog()
  fireEvent.click(await screen.findByRole('button', { name: /¥1,000 で確定する/ }))
  const again = await screen.findByRole('button', { name: 'LINEの知らせだけを送り直す' })
  /* 権限を確かめ直している間は、送り直しも灰色で、押しても送らない。 */
  verifiedStaffRole('staff')
  expect(again.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(again)
  expect(server.resent).toEqual([])
  verifiedStaffRole('owner')
  fireEvent.click(again)
  await waitFor(() => expect(server.resent).toEqual([{ path: '/api/affiliate-statements/st-7/resend-notice', body: { lineAccountId: 'acc-1', settlementId: 'stl-1', affiliateId: 'aff-1' } }]))
  expect(server.sent).toHaveLength(1)
})

it.each([
  ['明細が無い', 404, 'STATEMENT_NOT_FOUND', '送り直す明細が見つかりません。知らせは送っていません', null],
  ['リンクの期限切れ', 409, 'STATEMENT_LINK_EXPIRED', '明細のリンクの期限が切れています。知らせは送っていません', /明細のリンクの期限が切れています。/],
  ['店のLINEの設定が無い', 409, 'STATEMENT_LINK_STORE_UNREADY', 'この店はLINEの設定（LIFF）が終わっていないため送れません。知らせは送っていません', /この店はLINEの設定（LIFF）が終わっていないため送れません。/],
  ['作っている途中', 409, 'STATEMENT_PREPARING', '明細を作っている途中です。知らせは送っていません', /明細を作っている途中です。/],
])('確定の窓の送り直しが「%s」で断られたら、同じ明細のやり直しを残さず、控えを捨てて一覧を読み直す', async (_name, status, code, error, text) => {
  server.confirm = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', amount: 1000, conversionCount: 1, closedAt: '2026-12-24T03:00:00Z', targetVersion: 'v1' } }, 201)
  server.issue = () => json({ success: true, data: { id: 'st-7' }, notificationStatus: 'failed', notificationRetryable: true, notificationRecorded: true }, 201)
  server.resend = () => json({ success: false, error, code }, status)
  const { onConfirmed } = confirmDialog()
  fireEvent.click(await screen.findByRole('button', { name: /¥1,000 で確定する/ }))
  const again = await screen.findByRole('button', { name: 'LINEの知らせだけを送り直す' })
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).not.toBeNull()
  onConfirmed.mockClear()
  fireEvent.click(again)
  await screen.findByText(/「確定した支払いを見る」から、今の状態を確かめてください。/)
  if (text) expect(screen.getByText(text)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /送り直す|やり直す/ })).toBeNull()
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toBeNull()
  expect(onConfirmed).toHaveBeenCalledTimes(1)
  expect(server.resent).toHaveLength(1)
})

it('確定の窓の送り直しの返事が途切れた時は、控えを残してやり直せる', async () => {
  server.confirm = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', amount: 1000, conversionCount: 1, closedAt: '2026-12-24T03:00:00Z', targetVersion: 'v1' } }, 201)
  server.issue = () => json({ success: true, data: { id: 'st-7' }, notificationStatus: 'failed', notificationRetryable: true, notificationRecorded: true }, 201)
  server.resend = lost
  confirmDialog()
  fireEvent.click(await screen.findByRole('button', { name: /¥1,000 で確定する/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'LINEの知らせだけを送り直す' }))
  await screen.findByText(/LINEの知らせを送り直せたかは、確認できませんでした。/)
  expect(screen.getByRole('button', { name: 'LINEの知らせだけを送り直す' })).toBeTruthy()
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).not.toBeNull()
})

it('確定の窓で作った明細のリンクを開けない時は、送り直しを出さず理由を出す', async () => {
  server.confirm = () => json({ success: true, data: { kind: 'created', settlementId: 'stl-1', amount: 1000, conversionCount: 1, closedAt: '2026-12-24T03:00:00Z', targetVersion: 'v1' } }, 201)
  server.issue = () => json({ success: true, data: { id: 'st-7' }, notificationStatus: 'failed', notificationRetryable: false, notificationRecorded: true, statementLinkState: 'expired' })
  confirmDialog()
  fireEvent.click(await screen.findByRole('button', { name: /¥1,000 で確定する/ }))
  await screen.findByText(/明細のリンクの期限が切れています。LINEの知らせは送れません。/)
  expect(screen.queryByRole('button', { name: /送り直す|やり直す/ })).toBeNull()
  expect(readHeldPaymentConfirm('acc-1', 'aff-1')).toBeNull()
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

it.each([
  ['差し引きだけ', { deduction: 300, returned: 0 }, '差し引き ¥300 で0円になり、振込はありません'],
  ['返す分と相殺', { deduction: 300, returned: 300 }, '差し引き ¥300・返す分 ¥300 で0円になり、振込はありません'],
])('0円の確定（%s）は、相殺した中身を出す', async (_name, over, text) => {
  server.items = [record({ amount: 0, conversionCount: 0, transferRequired: false, ...over })]
  show()
  expect(await screen.findByText(text)).toBeTruthy()
  expect(screen.getByRole('button', { name: '明細を作る' })).toBeTruthy()
})

it.each([
  ['store_unready', 'リンクの期限が11/30に切れました。この店はLINEの設定が終わっていないため、延ばせません'],
  ['not_linked', 'リンクの期限が11/30に切れました。この方はLINEにつながっていないため、延ばせません'],
] as const)('延ばしても知らせられない時（%s）は、押せないボタンと理由を出す', async (blocked, text) => {
  server.items = [expired({ statementExtendBlocked: blocked })]
  show()
  await screen.findByText(text)
  const button = screen.getByRole('button', { name: EXTEND })
  expect(button).toHaveProperty('disabled', true)
  fireEvent.click(button)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('期限を延ばす前に変わる事と変わらない事を1文ずつ伝え、見た期限を添えて1回だけ送る', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T03:00:00Z') })
  try {
    server.items = [expired()]
    show()
    const dialog = await open(EXTEND)
    for (const text of ['¥31,400 の明細を 2027/1/23 まで開けるようにし、', 'LINEでもう一度知らせます。', '番号・金額・PDFは変わりません。', '前に送ったリンクも、また開けます。']) {
      expect(within(dialog).getByText(text)).toBeTruthy()
    }
    const go = within(dialog).getByRole('button', { name: '延ばして知らせる' })
    act(() => { go.click(); go.click() })
    expect(await screen.findByText('12/24 に期限を 2027/1/23 まで延ばし、LINEで知らせました')).toBeTruthy()
    expect(server.extended).toEqual([{ path: '/api/affiliate-statements/st-1/extend', body: { lineAccountId: 'acc-1', settlementId: 'stl-1', affiliateId: 'aff-1', expectedExpiresAt: EXPIRED } }])
    expect([server.sent.length, server.resent.length]).toEqual([0, 0])
    expect(toastSpy.mock.calls).toEqual([['山田太郎 の明細の期限を延ばし、LINEで知らせました。']])
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it.each([
  ['同じ年', '2026-11-20T03:00:00Z', '12/20'],
  ['新しい期限が大みそか', '2026-12-01T14:59:59Z', '12/31'],
  ['新しい期限が日本時間の元日', '2026-12-01T15:00:00Z', '2027/1/1'],
  ['日本時間の元日に延ばす', '2026-12-31T15:00:00Z', '1/31'],
  ['月末の31日に延ばす', '2027-01-31T03:00:00Z', '3/2'],
])('延ばす前の窓の日付は、日本時間で年をまたぐ時だけ年を付ける（%s）', async (_name, now, until) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) })
  try {
    server.items = [expired({ statement: { ...STATEMENT, expiresAt: '2026-10-30T03:00:00.000Z' } })]
    show()
    expect(within(await open(EXTEND)).getByText(`¥31,400 の明細を ${until} まで開けるようにし、`)).toBeTruthy()
  } finally {
    vi.useRealTimers()
  }
})

it('延ばせたが知らせは送れなかった時は、延ばしたと伝え、知らせだけを送り直せる', async () => {
  server.items = [expired()]
  server.extend = () => { server.items = [extended('failed', true)]; return json({ success: true, data: { statementId: 'st-1', expiresAt: UNTIL }, notificationAttempted: true, notificationStatus: 'failed', notificationRetryable: true, notificationRecorded: true }) }
  show()
  fireEvent.click(within(await open(EXTEND)).getByRole('button', { name: '延ばして知らせる' }))
  fireEvent.click(await screen.findByRole('button', { name: '知らせだけ送り直す' }))
  expect(toastSpy.mock.calls).toEqual([['山田太郎 の明細の期限は延ばしました。LINEの知らせを確かめてください。']])
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '送り直す' }))
  await waitFor(() => expect(server.resent).toHaveLength(1))
  expect(server.extended).toHaveLength(1)
})

it('延ばせたがLINEにつながっていなかった時は、知らせていないと伝え、送り直しは出さない', async () => {
  server.items = [expired()]
  server.extend = () => { server.items = [extended('skipped')]; return json({ success: true, data: { statementId: 'st-1', expiresAt: UNTIL }, notificationAttempted: false, notificationStatus: 'skipped', notificationRetryable: false, notificationRecorded: true }) }
  show()
  fireEvent.click(within(await open(EXTEND)).getByRole('button', { name: '延ばして知らせる' }))
  expect(await screen.findByText('12/24 に期限を 2027/1/23 まで延ばしました。LINEにつながっていないため知らせていません')).toBeTruthy()
  expect(toastSpy.mock.calls).toEqual([['山田太郎 の明細の期限は延ばしました。LINEにつながっていないため知らせていません。']])
  expect(screen.queryByRole('button', { name: '知らせだけ送り直す' })).toBeNull()
})

it('LINEにつながっていない人へ知らせだけをもう一度送った時は、作ったとは言わず、送っていないと伝える', async () => {
  server.items = [extended('failed', true)]
  server.resend = () => { server.items = [extended('skipped')]; return json({ success: true, data: { statementId: 'st-1' }, notificationAttempted: false, notificationStatus: 'skipped', notificationRetryable: false, notificationRecorded: true }) }
  show()
  fireEvent.click(within(await open('知らせだけ送り直す')).getByRole('button', { name: '送り直す' }))
  await waitFor(() => expect(toastSpy.mock.calls).toEqual([['山田太郎 へのLINEの知らせは送っていません。LINEにつながっていないためです。']]))
  expect(await screen.findByText('12/24 に期限を 2027/1/23 まで延ばしました。LINEにつながっていないため知らせていません')).toBeTruthy()
})

it.each([
  ['返事が途切れ、延びていた', lost, extended(), /期限を延ばせたか、確認できませんでした/, 0],
  ['返事が途切れ、延びていなかった', lost, expired(), /期限を延ばせたか、確認できませんでした/, 1],
  ['ほかの人が先に延ばしていた', () => json({ success: false, code: 'STATEMENT_EXPIRY_CHANGED', error: '明細の期限が、画面で見た時から変わっています。期限は延ばしていません。読み直してください' }, 409), extended(), /期限は延ばしていません/, 0],
])('%s時は、読み込んだ今の状態を出し、勝手に送り直さない', async (_name, answer, after, notice, buttons) => {
  server.items = [expired()]
  server.extend = () => { server.items = [after]; return answer() }
  show()
  fireEvent.click(within(await open(EXTEND)).getByRole('button', { name: '延ばして知らせる' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(notice)
  expect(screen.queryAllByRole('button', { name: EXTEND })).toHaveLength(buttons)
  expect(server.extended).toHaveLength(1)
})
