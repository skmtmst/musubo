// @vitest-environment happy-dom
import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { BillingSummary } from '@/lib/hq-billing'
import MusuboBilling from './musubo-billing'

const staff = vi.hoisted(() => ({ role: 'owner' }))
vi.mock('@/lib/staff-role', async (original) => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => staff.role }))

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

it('終了した後は、残る最終日と、データを保存する入口を出す。入口はオーナーだけ', () => {
  const ended = <MusuboBilling pricing={{ ...base, status: 'ended', activeLines: [], terminationPhase: 'ended', endedAt: '2027-01-07T15:00:00.000Z' }}
    invoices={[]} invoiceFailed={false} onRetry={vi.fn()} portalAvailable={false} canManagePayment={true} onPortal={vi.fn()} />
  const view = render(ended)
  expect(screen.getByText(/データは2027年4月7日まで残り/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'データを保存する' }).getAttribute('href')).toBe('/hq/billing/last-line-end')
  view.unmount()
  staff.role = 'admin'
  render(ended)
  expect(screen.queryByRole('link', { name: 'データを保存する' })).toBeNull()
  staff.role = 'owner'
})

it('支払い履歴は12件まで出し、残りはすべて見るで出す', () => {
  const invoices = Array.from({ length: 14 }, (_, index) => ({ id: `in-${index}`, number: null, status: 'paid', amountYen: 5900,
    currency: 'jpy', createdAt: '2026-12-08T00:00:00Z', description: `請求${index + 1}番`, hostedUrl: null, pdfUrl: null }))
  render(<MusuboBilling pricing={base} invoices={invoices} invoiceFailed={false} onRetry={vi.fn()}
    portalAvailable={false} canManagePayment={true} onPortal={vi.fn()} />)
  expect(screen.queryByText('請求13番')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'すべて見る（14件）' }))
  expect(screen.getByText('請求14番')).toBeTruthy()
})
