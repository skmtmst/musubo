// @vitest-environment happy-dom
/* 結果が分からない後の台帳の読み取りは、送る前に始まった取得中の読み取りに相乗りしない。fetch だけを差し替え、API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { fetchApi } from '@/lib/api'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { setCsrfToken } from '@/lib/api/transport/session'
import { AffiliateShell } from './frame'

const toast = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/shared/toast', async (original) => ({ ...await original<typeof import('@/components/shared/toast')>(), notifyToast: (...args: unknown[]) => toast(...args) }))
import PaymentTab from './payment'

const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T14:59:59.999Z' }
const person = { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true }
type Person = { statementIssued: boolean; status?: 'failed' | 'sent' }
const FAILED: Person = { statementIssued: true, status: 'failed' }
const SENT: Person = { statementIssued: true, status: 'sent' }
const NOT_ISSUED: Person = { statementIssued: false }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const ledger = (state: Person) => json({ success: true, data: {
  settlementId: 'stl-1', state: 'closed', version: 1, closedAt: '2026-10-31T15:00:00Z', totalAmount: 1000, conversionCount: 1, ...PERIOD, batch: null,
  affiliates: [{ ...person, statementIssued: state.statementIssued, statementId: state.statementIssued ? 'st-1' : undefined, statementNotificationStatus: state.status, statementNotificationRetryable: state.status === 'failed' }],
} })
const server = { state: FAILED, hold: false, path: '', reads: 0, sends: 0, held: [] as Array<(response: Response) => void>, reply: null as null | (() => Promise<Response>) }

beforeEach(() => {
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  toast.mockReset()
  Object.assign(server, { state: FAILED, hold: false, path: '', reads: 0, sends: 0, held: [], reply: null })
  setCsrfToken('csrf-test')
  clearApiReadCache()
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input))
    if (/^\/api\/affiliate-statements(\/st-1\/resend-notice)?$/.test(url.pathname) && init?.method === 'POST') { server.sends += 1; return server.reply!() }
    if (url.pathname === '/api/affiliate-settlements/preview') return json({ success: true, data: { lineAccountId: 'acc-1', ...PERIOD, currency: 'JPY', totalAmount: 1000, conversionCount: 1, affiliates: [person], previewVersion: 'a'.repeat(64) } })
    if (url.pathname !== '/api/affiliate-settlements/current') return json({ success: true, data: [] })
    server.reads += 1
    server.path = `${url.pathname}${url.search}`
    if (server.hold) return new Promise<Response>((resolve) => { server.held.push(resolve) })
    return ledger(server.state)
  }))
})
afterEach(async () => {
  for (const release of server.held) release(ledger(server.state))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  cleanup()
  vi.unstubAllGlobals()
  clearApiReadCache()
  localStorage.clear()
})

const open = () => render(
  <AffiliateShell.Provider value={{
    tab: 'payment', readonly: false, rolePending: false, narrow: false, accountId: 'acc-1', accountName: '本店LINE',
    counts: {}, setCount: () => {}, focusAffiliateId: null,
  } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
    <PaymentTab />
  </AffiliateShell.Provider>,
)
/** 送る前に始まり、まだ返っていない台帳の読み取り。 */
const startOldRead = async () => {
  server.hold = true
  const old = fetchApi(server.path)
  await waitFor(() => expect(server.held).toHaveLength(1))
  server.hold = false
  return { old }
}
const FAILURES: Array<[string, () => Promise<Response>]> = [
  ['5xx', async () => json({ success: false, error: '一時的な不調' }, 503)],
  ['時間切れ', async () => { throw new DOMException('timeout', 'TimeoutError') }],
]

it.each(FAILURES)('知らせの再送が %s の後は台帳を新しく読み、後から返った古い台帳で再送を戻さない', async (_name, reply) => {
  open()
  const resend = await screen.findByRole('button', { name: 'LINEの知らせだけ送り直す' })
  server.reply = async () => { server.state = SENT; return reply() }
  const { old } = await startOldRead()
  const reads = server.reads
  fireEvent.click(resend)
  await waitFor(() => expect(server.reads).toBeGreaterThan(reads))
  await waitFor(() => expect(toast).toHaveBeenCalled())
  await act(async () => { server.held[0]!(ledger(FAILED)); await old })
  expect(screen.queryByRole('button', { name: 'LINEの知らせだけ送り直す' })).toBeNull()
  expect(server.sends).toBe(1)
})

it.each(FAILURES)('明細の発行が %s の後の確かめは台帳を新しく読み、発行済みと分かる', async (_name, reply) => {
  server.state = NOT_ISSUED
  open()
  const issue = await screen.findByRole('button', { name: /支払明細をまとめて出す/ })
  await waitFor(() => expect(issue).toHaveProperty('disabled', false))
  fireEvent.click(issue)
  let old!: Promise<unknown>
  server.reply = async () => { old = startOldReadNow(); server.state = SENT; return reply() }
  const dialog = await screen.findByRole('dialog')
  const reads = server.reads
  fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))
  /* 発行の前の確かめ・取得中の古い読み取り・発行の後の確かめの3本。 */
  await waitFor(() => expect(server.reads).toBeGreaterThanOrEqual(reads + 3))
  await waitFor(() => expect(toast.mock.calls.flat().join()).toContain('発行'))
  await act(async () => { server.held[0]!(ledger(NOT_ISSUED)); await old })
  expect(toast.mock.calls.flat().join()).not.toContain('確認できない')
  const issuable = screen.queryAllByRole('button', { name: /支払明細をまとめて出す/, hidden: true }) as HTMLButtonElement[]
  expect(issuable.filter((button) => !button.disabled)).toEqual([])
  expect(server.sends).toBe(1)
})
/** 送信が届いている間に始まる読み取り。 */
function startOldReadNow() {
  server.hold = true
  const old = fetchApi(server.path)
  server.hold = false
  return old
}
