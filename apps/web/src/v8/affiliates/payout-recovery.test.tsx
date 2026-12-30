// @vitest-environment happy-dom
/* 確認役の再現用。fetch だけを差し替え、画面と API の層は本物を通す。 */
import React from 'react'
import { rememberStaffIdentity } from '@/lib/staff-identity-state'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliateShell } from './frame'
import { forgetPayoutExportMemory, readHeldPayoutExport } from './payout-export-memory'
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
type Report = {
  exportCalls?: number; samples?: Array<{ reads: number }>; text?: unknown; typedThenAfter250ms?: string
  afterClose?: { dialog: boolean; stillLooping: number }; afterReload?: unknown[][]; heldAfterReload?: unknown
  cancelDisabled?: unknown; section?: boolean; toasts?: unknown[][]; downloads?: number
  shows500?: boolean; dialog?: boolean; mentions?: boolean
}
const report = (label: string, value: Report) => {
  if (label === 'A') { expect(value.exportCalls).toBe(1); expect(value.samples?.every((row) => row.reads <= 1)).toBe(true); expect(value.text).toContain('もう一度本人確認') }
  if (label === 'B') { expect(value.afterClose?.dialog).toBe(false); expect(value.afterClose?.stillLooping).toBe(0); expect(value.heldAfterReload).not.toBeNull(); expect(value.afterReload?.some((row) => row[0] === 'CSVを受け取る')).toBe(true) }
  if (label === 'C') { expect(value.toasts).toHaveLength(1); expect(value.downloads).toBe(0) }
  if (label === 'D') expect(value.shows500).toBe(true)
  if (label === 'E') { expect(value.dialog).toBe(false); expect(value.toasts?.some((row) => String(row[0]).includes('書き出し済み'))).toBe(true) }
}

it('A: 過去の締めで書き出しの返事が切れた後の窓', async () => {
  const raw = (ms: number) => new Promise((r) => setTimeout(r, ms))
  s.onExport = () => { s.batch = 'exported'; throw new TypeError('Failed to fetch') }
  render(view('acc-1'))
  const dialog = await openPast()
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  s.currentReads = 0
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false
  within(dialog).getByRole('button', { name: '確認して書き出す' }).click()
  const samples: unknown[] = []
  for (let i = 0; i < 6; i += 1) {
    await raw(250)
    const input = document.querySelector<HTMLInputElement>('#affiliate-payout-step-up')
    const main = [...document.querySelectorAll('button')].find((b) => /確認して|確認しています/.test(b.textContent ?? ''))
    samples.push({ reads: s.currentReads, input: input?.value, button: main?.textContent, disabled: main?.disabled })
  }
  const text = screen.queryByRole('dialog')?.textContent
  const input = document.querySelector<HTMLInputElement>('#affiliate-payout-step-up')
  if (input) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'secret'); input.dispatchEvent(new Event('input', { bubbles: true })) }
  await raw(250)
  report('A', { samples, exportCalls: s.exportCalls, typedThenAfter250ms: document.querySelector<HTMLInputElement>('#affiliate-payout-step-up')?.value, text })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

it('B: 返事が切れた後に閉じると、受け取る入口が残るか', async () => {
  const raw = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  s.onExport = () => { s.batch = 'exported'; throw new TypeError('Failed to fetch') }
  const page = render(view('acc-1'))
  const dialog = await openPast()
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  env.IS_REACT_ACT_ENVIRONMENT = false
  within(dialog).getByRole('button', { name: '確認して書き出す' }).click()
  await raw(300)
  const cancel = [...document.querySelectorAll('button')].find((b) => b.textContent === 'やめる')!
  const cancelDisabled = cancel.disabled
  cancel.click()
  await raw(500)
  const readsAtClose = s.currentReads
  await raw(300)
  const names = () => [...document.querySelectorAll('button')].filter((b) => /CSV|受け取/.test(b.textContent ?? '')).map((b) => [b.textContent, b.disabled])
  const afterClose = { dialog: document.querySelector('[role=dialog]') !== null, buttons: names(), stillLooping: s.currentReads - readsAtClose, held: readHeldPayoutExport('b-past') }
  env.IS_REACT_ACT_ENVIRONMENT = true
  page.unmount(); forgetPayoutExportMemory()
  render(view('acc-1'))
  await wait(300)
  report('B', { exportCalls: s.exportCalls, cancelDisabled, afterClose, afterReload: names(), heldAfterReload: readHeldPayoutExport('b-past'), section: screen.queryByText('まだ振り込んでいない締め') !== null })
})

it('C: 送っている間に店を替えた時', async () => {
  let reply: (r: Response) => void = () => {}
  s.onExport = () => new Promise<Response>((r) => { reply = r })
  const page = render(view('acc-1'))
  await send(await openPast())
  page.rerender(view('acc-2'))
  await wait(100)
  s.batch = 'exported'
  await act(async () => { reply(json({ success: true, data: { ...batchBody(), downloadUrl: '/dl/a.csv' } })) })
  await wait(200)
  report('C', { exportCalls: s.exportCalls,  toasts: toastSpy.mock.calls, downloads: vi.mocked(HTMLAnchorElement.prototype.click).mock.calls.length })
})

it('D: 同じ月に締めが2つある時、古い方の未払いが出るか', async () => {
  s.batch = 'exported'; s.extraNow = true; s.nowClosed = true
  render(view('acc-1'))
  await wait(400)
  report('D', { shows500: document.body.textContent?.includes('¥500'), section: screen.queryByText('まだ振り込んでいない締め') !== null })
})

it('E: 別の人が先に書き出していた時に、理由が出るか', async () => {
  render(view('acc-1'))
  const button = await screen.findByRole('button', { name: 'CSVを作る' })
  s.batch = 'exported'
  fireEvent.click(button)
  await wait(400)
  report('E', { dialog: screen.queryByRole('dialog') !== null, toasts: toastSpy.mock.calls, mentions: /書き出し済み|先に書き出/.test(document.body.textContent ?? ''), section: screen.queryByText('まだ振り込んでいない締め') !== null })
})
