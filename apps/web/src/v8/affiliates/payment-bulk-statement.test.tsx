// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliateShell } from './frame'

const mocks = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  settlementPreview: vi.fn(),
  paymentSummaries: vi.fn(),
  settlementCurrent: vi.fn(),
  closeSettlement: vi.fn(),
  createStatement: vi.fn(),
  notifyToast: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))

vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))

vi.mock('@/components/shared/operation-target-summary', () => ({
  default: ({ accounts }: { accounts: Array<{ id: string }> }) => (
    <div data-testid="operation-account">{accounts.map((a) => a.id).join(',')}</div>
  ),
}))

vi.mock('@/components/shared/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/shared/toast')>()
  return {
    ...actual,
    notifyToast: (...args: unknown[]) => mocks.notifyToast(...args),
  }
})

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliates: {
        ...actual.api.affiliates,
        settlementPreview: (...args: unknown[]) => mocks.settlementPreview(...args),
        paymentSummaries: (...args: unknown[]) => mocks.paymentSummaries(...args),
        settlementCurrent: (...args: unknown[]) => mocks.settlementCurrent(...args),
        closeSettlement: (...args: unknown[]) => mocks.closeSettlement(...args),
        createStatement: (...args: unknown[]) => mocks.createStatement(...args),
      },
    },
  }
})

import PaymentTab from './payment'

const THREE_AFFILIATES_PREVIEW = {
  lineAccountId: 'acc-1',
  periodFrom: '2026-10-01T00:00:00.000Z',
  periodTo: '2026-10-31T14:59:59.999Z',
  currency: 'JPY' as const,
  totalAmount: 23000,
  conversionCount: 5,
  affiliates: [
    {
      affiliateId: 'aff-1',
      affiliateName: '山田太郎',
      code: 'YAMADA',
      amount: 10000,
      grossAmount: 10000,
      deduction: 0,
      conversionCount: 2,
      bankProfileRegistered: true,
    },
    {
      affiliateId: 'aff-2',
      affiliateName: '佐藤花子',
      code: 'SATO',
      amount: 5000,
      grossAmount: 5000,
      deduction: 0,
      conversionCount: 1,
      bankProfileRegistered: true,
    },
    {
      affiliateId: 'aff-3',
      affiliateName: '鈴木一郎',
      code: 'SUZUKI',
      amount: 8000,
      grossAmount: 8000,
      deduction: 0,
      conversionCount: 2,
      bankProfileRegistered: false,
    },
  ],
  previewVersion: 'a'.repeat(64),
}

function Shell({ accountId }: { accountId: string | null }) {
  return (
    <AffiliateShell.Provider
      value={{
        tab: 'payment',
        readonly: false,
        rolePending: false,
        narrow: false,
        accountId,
        counts: {},
        setCount: () => {},
        focusAffiliateId: null,
      }}
    >
      <PaymentTab />
    </AffiliateShell.Provider>
  )
}

async function closePeriodOnTheSpot() {
  fireEvent.click(await screen.findByRole('button', { name: /期間を締める/ }))
  fireEvent.click(await screen.findByRole('button', { name: /^締める$/ }))
  await screen.findByText('締めました')
}

