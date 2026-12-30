// @vitest-environment happy-dom
/* fetch だけを差し替え、画面・API層・控えは本物を通す。 */
import React from 'react'

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { clearAdminSession } from '@/lib/admin-session'
import { clearCommonCaches } from '@/lib/common-caches'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import { AffiliateShell } from './frame'
import { reconcilePayoutExport, forgetPayoutExportMemory, holdPayoutExport, readHeldPayoutExport } from './payout-export-memory'
import { currentSettlementPeriod, previousSettlementPeriod } from './display'

vi.mock('@/lib/session-snapshot', async (original) => ({
  ...await original<typeof import('@/lib/session-snapshot')>(),
  readSessionSnapshot: () => ({ stepUpMethod: 'password' }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
const toastSpy = vi.hoisted(() => vi.fn())
vi.mock('@/components/shared/toast', async (original) => ({
  ...await original<typeof import('@/components/shared/toast')>(),
  notifyToast: toastSpy,
}))
import PaymentTab from './payment'

const NOW = currentSettlementPeriod()
const PAST = previousSettlementPeriod(NOW.periodFrom)
const person = {
  affiliateId: 'aff-1', affiliateName: '山田太郎', code: 'aff-1',
  amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true,
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const s = {
  batchState: null as null | 'created' | 'exported',
  batchId: 'b-past',
  batchVersion: 1,
  exportKey: null as null | string,
  exporterStaffId: null as null | string,
  activeStaffId: 'staff-a',
  stepUpCalls: 0,
  exportCalls: 0,
  onStepUp: null as null | (() => Promise<Response> | Response),
  onExport: null as null | ((req: { key: string | null; expectedVersion: number; stepUpToken: string | null }) => Promise<Response> | Response),
  settlementMissing: false,
}

const batchBody = () => ({
  id: s.batchId,
  state: s.batchState!,
  lineCount: 1,
  payeeCount: 1,
  version: s.batchVersion,
  totalAmount: 1000,
})
const ledger = (id: string, period: typeof NOW, amount: number, batch: unknown) => ({
  settlementId: id, state: 'closed', version: 1, closedAt: period.periodFrom,
  totalAmount: amount, conversionCount: 1, ...period, batch,
  affiliates: [{ ...person, amount, statementIssued: false }],
})

beforeEach(() => {
  rememberStaffIdentity({ id: 'staff-a' } as Parameters<typeof rememberStaffIdentity>[0])
  flushListUrlState()
  window.history.replaceState(null, '', '/affiliates?tab=payment')
  Object.assign(s, {
    batchState: null,
    batchId: 'b-past',
    batchVersion: 1,
    exportKey: null,
    exporterStaffId: null,
    activeStaffId: 'staff-a',
    stepUpCalls: 0,
    exportCalls: 0,
    onStepUp: null,
    onExport: null,
    settlementMissing: false,
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(String(input))
    const p = url.pathname
    if (new URL(String(input)).pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-a', role: 'owner' } })
    const shop = url.searchParams.get('lineAccountId')
    if (p === '/api/affiliate-settlements/unpaid') {
      const items = shop === 'acc-1' && !s.settlementMissing && (s.batchState === null || s.batchState === 'created')
        ? [{ settlementId: 'past', version: 1, ...PAST, totalAmount: 1000, payeeCount: 1 }]
        : []
      return json({ success: true, data: { items, hasMore: false } })
    }
    if (p === '/api/affiliate-settlements/current') {
      if (url.searchParams.get('periodFrom') === PAST.periodFrom) {
        if (s.settlementMissing) return json({ success: true, data: null })
        return json({ success: true, data: ledger('past', PAST, 1000, s.batchState ? batchBody() : null) })
      }
      return json({ success: true, data: null })
    }
    if (p === '/api/affiliate-settlements/preview') {
      return json({
        success: true,
        data: { lineAccountId: shop, ...NOW, currency: 'JPY', totalAmount: 1000, conversionCount: 1, affiliates: [person], previewVersion: 'a'.repeat(64) },
      })
    }
    if (p === '/api/affiliate-payout-batches') {
      s.batchState = 'created'
      s.batchVersion = 1
      return json({ success: true, data: batchBody() }, 201)
    }
    if (p === '/api/auth/step-up') {
      s.stepUpCalls += 1
      if (s.onStepUp) return s.onStepUp()
      return json({ success: true, data: { token: `grant-${s.activeStaffId}-${s.stepUpCalls}`, purpose: 'affiliate.payout.export', expiresAt: 'x' } })
    }
    if (p.endsWith('/export')) {
      s.exportCalls += 1
      const headers = new Headers(init?.headers)
      const body = JSON.parse(String(init?.body ?? '{}')) as { expectedVersion?: number }
      return s.onExport!({
        key: headers.get('Idempotency-Key'),
        expectedVersion: Number(body.expectedVersion ?? 0),
        stepUpToken: headers.get('X-Step-Up-Token'),
      })
    }
    return json({ success: true, data: [] })
  }))
})

afterEach(() => {
  cleanup()
  forgetPayoutExportMemory()
  sessionStorage.clear()
  toastSpy.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const SHOP_NAMES: Record<string, string> = { 'acc-1': '本店LINE', 'acc-2': '支店LINE' }
const view = (accountId: string) => (
  <AffiliateShell.Provider value={{
    tab: 'payment', readonly: false, rolePending: false, narrow: false,
    accountId, accountName: SHOP_NAMES[accountId] ?? accountId,
    counts: {}, setCount: () => {}, focusAffiliateId: null,
  } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
    <PaymentTab />
  </AffiliateShell.Provider>
)
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const record = (_label: string, _payload: unknown) => {}

it('書き出し中に店を替えたら控えを残し、一度だけ知らせてダウンロードしない', async () => {
  let reply!: (r: Response) => void
  s.onExport = () => new Promise<Response>((r) => { reply = r })
  const page = render(view('acc-1'))
  fireEvent.click(await screen.findByRole('button', { name: 'CSVを作る' }))
  const dialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認して書き出す' })) })
  await waitFor(() => expect(s.exportCalls).toBe(1))

  page.rerender(view('acc-2'))
  await wait(50)
  s.batchState = 'exported'
  s.batchVersion = 2
  await act(async () => { reply(json({ success: true, data: { ...batchBody(), downloadUrl: '/dl/acc1.csv' } })) })
  await wait(100)

  const result = {
    toasts: toastSpy.mock.calls,
    downloadsOnAcc2: vi.mocked(HTMLAnchorElement.prototype.click).mock.calls.length,
    heldAfter: readHeldPayoutExport('b-past'),
  }
  record('R1_shop_switch_export_success', result)
  expect(result.toasts).toHaveLength(1)
  expect(result.downloadsOnAcc2).toBe(0)
  expect(result.heldAfter).not.toBeNull()
})

it('本人確認中の離脱は送信せず、送信後の通信断は一度知らせる', async () => {
  // 2a: 本人確認（step-up）待ちの間に acc-1 -> acc-2 へ切り替え
  let finishStepUp!: (r: Response) => void
  s.onStepUp = () => new Promise<Response>((r) => { finishStepUp = r })
  s.onExport = () => {
    s.batchState = 'exported'
    s.batchVersion = 2
    return json({ success: true, data: { ...batchBody(), downloadUrl: '/dl/acc1.csv' } })
  }
  const page = render(view('acc-1'))
  fireEvent.click(await screen.findByRole('button', { name: 'CSVを作る' }))
  let dialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認して書き出す' })) })
  await waitFor(() => expect(s.stepUpCalls).toBe(1))
  page.rerender(view('acc-2'))
  await wait(50)
  await act(async () => { finishStepUp(json({ success: true, data: { token: 'grant-1', purpose: 'affiliate.payout.export', expiresAt: 'x' } })) })
  await wait(100)
  const stepUpSwitch = {
    exportCallsAfterLeavingAcc1: s.exportCalls,
    downloadsOnAcc2: vi.mocked(HTMLAnchorElement.prototype.click).mock.calls.length,
    toasts: [...toastSpy.mock.calls],
  }

  // 2b: 書き出し待ちの間に acc-1 -> acc-2 へ切り替え、通信断（Failed to fetch）
  page.unmount()
  forgetPayoutExportMemory()
  sessionStorage.clear()
  toastSpy.mockClear()
  s.batchState = null
  s.onStepUp = null
  s.exportCalls = 0
  let failExport!: (err: unknown) => void
  s.onExport = () => new Promise<Response>((_, reject) => { failExport = reject })
  const page2 = render(view('acc-1'))
  fireEvent.click(await screen.findByRole('button', { name: 'CSVを作る' }))
  dialog = await screen.findByRole('dialog', { name: '本人確認をしてください' })
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認して書き出す' })) })
  await waitFor(() => expect(s.exportCalls).toBe(1))
  page2.rerender(view('acc-2'))
  await wait(50)
  await act(async () => { failExport(new TypeError('Failed to fetch')) })
  await wait(100)
  const uncertainSwitch = {
    toastsOnUncertainAfterSwitch: [...toastSpy.mock.calls],
  }
  record('R2_shop_switch_stepup_and_uncertain', { stepUpSwitch, uncertainSwitch })
  expect(stepUpSwitch.exportCallsAfterLeavingAcc1).toBe(0)
  expect(uncertainSwitch.toastsOnUncertainAfterSwitch).toHaveLength(1)
})


it.each([400, 401, 403, 404, 409, 422, 428, 429])('書き出しが%dで断られ未書き出しと確認できたら控えを外す', async status => {
  s.onExport = () => json({ success: false, error: '書き出せません', code: 'DENIED' }, status)
  render(view('acc-1'))
  fireEvent.click(await screen.findByRole('button', { name: 'CSVを作る' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('パスワード'), { target: { value: 'secret' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '確認して書き出す' }))
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '確認して書き出す' })).toHaveProperty('disabled', false))
  expect(readHeldPayoutExport('b-past')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: 'やめる' }))
  expect(await screen.findByRole('button', { name: 'CSVを作る' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'CSVを受け取る' })).toBeNull()
})

it('振込データの不一致を確認した控えは保持しない', async () => {
  holdPayoutExport('b-stale', { key: 'stale', version: 1, context: { accountId: 'acc-1', settlementId: 'past', ...PAST, totalAmount: 1000, payeeCount: 1 } })
  s.batchState = 'exported'
  render(view('acc-1'))
  await waitFor(() => expect(readHeldPayoutExport('b-stale')).toBeNull())
  expect(screen.queryByRole('button', { name: 'CSVを受け取る' })).toBeNull()
})

it('別の担当者と本人番号不明では控えを出さず、本人が入り直すと残っている', () => {
  holdPayoutExport('b-past', { key: 'mine', version: 1 })
  forgetStaffIdentity()
  expect(readHeldPayoutExport('b-past')).toBeNull()
  rememberStaffIdentity({ id: 'staff-b' } as Parameters<typeof rememberStaffIdentity>[0])
  expect(readHeldPayoutExport('b-past')).toBeNull()
  forgetPayoutExportMemory()
  rememberStaffIdentity({ id: 'staff-a' } as Parameters<typeof rememberStaffIdentity>[0])
  expect(readHeldPayoutExport('b-past')?.key).toBe('mine')
  sessionStorage.setItem('payout-export:legacy', JSON.stringify({ key: 'old', version: 1 }))
  expect(readHeldPayoutExport('legacy')).toBeNull()
})

it.each([true, false])('書き出し済みで拒否された時は前からの控えがある場合だけ残す（%s）', async previous => {
  holdPayoutExport('b-past', { key: 'mine', version: 1 })
  s.batchState = 'exported'
  await reconcilePayoutExport('acc-1', { ...PAST, settlementId: 'past' }, 'b-past', previous)
  expect(Boolean(readHeldPayoutExport('b-past'))).toBe(previous)
})
it('拒否後に状態が読み直せなければ控えを残す', async () => {
  holdPayoutExport('b-past', { key: 'mine', version: 1 })
  vi.stubGlobal('fetch', vi.fn(() => { throw new TypeError('Failed to fetch') }))
  await reconcilePayoutExport('acc-1', { ...PAST, settlementId: 'past' }, 'b-past', false)
  expect(readHeldPayoutExport('b-past')?.key).toBe('mine')
})

it.each([[409, false], [403, true]])('ほかの人が書き出した締めを受け取ろうとして%dで断られた時、控えが残るか（%s）', async (status, kept) => {
  holdPayoutExport('b-past', { key: 'mine', version: 1, context: { accountId: 'acc-1', settlementId: 'past', ...PAST, totalAmount: 1000, payeeCount: 1 } })
  s.batchState = 'exported'
  s.exportKey = 'someone-else'
  s.onExport = () => json({ success: false, error: '支払バッチが更新されています', code: 'VERSION_CONFLICT' }, status)
  render(view('acc-1'))
  fireEvent.click(await screen.findByRole('button', { name: 'CSVを受け取る' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(await within(dialog).findByLabelText('パスワード'), { target: { value: 'secret' } })
  const send = within(dialog).getByRole('button', { name: /^確認して/ })
  await waitFor(() => expect(send).toHaveProperty('disabled', false))
  fireEvent.click(send)
  await waitFor(() => expect(s.exportCalls).toBe(1))
  await waitFor(() => expect(Boolean(readHeldPayoutExport('b-past'))).toBe(kept))
  if (kept) return
  await waitFor(() => expect(screen.queryByRole('button', { name: 'CSVを受け取る' })).toBeNull())
  expect(toastSpy.mock.calls.flat().join('')).toContain('すでに書き出し済み')
})
