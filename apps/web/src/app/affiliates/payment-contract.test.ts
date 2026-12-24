// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const mocks = vi.hoisted(() => ({
  settlementPreview: vi.fn(),
  paymentSummaries: vi.fn(),
  settlementCurrent: vi.fn(),
  closeSettlement: vi.fn(),
  createStatement: vi.fn(),
  createPayoutBatch: vi.fn(),
  payoutStepUp: vi.fn(),
  exportPayoutBatch: vi.fn(),
  paymentPreview: vi.fn(),
  confirmPayment: vi.fn(),
  get: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/components/shared/operation-target-summary', () => ({
  default: ({ accounts }: { accounts: { id: string }[] }) =>
    React.createElement('div', { 'data-testid': 'operation-account' }, accounts.map((a) => a.id).join(',')),
}))

vi.mock('@/v8/affiliates/frame', async (orig) => {
  const actual = await orig<typeof import('@/v8/affiliates/frame')>()
  return {
    ...actual,
    useAffiliateShell: () => ({
      readonly: false,
      narrow: false,
      accountId: 'acc-1',
      accounts: [{ id: 'acc-1', name: '本店LINE' }],
      setCount: vi.fn(),
    }),
    AffiliateFrame: ({ children, actions, stats, toolbar, pagination, overlays }: {
      children: React.ReactNode
      actions?: React.ReactNode
      stats?: React.ReactNode
      toolbar?: React.ReactNode
      pagination?: React.ReactNode
      overlays?: React.ReactNode
    }) => React.createElement('div', null, actions, stats, toolbar, children, pagination, overlays),
  }
})

const defaultLedgerIssued = vi.hoisted(() => new Set<string>())

vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliates: {
        ...actual.api.affiliates,
        settlementPreview: mocks.settlementPreview,
        paymentSummaries: mocks.paymentSummaries,
        settlementCurrent: mocks.settlementCurrent,
        closeSettlement: mocks.closeSettlement,
        createStatement: async (...args: unknown[]) => {
          const res = await mocks.createStatement(...args)
          const input = args[0] as { affiliateId?: string } | undefined
          if (res && typeof res === 'object' && 'success' in res && (res as { success?: boolean }).success && input?.affiliateId) {
            defaultLedgerIssued.add(input.affiliateId)
          }
          return res
        },
        createPayoutBatch: mocks.createPayoutBatch,
        payoutStepUp: mocks.payoutStepUp,
        exportPayoutBatch: mocks.exportPayoutBatch,
        paymentPreview: mocks.paymentPreview,
        confirmPayment: mocks.confirmPayment,
        get: mocks.get,
      },
    },
  }
})

import PaymentTab from '@/v8/affiliates/payment'
import { ApiError } from '@/lib/api'
import { AffiliatePaymentConfirmDialog } from '@/v8/affiliates/dialogs'

const sampleSettlement = {
  periodFrom: '2026-10-01',
  periodTo: '2026-10-31',
  totalAmount: 15000,
  conversionCount: 2,
  affiliates: [
    {
      affiliateId: 'aff-1',
      affiliateName: '山田太郎',
      code: 'YAMADA',
      amount: 10000,
      conversionCount: 1,
      bankProfileRegistered: true,
    },
    {
      affiliateId: 'aff-2',
      affiliateName: '佐藤花子',
      code: 'SATO',
      amount: 5000,
      conversionCount: 1,
      bankProfileRegistered: false,
    },
  ],
}

beforeEach(() => {
  verifiedStaffRole('owner')
  vi.clearAllMocks()
  defaultLedgerIssued.clear()
  mocks.settlementPreview.mockResolvedValue({ success: true, data: sampleSettlement })
  mocks.paymentSummaries.mockResolvedValue({ success: true, data: [] })
  mocks.settlementCurrent.mockResolvedValue({ success: true, data: null })
  mocks.closeSettlement.mockImplementation(async () => {
    mocks.settlementCurrent.mockImplementation(async () => ({
      success: true,
      data: {
        settlementId: 'stl-1',
        state: 'closed',
        version: 1,
        closedAt: '2026-10-31T15:00:00Z',
        totalAmount: 15000,
        conversionCount: 2,
        periodFrom: sampleSettlement.periodFrom,
        periodTo: sampleSettlement.periodTo,
        affiliates: sampleSettlement.affiliates.map((item) => ({
          ...item,
          statementIssued: defaultLedgerIssued.has(item.affiliateId),
        })),
        batch: null,
      },
    }))
    return {
      success: true,
      data: {
        kind: 'created',
        settlementId: 'stl-1',
        totalAmount: 15000,
        conversionCount: 2,
        version: 1,
        closedAt: '2026-10-31T15:00:00Z',
      },
    }
  })
  mocks.createStatement.mockResolvedValue({ success: true, data: { statementId: 'st-1' }, notificationAttempted: true })
  mocks.createPayoutBatch.mockResolvedValue({
    success: true,
    data: { batchId: 'batch-1', count: 1, totalAmount: 10000, skippedMissingBank: 1 },
  })
  mocks.payoutStepUp.mockResolvedValue({ success: true, data: { stepUpToken: 'tok-1' } })
  mocks.exportPayoutBatch.mockResolvedValue({ success: true, data: { downloadUrl: '/download/zengin.csv' } })
  mocks.paymentPreview.mockResolvedValue({
    success: true,
    data: { amount: 10000, conversionCount: 1, breakdown: [], closeDate: '2026-10-31', paymentDate: null, targetVersion: 'v1' },
  })
  mocks.confirmPayment.mockResolvedValue({ success: true, data: { kind: 'created', settlementId: 'stl-1' } })
  mocks.get.mockResolvedValue({ success: true, data: { id: 'aff-1', friendId: 'fr-1', email: 'yamada@example.com' } })
})

