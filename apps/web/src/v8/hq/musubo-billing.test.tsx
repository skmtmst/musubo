// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BillingSummary } from '@/lib/hq-billing'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import MusuboBilling from './musubo-billing'

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
})

const base: NonNullable<BillingSummary['newPricing']> = {
  status: 'trialing', billingInterval: 'month', activeLines: [{ id: 'line-1', name: '公式LINE A' }],
  trialLastFreeDate: '2026-12-08', firstChargeDate: '2026-12-09', quoteId: null,
  estimatedPrice: null, contractedCore: null,
}

it('shows the active LINE and the trial date without a made-up charge', () => {
  render(<MusuboBilling pricing={base} invoices={[]} invoiceFailed={false} onRetry={vi.fn()}
    portalAvailable={false} canManagePayment={true} onPortal={vi.fn()} />)
  expect(screen.getByText('公式LINE A')).toBeTruthy()
  expect(screen.getByText('接続するLINEと料金条件が確定すると表示されます。')).toBeTruthy()
  expect(screen.getByText('無料体験中です。無料期間は12月8日までです。')).toBeTruthy()
  expect(screen.queryByText('ライト')).toBeNull()
})

it('shows the fixed eleven-LINE base amount even with one LINE connected', () => {
  render(<MusuboBilling pricing={{ ...base, quoteId: 'quote-fixed',
    contractedCore: { lineCapacity: 11, amountYen: 78_500, interval: 'month' } }}
    invoices={[]} invoiceFailed={false} onRetry={vi.fn()}
    portalAvailable={false} canManagePayment={true} onPortal={vi.fn()} />)
  expect(screen.getByText('¥78,500')).toBeTruthy()
  expect(screen.getByText(/接続数が少なくても無料期間終了後に請求します/)).toBeTruthy()
})

it('利用終了後はオーナーには再開画面へのリンクを出し、管理者には灰色ボタンとオーナー限定の理由を出す', () => {
  const endedPricing: NonNullable<BillingSummary['newPricing']> = {
    ...base,
    status: 'ended',
    activeLines: [],
    trialLastFreeDate: null,
    firstChargeDate: null,
  }

  rememberStaffIdentity({ id: 'staff-owner', name: 'オーナー', role: 'owner', readOnly: false })
  const view = render(
    <MusuboBilling pricing={endedPricing} invoices={[]} invoiceFailed={false} onRetry={vi.fn()}
      portalAvailable={true} canManagePayment={true} canResumeLine={true} onPortal={vi.fn()} />,
  )
  const ownerLink = screen.getByRole('link', { name: 'LINEの利用を再開する' })
  expect(ownerLink.getAttribute('href')).toBe('/hq/billing/resume')

  rememberStaffIdentity({ id: 'staff-admin', name: '管理者', role: 'admin', readOnly: false })
  view.rerender(
    <MusuboBilling pricing={endedPricing} invoices={[]} invoiceFailed={false} onRetry={vi.fn()}
      portalAvailable={true} canManagePayment={true} canResumeLine={false} onPortal={vi.fn()} />,
  )
  expect(screen.queryByRole('link', { name: 'LINEの利用を再開する' })).toBeNull()
  const adminButton = screen.getByRole('button', { name: 'LINEの利用を再開する' })
  expect(adminButton.getAttribute('aria-disabled')).toBe('true')
  expect(adminButton.hasAttribute('data-permission-locked')).toBe(true)
  expect(adminButton.hasAttribute('href')).toBe(false)

  fireEvent.pointerEnter(adminButton, { pointerType: 'mouse' })
  expect(screen.getByRole('tooltip').textContent).toBe('この操作はオーナーだけができます。')
})
