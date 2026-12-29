// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BillingSummary } from '@/lib/hq-billing'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import MusuboBilling from './musubo-billing'

const base: NonNullable<BillingSummary['newPricing']> = {
  status: 'trialing', billingInterval: 'month', activeLines: [{ id: 'line-1', name: '公式LINE A' }],
  trialLastFreeDate: '2026-12-08', firstChargeDate: '2026-12-09', quoteId: null,
  estimatedPrice: null, contractedCore: null,
}

const show = (pricing: Partial<typeof base> = {}, over: Partial<React.ComponentProps<typeof MusuboBilling>> = {}) =>
  render(<MusuboBilling pricing={{ ...base, ...pricing }} invoices={[]} invoiceFailed={false} onRetry={vi.fn()}
    portalAvailable={true} canManagePayment={true} onPortal={vi.fn()} {...over} />)
afterEach(() => { cleanup(); forgetStaffIdentity() })

it('shows the contract and the trial date without a made-up charge', () => {
  show()
  expect(screen.getByText('LINEアカウント 1個・月払い')).toBeTruthy()
  expect(screen.getByText('2026年12月8日まで無料です。')).toBeTruthy()
  expect(screen.queryByText('最初の請求')).toBeNull()
  expect(document.body.textContent).not.toContain('¥')
  expect(screen.queryByText('ライト')).toBeNull()
})

it('names every connected LINE when there is more than one', () => {
  show({ activeLines: [{ id: 'line-1', name: '公式LINE A' }, { id: 'line-2', name: '公式LINE B' }] })
  expect(screen.getByText('公式LINE A')).toBeTruthy()
  expect(screen.getByText('公式LINE B')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'このLINEを終了' })).toHaveLength(2)
})

it('shows the first charge of a fixed contract with its breakdown', () => {
  show({ quoteId: 'quote-fixed', contractedCore: { lineCapacity: 11, amountYen: 78_500, interval: 'month' },
    nextCharge: { date: '2026-12-09', amountYen: 78_500, lines: [{ label: 'LINEアカウント 11個', amountYen: 78_500 }] } } as Partial<typeof base>)
  expect(screen.getByText('LINEアカウント 11個')).toBeTruthy()
  expect(screen.getAllByText(/¥78,500/)).toHaveLength(2)
  expect(screen.getByText('最初の請求')).toBeTruthy()
})

it('lets only an owner cancel the contract', () => {
  show({}, { canEnd: false })
  expect(screen.queryByRole('link', { name: '解約' })).toBeNull()
  expect(screen.getByText('解約は、オーナーだけができます。オーナーに頼んでください。')).toBeTruthy()
})

it('keeps the invoices and hides the next charge after the contract ends', () => {
  show({ status: 'ended', activeLines: [], nextCharge: { date: '2027-01-09', amountYen: 6900, lines: [] } } as Partial<typeof base>, { invoices: [{
    id: 'in_1', createdAt: '2026-12-09T00:00:00+09:00', description: 'LINE 1個の利用料', amountYen: 6900, status: 'paid', pdfUrl: null }] as never })
  expect(screen.getByText('解約しました')).toBeTruthy()
  expect(screen.queryByText('次の請求')).toBeNull()
  expect(screen.getAllByText('LINE 1個の利用料').length).toBeGreaterThan(0)
})

it('shows what will be charged today before a suspended contract is paid', () => {
  const failure = { failedAt: '2027-05-28T10:00:00+09:00', graceDeadlineAt: '2027-06-04T10:00:00+09:00', state: 'suspended' as const }
  show({ status: 'past_due', unpaidYen: 5900, unpaidCount: 1, restartCharge: { date: '2027-07-10', amountYen: 6900, lines: [{ label: 'LINE基本料金（1個）', amountYen: 6900 }] } } as Partial<typeof base>, { paymentFailure: failure })
  expect(screen.getByText('今日からの利用料')).toBeTruthy()
  expect(screen.getByText(/¥12,800/)).toBeTruthy()
  cleanup()
  show({ status: 'past_due', unpaidYen: 5900, unpaidCount: 1, restartCharge: null } as Partial<typeof base>, { paymentFailure: failure })
  expect(screen.queryByText('今日のお支払い')).toBeNull()
})

it('利用終了後はオーナーには再開画面へのリンクを出し、管理者には灰色ボタンとオーナー限定の理由を出す', () => {
  const ended = { status: 'ended', activeLines: [], trialLastFreeDate: null, firstChargeDate: null } as Partial<typeof base>
  rememberStaffIdentity({ id: 'staff-owner', name: 'オーナー', role: 'owner', readOnly: false })
  show(ended, { canEnd: true })
  expect(screen.getByRole('link', { name: '利用を再開する' }).getAttribute('href')).toBe('/hq/billing/resume')
  cleanup()

  rememberStaffIdentity({ id: 'staff-admin', name: '管理者', role: 'admin', readOnly: false })
  show(ended, { canEnd: false })
  expect(screen.queryByRole('link', { name: '利用を再開する' })).toBeNull()
  const adminButton = screen.getByRole('button', { name: '利用を再開する' })
  expect(adminButton.getAttribute('aria-disabled')).toBe('true')
  expect(adminButton.hasAttribute('data-permission-locked')).toBe(true)
  expect(adminButton.hasAttribute('href')).toBe(false)
  fireEvent.pointerEnter(adminButton, { pointerType: 'mouse' })
  expect(screen.getByRole('tooltip').textContent).toBe('この操作はオーナーだけができます。')
})
