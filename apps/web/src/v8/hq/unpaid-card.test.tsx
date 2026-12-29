// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ payNow: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { hqBilling: { payNow: mocks.payNow } }, ApiError: class extends Error {} }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: mocks.toast }))
import UnpaidCard from './unpaid-card'

const onPaid = vi.fn(); const onReload = vi.fn()
const pay = (over: Partial<React.ComponentProps<typeof UnpaidCard>> = {}) => {
  render(<UnpaidCard failure={{ failedAt: '2027-05-28T10:00:00+09:00', graceDeadlineAt: '2027-06-04T10:00:00+09:00', state: 'suspended' }}
    amountYen={5900} restart={{ amountYen: 6900, lines: [{ label: 'LINE基本料金（1個）' }] }} card="Visa •••• 4242" canPay
    onChangeCard={vi.fn()} onPaid={onPaid} onReload={onReload} {...over} />)
  const button = screen.queryByRole('button', { name: 'Visa •••• 4242 で支払う' })
  if (button) fireEvent.click(button)
}
const answer = (data: object) => mocks.payNow.mockResolvedValue({ success: true, data: { url: null, ...data } })
beforeEach(() => { vi.clearAllMocks() })
afterEach(cleanup)

it('sends the total shown on the screen and finishes when it is paid', async () => {
  answer({ state: 'paid' }); pay()
  await waitFor(() => expect(onPaid).toHaveBeenCalledTimes(1))
  expect(mocks.payNow).toHaveBeenCalledWith(12_800)
})

it('reloads instead of claiming success when the total has changed', async () => {
  answer({ state: 'changed' }); pay()
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1))
  expect(mocks.toast.mock.calls[0]![0]).toContain('まだ支払っていません')
  expect(onPaid).not.toHaveBeenCalled()
})

it('reloads the remaining amount when only a part was paid', async () => {
  answer({ state: 'declined', paidSome: true }); pay()
  await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1))
})

it('keeps the button after a decline and hides it while the result is unknown', async () => {
  answer({ state: 'declined' }); pay()
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Visa •••• 4242 で支払う' })).toBeTruthy()
  cleanup()
  answer({ state: 'checking' }); pay()
  expect(await screen.findByText(/お支払いの結果を確かめています/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Visa •••• 4242 で支払う' })).toBeNull()
})

it('does not let a member without the permission pay', () => {
  pay({ canPay: false })
  expect(mocks.payNow).not.toHaveBeenCalled()
  expect(screen.getByText('お支払いは、オーナーか管理者ができます。')).toBeTruthy()
})
