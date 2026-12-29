import { rememberStaffIdentity } from '@/lib/staff-identity-state'
// @vitest-environment happy-dom
/* 確認役の再現用。fetch だけを差し替え、画面と API の層は本物を通す。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliateShell } from './frame'
import { forgetPayoutExportMemory, readHeldPayoutExport, holdPayoutExport } from './payout-export-memory'
import { currentSettlementPeriod, previousSettlementPeriod } from './display'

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

const NOW = currentSettlementPeriod()
const PAST = previousSettlementPeriod(NOW.periodFrom)
const person = { affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1', amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** サーバーの今の状態。書き出しが済むと、本物と同じく未払いの一覧から外れる。 */
const s = {
  batch: null as null | string, extraNow: false, nowClosed: false, currentReads: 0, exportCalls: 0,
  onExport: null as null | (() => Promise<Response> | Response), otherExportedFirst: false,
}
const batchBody = () => ({ id: 'b-past', state: s.batch!, lineCount: 1, payeeCount: 1, version: s.batch === 'created' ? 1 : 2, totalAmount: 1000 })
const ledger = (id: string, period: typeof NOW, amount: number, batch: unknown) => ({ settlementId: id, state: 'closed', version: 1, closedAt: period.periodFrom, totalAmount: amount, conversionCount: 1, ...period, batch, affiliates: [{ ...person, amount, statementIssued: false }] })

beforeEach(() => {
  rememberStaffIdentity({ id: 'staff-a' } as Parameters<typeof rememberStaffIdentity>[0])
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  Object.assign(s, { batch: null, extraNow: false, nowClosed: false, currentReads: 0, exportCalls: 0, onExport: null, otherExportedFirst: false })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(String(input))
    const p = url.pathname
    if (new URL(String(input)).pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-a', role: 'owner' } })
    const shop = url.searchParams.get('lineAccountId')
    if (p === '/api/affiliate-settlements/unpaid') {
      const items = [
        ...(shop === 'acc-1' && (s.batch === null || s.batch === 'created') ? [{ settlementId: 'past', version: 1, ...PAST, totalAmount: 1000, payeeCount: 1 }] : []),
        ...(shop === 'acc-1' && s.extraNow ? [{ settlementId: 'now-old', version: 1, ...NOW, totalAmount: 500, payeeCount: 1 }] : []),
      ]
      return json({ success: true, data: { items, hasMore: false } })
    }
    if (p === '/api/affiliate-settlements/current') {
      if (url.searchParams.get('periodFrom') === PAST.periodFrom) {
        await new Promise(resolve => setTimeout(resolve, 1))
        s.currentReads += 1
        return json({ success: true, data: ledger('past', PAST, 1000, s.batch ? batchBody() : null) })
      }
      return json({ success: true, data: s.nowClosed ? ledger('now-new', NOW, 700, null) : null })
    }
    if (p === '/api/affiliate-settlements/preview') return json({ success: true, data: { lineAccountId: shop, ...NOW, currency: 'JPY', totalAmount: 1000, conversionCount: 1, affiliates: [person], previewVersion: 'a'.repeat(64) } })
    if (p === '/api/affiliate-payout-batches') { s.batch = 'created'; return json({ success: true, data: batchBody() }, 201) }
    if (p === '/api/auth/step-up') return json({ success: true, data: { token: 'token', purpose: 'affiliate.payout.export', expiresAt: 'x' } })
    if (p.endsWith('/export')) { s.exportCalls += 1; return s.onExport!() }
    return json({ success: true, data: [] })
  }))
})
afterEach(() => { cleanup(); forgetPayoutExportMemory(); sessionStorage.clear(); toastSpy.mockClear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const view = (accountId: string) => (
  <AffiliateShell.Provider value={{
    tab: 'payment', readonly: false, rolePending: false, narrow: false, accountId, accountName: accountId,
    counts: {}, setCount: () => {}, focusAffiliateId: null,
  } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
    <PaymentTab />
  </AffiliateShell.Provider>
)
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const openPast = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'CSVを作る' }))
  return screen.findByRole('dialog', { name: '本人確認をしてください' })
}
const send = async (dialog: HTMLElement) => {
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認して書き出す' })) })
  await waitFor(() => expect(s.exportCalls).toBe(1))
}