afterEach(() => {
  verifiedStaffRole(null)
  cleanup()
})

describe('管理画面 支払いの追記台帳・明細発行・個別確定の振る舞い', () => {
  it('LINEアカウントと締め期間を渡して対象を読み、口座番号は出さず登録状態のみ表示する', async () => {
    const { container } = render(React.createElement(PaymentTab))

    await screen.findByText('山田太郎')
    expect(mocks.settlementPreview).toHaveBeenCalledWith('acc-1', expect.objectContaining({ periodFrom: expect.any(String), periodTo: expect.any(String) }))
    expect(container.textContent).toContain('口座番号は本人だけに表示')
    expect(container.textContent).not.toContain('1234567')
  })

  it('壊れた返事は一覧に入れずエラー表示にする', async () => {
    mocks.settlementPreview.mockResolvedValueOnce({ success: true, data: { affiliates: null } })
    render(React.createElement(PaymentTab))
    await screen.findByText('支払いの集計を読み込めませんでした')
  })

  it('明細一括発行で1人失敗しても全体を止めず、失敗した人の名前と再試行案内を出す', async () => {
    mocks.createStatement
      .mockResolvedValueOnce({ success: true, data: { statementId: 'st-1' }, notificationAttempted: true })
      .mockRejectedValueOnce(new ApiError(422, 'line error'))

    const { container } = render(React.createElement(PaymentTab))
    const closeOpenBtn = await screen.findByRole('button', { name: /期間を締める/ })
    fireEvent.click(closeOpenBtn)
    const confirmCloseBtn = await screen.findByRole('button', { name: /^締める$/ })
    fireEvent.click(confirmCloseBtn)
    await screen.findByText('締めました')

    const issueBtn = screen.getByRole('button', { name: /支払明細をまとめて出す/ }) as HTMLButtonElement
    expect(issueBtn.disabled).toBe(false)
    fireEvent.click(issueBtn)
    const confirmDialog = await screen.findByRole('dialog')
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => {
      expect(container.textContent).toContain('佐藤花子')
      expect(container.textContent).toContain('もう一度押すと失敗分を試し直せます')
    })
    expect(mocks.closeSettlement).toHaveBeenCalledWith(
      expect.objectContaining({ lineAccountId: 'acc-1', periodFrom: '2026-10-01', periodTo: '2026-10-31' }),
      expect.stringMatching(/.+/),
    )
    expect(mocks.createStatement).toHaveBeenCalledTimes(2)
    expect(mocks.createStatement).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ settlementId: 'stl-1', affiliateId: 'aff-1' }),
      expect.any(String),
    )

    // 振込用CSV準備は合言葉（冪等キー）が空のまま送られない
    const csvBtn = screen.getByRole('button', { name: /銀行用 CSV/ })
    fireEvent.click(csvBtn)
    await waitFor(() => {
      expect(mocks.createPayoutBatch).toHaveBeenCalledWith(
        expect.objectContaining({ settlementId: 'stl-1', bankFormat: 'zengin_csv' }),
        expect.stringMatching(/.+/),
      )
    })
  })

  it('個別支払確定ダイアログは口座番号を出さず本人依頼導線と明細作成チェックを持ち、明細失敗時に警告する', async () => {
    mocks.createStatement.mockRejectedValueOnce(new ApiError(422, 'statement fail'))

    render(
      React.createElement(AffiliatePaymentConfirmDialog, {
        target: { id: 'aff-1', name: '山田太郎' },
        accountId: 'acc-1',
        settlement: sampleSettlement.affiliates[1],
        periodTo: '2026-10-31',
        onClose: vi.fn(),
        onConfirmed: vi.fn(),
      }),
    )

    await screen.findByRole('button', { name: /10,000.*確定する/ })
    expect(document.body.textContent).toContain('口座番号は本人だけに表示します')
    expect(document.body.textContent).toContain('支払明細を作成して、この方のLINEに知らせる')
    expect(document.body.textContent).toContain('本人にLINEで依頼する')
    expect(document.body.textContent).not.toContain('却下した2件')
    expect(document.body.querySelector('[data-design-node="GqFTV"]')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /10,000.*確定する/ }))
    await waitFor(() => {
      expect(document.body.textContent).toMatch(/支払いは確定しました[\s\S]*支払明細とLINE通知を作れませんでした/)
    })
  })
})