describe('支払明細のまとめて発行の対象固定と確認窓', () => {
  beforeEach(() => {
    flushListUrlState()
    window.history.replaceState(null, '', '/affiliates?tab=payment')
    mocks.accountId = 'acc-1'
    vi.clearAllMocks()
    mocks.settlementPreview.mockResolvedValue({ success: true, data: THREE_AFFILIATES_PREVIEW })
    mocks.paymentSummaries.mockResolvedValue({ success: true, data: [] })
    mocks.settlementCurrent.mockResolvedValue({ success: true, data: null })
    mocks.closeSettlement.mockResolvedValue({
      success: true,
      data: {
        kind: 'created',
        settlementId: 'stl-1',
        totalAmount: 23000,
        conversionCount: 5,
        version: 1,
        closedAt: '2026-10-31T15:00:00Z',
      },
    })
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => ({
      success: true,
      data: {
        id: `st-${input.affiliateId}`,
        lineAccountId: 'acc-1',
        affiliateId: input.affiliateId,
        settlementId: 'stl-1',
        totalAmount: 10000,
        status: 'issued',
        version: 1,
        expiresAt: null,
        createdAt: '2026-10-31T15:01:00Z',
      },
      notificationAttempted: true,
    }))
  })

  afterEach(() => {
    cleanup()
  })

  it('絞り込み中は表示中の人数・名前・合計額・LINE通知の案内を確認窓に出し、表示中の相手だけに発行する', async () => {
    render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    fireEvent.change(screen.getByRole('searchbox', { name: '名前・振込先で探す' }), {
      target: { value: '山田' },
    })
    await waitFor(() => {
      expect(screen.queryByText('佐藤花子')).toBeNull()
    })

    const openBtn = screen.getByRole('button', { name: /支払明細をまとめて出す/ })
    fireEvent.click(openBtn)

    // 確認窓が開いた段階では、まだ1件も送信しない
    expect(mocks.createStatement).not.toHaveBeenCalled()

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('表示中の 1 人')
    expect(dialog.textContent).toContain('山田太郎')
    expect(dialog.textContent).toContain('¥10,000')
    expect(dialog.textContent).toContain('LINE で本人へ届きます')
    expect(dialog.textContent).not.toContain('佐藤花子')
    expect(dialog.textContent).not.toContain('鈴木一郎')

    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => {
      expect(mocks.createStatement).toHaveBeenCalledTimes(1)
    })
    expect(mocks.createStatement).toHaveBeenCalledWith(
      expect.objectContaining({
        lineAccountId: 'acc-1',
        settlementId: 'stl-1',
        affiliateId: 'aff-1',
        expectedVersion: 1,
      }),
      expect.any(String),
    )
  })

  it('その場で締めたあとも発行済みの人を外して残りだけを対象にし、全員完了後はボタンを止めて理由を出す', async () => {
    render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    // まず山田だけに絞って1人分を発行する
    const searchBox = screen.getByRole('searchbox', { name: '名前・振込先で探す' })
    fireEvent.change(searchBox, { target: { value: '山田' } })
    fireEvent.click(screen.getByRole('button', { name: /支払明細をまとめて出す/ }))
    const firstDialog = await screen.findByRole('dialog')
    fireEvent.click(within(firstDialog).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(1))

    // 絞り込みを外すと、発行済みの山田を除いた残り2人だけが対象になる
    fireEvent.change(searchBox, { target: { value: '' } })
    const remainingBtn = await screen.findByRole('button', { name: '支払明細をまとめて出す（残り 2 人）' })
    expect((remainingBtn as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(remainingBtn)
    const secondDialog = await screen.findByRole('dialog')
    expect(secondDialog.textContent).toContain('2 人')
    expect(secondDialog.textContent).toContain('¥13,000')
    expect(secondDialog.textContent).toContain('佐藤花子')
    expect(secondDialog.textContent).toContain('鈴木一郎')
    expect(secondDialog.textContent).not.toContain('山田太郎')

    fireEvent.click(within(secondDialog).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    expect(mocks.createStatement.mock.calls.map((call) => (call[0] as { affiliateId: string }).affiliateId)).toEqual([
      'aff-1',
      'aff-2',
      'aff-3',
    ])

    // 全員分が済んだらボタンを止め、理由を画面に示す
    const doneBtn = await screen.findByRole('button', { name: '支払明細は全員分を発行済み' })
    expect((doneBtn as HTMLButtonElement).disabled).toBe(true)
    expect(doneBtn.getAttribute('title')).toBe('全員分の支払明細を発行済みです')
    expect(screen.getByText(/全員分の支払明細を発行済みです/)).toBeTruthy()
  })

  it('発行完了の知らせは新しく作成された件数だけを数え、既存応答を新規発行に含めない', async () => {
    mocks.createStatement
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-1' },
        notificationAttempted: true,
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-2' },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-3' },
      })

    render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    expect(mocks.notifyToast).toHaveBeenCalledWith(
      '1 人分の支払明細を発行し、LINE通知を依頼しました（2 人分は発行済みでした）。',
    )
  })

  it('一部だけ失敗したときは誰がなぜ発行できなかったかを画面に残し、再実行では未発行の人だけを対象にする', async () => {
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => {
      if (input.affiliateId === 'aff-2') {
        throw new Error('LINE通知の送信先を確認できませんでした。')
      }
      return {
        success: true,
        data: { id: `st-${input.affiliateId}` },
        notificationAttempted: true,
      }
    })

    render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    expect(mocks.notifyToast).toHaveBeenCalledWith('2 人分の支払明細を発行し、LINE通知を依頼しました。')

    // 窓を閉じたあとも、誰が・なぜ失敗したかが画面の帯に残る
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    expect(screen.getByText(/佐藤花子：LINE通知の送信先を確認できませんでした。/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '支払明細をまとめて出す（残り 1 人）' })).toBeTruthy()
  })

  it('確認窓を開いている間に店舗が変わったら送信を止める', async () => {
    const view = render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByTestId('operation-account').textContent).toBe('acc-1')

    // 店舗を acc-2 に切り替え、さらに acc-1 に戻しても古い確認窓からは送れない
    view.rerender(<Shell accountId="acc-2" />)
    view.rerender(<Shell accountId="acc-1" />)

    const staleDialog = await screen.findByRole('dialog')
    expect(staleDialog.textContent).toContain('店または締めの状態が変わりました')
    const confirmBtn = within(staleDialog).getByRole('button', { name: '支払明細を発行する' }) as HTMLButtonElement
    expect(confirmBtn.disabled).toBe(true)
    fireEvent.click(confirmBtn)
    expect(mocks.createStatement).not.toHaveBeenCalled()
  })

  it('確認窓を開いている間に締めの版やIDが変わったら送信を止める', async () => {
    render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')

    mocks.settlementCurrent.mockResolvedValueOnce({
      success: true,
      data: {
        settlementId: 'stl-1',
        state: 'closed',
        version: 2,
        closedAt: '2026-10-31T15:05:00Z',
        totalAmount: 23000,
        conversionCount: 5,
        periodFrom: THREE_AFFILIATES_PREVIEW.periodFrom,
        periodTo: THREE_AFFILIATES_PREVIEW.periodTo,
        affiliates: [],
        batch: null,
      },
    })

    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => {
      expect(dialog.textContent).toContain('店または締めの状態が変わりました')
    })
    const confirmBtn = within(dialog).getByRole('button', { name: '支払明細を発行する' }) as HTMLButtonElement
    expect(confirmBtn.disabled).toBe(true)
    expect(mocks.createStatement).not.toHaveBeenCalled()
  })

  it('別タブ等で作成済みの明細（alreadyIssued）が返った人を失敗に入れず発行済みと数える', async () => {
    mocks.createStatement
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-1' },
        created: true,
        alreadyIssued: false,
        notificationAttempted: true,
        notificationStatus: 'sent',
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-2' },
        created: false,
        alreadyIssued: true,
        notificationAttempted: true,
        notificationStatus: 'sent',
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-3' },
        created: false,
        alreadyIssued: true,
        notificationStatus: 'sent',
      })

    render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    expect(mocks.notifyToast).toHaveBeenCalledWith(
      '1 人分の支払明細を発行し、LINE通知を依頼しました（2 人分は発行済みでした）。',
    )
    expect(screen.queryByText(/支払明細を発行できませんでした/)).toBeNull()
    const doneBtn = await screen.findByRole('button', { name: '支払明細は全員分を発行済み' })
    expect((doneBtn as HTMLButtonElement).disabled).toBe(true)
  })

  it('LINE通知の一時失敗時は明細を発行済みのまま未達を表示し、知らせだけ送り直せる', async () => {
    mocks.createStatement
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-1' },
        created: true,
        alreadyIssued: false,
        notificationAttempted: true,
        notificationStatus: 'sent',
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-2' },
        created: true,
        alreadyIssued: false,
        notificationAttempted: true,
        notificationStatus: 'failed',
        notificationRetryable: true,
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-3' },
        created: true,
        alreadyIssued: false,
        notificationAttempted: true,
        notificationStatus: 'sent',
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-2' },
        created: false,
        alreadyIssued: true,
        notificationAttempted: true,
        notificationRetried: true,
        notificationStatus: 'sent',
        notificationRetryable: false,
      })

    render(<Shell accountId="acc-1" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))

    // 明細自体は3人全員分が発行済みとなり、未達の知らせ帯と再送ボタンが出る
    const doneBtn = await screen.findByRole('button', { name: '支払明細は全員分を発行済み' })
    expect((doneBtn as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/LINEの知らせが届いていません/)).toBeTruthy()
    expect(screen.getByText(/佐藤花子：LINEの一時エラーで知らせを送れませんでした/)).toBeTruthy()

    const resendBtn = screen.getByRole('button', { name: 'LINEの知らせだけ送り直す' })
    fireEvent.click(resendBtn)

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(4))
    expect(mocks.createStatement).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        lineAccountId: 'acc-1',
        settlementId: 'stl-1',
        affiliateId: 'aff-2',
        expectedVersion: 1,
      }),
      expect.any(String),
    )
    await waitFor(() => {
      expect(screen.queryByText(/LINEの知らせが届いていません/)).toBeNull()
    })
  })

  it('LINE通知の結果が不明（unknown）のときは確認できない旨だけを出して再送ボタンを出さない', async () => {
    mocks.settlementCurrent.mockResolvedValue({
      success: true,
      data: {
        settlementId: 'stl-1',
        state: 'closed',
        version: 1,
        closedAt: '2026-10-31T15:00:00Z',
        totalAmount: 23000,
        conversionCount: 5,
        periodFrom: THREE_AFFILIATES_PREVIEW.periodFrom,
        periodTo: THREE_AFFILIATES_PREVIEW.periodTo,
        affiliates: [
          {
            affiliateId: 'aff-1',
            affiliateName: '山田太郎',
            code: 'YAMADA',
            amount: 10000,
            conversionCount: 2,
            statementIssued: true,
            statementNotificationStatus: 'unknown',
            statementNotificationRetryable: false,
            bankProfileRegistered: true,
          },
          {
            affiliateId: 'aff-2',
            affiliateName: '佐藤花子',
            code: 'SATO',
            amount: 5000,
            conversionCount: 1,
            statementIssued: true,
            statementNotificationStatus: 'sent',
            statementNotificationRetryable: false,
            bankProfileRegistered: true,
          },
          {
            affiliateId: 'aff-3',
            affiliateName: '鈴木一郎',
            code: 'SUZUKI',
            amount: 8000,
            conversionCount: 2,
            statementIssued: true,
            statementNotificationStatus: 'sent',
            statementNotificationRetryable: false,
            bankProfileRegistered: false,
          },
        ],
        batch: null,
      },
    })

    render(<Shell accountId="acc-1" />)

    await screen.findByText(/LINEの知らせの送達を確認できていません/)
    expect(screen.getByText(/山田太郎：通信が切れたため届いたか確認できませんでした/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'LINEの知らせだけ送り直す' })).toBeNull()
  })
})