it('通信断後も同じ窓で本人確認でき、閉じて再表示しても同じ鍵と版で受け取る', async () => {
  const requests: Array<{ key: string | null; body: string }> = []
  const original = fetch
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname.endsWith('/export')) {
      requests.push({ key: new Headers(init?.headers).get('Idempotency-Key'), body: String(init?.body) })
    }
    return original(input, init)
  }))
  s.onExport = () => { s.batch = 'exported'; throw new TypeError('Failed to fetch') }
  const page = render(view('acc-1'))
  let dialog = await openPast()
  await send(dialog)
  await within(dialog).findByText(/もう一度本人確認/)
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'again' } })
  const reads = s.currentReads
  await wait(100)
  expect(within(dialog).getByLabelText('パスワード')).toHaveProperty('value', 'again')
  expect(s.currentReads).toBe(reads)
  fireEvent.click(within(dialog).getByRole('button', { name: '確認して受け取る' }))
  await waitFor(() => expect(s.exportCalls).toBe(2))
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'やめる' })).toHaveProperty('disabled', false))
  fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' }))
  await screen.findByRole('button', { name: 'CSVを受け取る' })
  page.unmount()
  forgetPayoutExportMemory()
  render(view('acc-1'))
  fireEvent.click(await screen.findByRole('button', { name: 'CSVを受け取る' }))
  dialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
  await within(dialog).findByText(/もう一度本人確認/)
  s.onExport = () => json({ success: true, data: { ...batchBody(), downloadUrl: '/dl/a.csv' } })
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'again' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '確認して受け取る' }))
  await waitFor(() => expect(s.exportCalls).toBe(3))
  expect(requests[0].key).toBeTruthy()
  expect(requests[0]).toEqual(requests[1])
  expect(requests[0]).toEqual(requests[2])
  expect(readHeldPayoutExport('b-past')).toBeNull()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'CSVを受け取る' })).toBeNull())
})

it('別の人が書き出した最後の締めにも月と額を通知する', async () => {
  render(view('acc-1'))
  const button = await screen.findByRole('button', { name: 'CSVを作る' })
  s.batch = 'exported'
  fireEvent.click(button)
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.stringMatching(/2026年.*1,000.*すでに書き出し済み/), { tone: 'info' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'CSVを作る' })).toBeNull())
})

it('今月の別の締めは期間が同じでも表示する', async () => {
  s.batch = 'exported'; s.extraNow = true; s.nowClosed = true
  render(view('acc-1'))
  await screen.findByText('¥500')
})

it('今月の控えも翌月に開いた画面から同じファイルを受け取れる', async () => {
  s.batch = 'exported'
  holdPayoutExport('b-past', { key: 'same-month-key', version: 1,
    context: { accountId: 'acc-1', settlementId: 'now-new', ...NOW, totalAmount: 1000, payeeCount: 1 } })
  forgetPayoutExportMemory()
  const original = fetch
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/current') && url.searchParams.get('settlementId') === 'now-new')
      return json({ success: true, data: ledger('now-new', NOW, 1000, batchBody()) })
    return original(input, init)
  }))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(new Date(NOW.periodTo).getTime() + 86400000))
  try {
    render(view('acc-1'))
    fireEvent.click(await screen.findByRole('button', { name: 'CSVを受け取る' }))
    const dialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
    await within(dialog).findByText(/もう一度本人確認/)
    expect(readHeldPayoutExport('b-past')).toMatchObject({ key: 'same-month-key', version: 1 })
    expect(s.exportCalls).toBe(0)
  } finally { vi.useRealTimers() }
})

it('送信中に店を替えたら元の店の名前付きで知らせる', async () => {
 let reply: (r: Response) => void = () => {}
 s.onExport = () => new Promise<Response>(resolve => { reply = resolve })
 const page=render(view('acc-1'))
 await send(await openPast())
 page.rerender(view('acc-2'))
 s.batch='exported'
 await act(async()=>{ reply(json({success:true,data:{...batchBody(),downloadUrl:'/dl/a.csv'}})) })
 await waitFor(()=>expect(toastSpy).toHaveBeenCalledWith(expect.stringContaining('acc-1の銀行用CSV'),{tone:'info'}))
})
