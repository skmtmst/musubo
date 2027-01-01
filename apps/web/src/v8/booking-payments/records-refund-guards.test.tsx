// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { readStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import type { RefundInput } from '@/components/shared/booking-confirm-dialogs'

const state = vi.hoisted(() => ({
  refund: vi.fn(), records: vi.fn(),
  dialog: null as null | { onConfirm: (input: RefundInput) => unknown; onClose: () => void },
}))
vi.mock('@/lib/api/helpers/booking-payment-admin', async load => {
  const actual = await load<typeof import('@/lib/api/helpers/booking-payment-admin')>()
  return { ...actual, bookingPaymentAdminApi: { ...actual.bookingPaymentAdminApi,
    refund: state.refund, records: state.records, connection: async () => ({ data: { connected: true, testMode: true } }),
  } }
})
vi.mock('@/components/shared/toast', () => ({ notifySaved: vi.fn(), notifyToast: vi.fn() }))
// 窓側のロックに依存せず、records自身の実行・閉じるハンドラーを検証する。
vi.mock('@/components/shared/booking-confirm-dialogs', () => ({ RefundDialog: (props: {
  open: boolean; onConfirm: (input: RefundInput) => unknown; onClose: () => void
}) => { state.dialog = props; return props.open ? <div role="dialog">返金の窓</div> : null } }))
import PaymentRecords from './records'
import { api } from '@/lib/api'

const input = { amount: 1000, reason: '人数の変更', notify: false }
function proxy(mode: 'read' | 'write') {
  act(() => rememberSessionSnapshot({ impersonation: { id: 'proxy', tenantId: 'tenant', mode, piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' }))
}
async function refundItem() {
  fireEvent.click(await screen.findByRole('button', { name: '山田の操作' }))
  return screen.getByRole('menuitem', { name: '返金する' }) as HTMLButtonElement
}
function reasonFor(item: HTMLElement) { return document.getElementById(item.getAttribute('aria-describedby')!)?.textContent }
beforeEach(() => {
  verifiedStaffRole('owner')
  state.records.mockResolvedValue({ success: true, data: {
    summary: { paidAmount: 1000, paidCount: 1, refundedAmount: 0, refundedCount: 0, expiredCount: 0, pendingCount: 0, holdMinutes: 10 },
    total: 1, items: [{ id: 'payment-1', bookingId: 'booking-1', friendName: '山田', bookingLabel: '相談', amount: 1000, status: 'paid', method: 'online', createdAt: '2026-10-17T03:00:00Z', confirmationRevision: 4 }],
  } })
  state.refund.mockResolvedValue({ success: true, data: { simulation: true, sent: false } })
})
afterEach(() => { cleanup(); verifiedStaffRole(null); forgetSessionSnapshot(); vi.restoreAllMocks(); vi.resetAllMocks(); state.dialog = null })

it.each(['owner', 'admin'] as const)('%s は設定権限があれば返金できる', async role => {
  verifiedStaffRole(role)
  render(<PaymentRecords accountId="account-1" canEdit />)
  fireEvent.click(await refundItem())
  expect(screen.getByRole('dialog')).toBeTruthy()
  await act(async () => { await state.dialog!.onConfirm(input) })
  expect(state.refund).toHaveBeenCalledTimes(1)
})
it.each(['staff', 'operator', 'viewer', 'unknown', 'owner-without-edit', 'read-only-owner'] as const)('%s は設定編集の値によらず返金できない', async kind => {
  if (kind === 'unknown') {
    vi.spyOn(api.staff, 'me').mockImplementation(() => new Promise(() => {}))
    verifiedStaffRole(null)
  } else {
    verifiedStaffRole(kind === 'staff' || kind === 'operator' ? 'staff' : kind === 'viewer' ? 'viewer' : 'owner')
    if (kind === 'operator' || kind === 'staff') rememberStaffIdentity({ ...readStaffIdentity()!, permissionKeys: ['booking.settings'], ...(kind === 'operator' ? { hqRole: 'operator' as const } : {}) })
    if (kind === 'read-only-owner') rememberStaffIdentity({ ...readStaffIdentity()!, readOnly: true })
  }
  render(<PaymentRecords accountId="account-1" canEdit={kind !== 'owner-without-edit'} />)
  const item = await refundItem()
  if (kind === 'unknown') expect(item.disabled).toBe(true)
  else {
    expect(item.getAttribute('aria-disabled')).toBe('true')
    expect(reasonFor(item)).toBe(PERMISSION_LOCK_REASON[kind === 'viewer' || kind === 'read-only-owner' ? 'viewer' : 'manager'])
  }
  fireEvent.click(item)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(state.refund).not.toHaveBeenCalled()
})
it.each(['owner', 'viewer'] as const)('閲覧の代理中は%sでも代理の理由が優先する', async role => {
  verifiedStaffRole(role); proxy('read')
  render(<PaymentRecords accountId="account-1" canEdit />)
  const item = await refundItem()
  expect(reasonFor(item)).toBe(PERMISSION_LOCK_REASON.impersonation)
  fireEvent.click(item)
  expect(screen.queryByRole('dialog')).toBeNull()
})
it('書込の代理で開いた窓を閲覧の代理へ切り替えたら、確定してもAPIへ送らない', async () => {
  proxy('write')
  render(<PaymentRecords accountId="account-1" canEdit />)
  fireEvent.click(await refundItem())
  expect(screen.getByRole('dialog')).toBeTruthy()
  proxy('read')
  await act(async () => { await state.dialog!.onConfirm(input) })
  expect(state.refund).not.toHaveBeenCalled()
})
it('窓が独自に連打や直後のcloseを通知しても同期で拒否し、失敗後は同じキーで再試行できる', async () => {
  let reject!: (error: Error) => void
  state.refund.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
  render(<PaymentRecords accountId="account-1" canEdit />)
  fireEvent.click(await refundItem())
  const handlers = state.dialog!
  let pending: unknown
  act(() => {
    pending = handlers.onConfirm(input)
    void handlers.onConfirm(input)
    handlers.onClose()
  })
  expect(state.refund).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('dialog')).toBeTruthy()
  const first = state.refund.mock.calls[0]
  await act(async () => { reject(new Error('network')); await pending })
  await act(async () => { await state.dialog!.onConfirm(input) })
  expect(state.refund).toHaveBeenCalledTimes(2)
  expect(state.refund.mock.calls[1]).toEqual(first)
})
