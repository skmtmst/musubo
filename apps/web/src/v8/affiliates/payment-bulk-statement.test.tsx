// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { AffiliateShell } from './frame'

const mocks = vi.hoisted(() => ({
  accountId: 'acc-1' as string | null,
  unpaidSettlements: vi.fn(async () => ({ success: true, data: { items: [], hasMore: false } })),
  settlementPreview: vi.fn(),
  paymentSummaries: vi.fn(),
  settlementCurrent: vi.fn(),
  closeSettlement: vi.fn(),
  createStatement: vi.fn(),
  resendStatementNotice: vi.fn(),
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

const defaultLedgerIssued = vi.hoisted(
  () => new Map<string, LedgerNotice>(),
)

type LedgerNotice = { status: 'sent' | 'failed' | 'unknown' | 'skipped'; retryable: boolean; statementId?: string }
/** 発行・送り直しの返事を、次に読む台帳へ写す。 */
const keepInLedger = vi.hoisted(() => (input: unknown, res: unknown) => {
  const { affiliateId } = (input ?? {}) as { affiliateId?: string }
  const typed = res as undefined | { success?: boolean; data?: { id?: string; statementId?: string }; notificationStatus?: LedgerNotice['status']; notificationRetryable?: boolean }
  if (typed?.success && affiliateId) {
    const status = typed.notificationStatus ?? 'sent'
    defaultLedgerIssued.set(affiliateId, { status, retryable: status === 'failed' && typed.notificationRetryable === true, statementId: typed.data?.id ?? typed.data?.statementId })
  }
  return res
})

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      affiliates: {
        ...actual.api.affiliates,
        unpaidSettlements: mocks.unpaidSettlements,
        settlementPreview: (...args: unknown[]) => mocks.settlementPreview(...args),
        paymentSummaries: (...args: unknown[]) => mocks.paymentSummaries(...args),
        settlementCurrent: (...args: unknown[]) => mocks.settlementCurrent(...args),
        closeSettlement: (...args: unknown[]) => mocks.closeSettlement(...args),
        createStatement: async (...args: unknown[]) => keepInLedger(args[0], await mocks.createStatement(...args)),
        resendStatementNotice: async (...args: unknown[]) => keepInLedger(args[1], await mocks.resendStatementNotice(...args)),
      },
    },
  }
})

import PaymentTab from './payment'
import { ApiError } from '@/lib/api/transport/errors'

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

function makeClosedLedger(overrides: Record<string, unknown> = {}) {
  return {
    settlementId: 'stl-1',
    state: 'closed',
    version: 1,
    closedAt: '2026-10-31T15:00:00Z',
    totalAmount: 23000,
    conversionCount: 5,
    periodFrom: THREE_AFFILIATES_PREVIEW.periodFrom,
    periodTo: THREE_AFFILIATES_PREVIEW.periodTo,
    affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item) => ({
      ...item,
      statementIssued: false,
    })),
    batch: null,
    ...overrides,
  }
}

function Shell({ accountId, accountName }: { accountId: string | null; accountName?: string | null }) {
  return (
    <AffiliateShell.Provider
      value={{
        tab: 'payment',
        readonly: false,
        rolePending: false,
        narrow: false,
        accountId,
        ...(accountName !== undefined ? { accountName } : {}),
        counts: {},
        setCount: () => {},
        focusAffiliateId: null,
      } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}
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
    defaultLedgerIssued.clear()
    mocks.settlementPreview.mockResolvedValue({ success: true, data: THREE_AFFILIATES_PREVIEW })
    mocks.paymentSummaries.mockResolvedValue({ success: true, data: [] })
    mocks.settlementCurrent.mockResolvedValue({ success: true, data: null })
    mocks.closeSettlement.mockImplementation(async () => {
      mocks.settlementCurrent.mockImplementation(async () => ({
        success: true,
        data: makeClosedLedger({
          affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item) => {
            const issued = defaultLedgerIssued.get(item.affiliateId)
            return {
              ...item,
              statementIssued: Boolean(issued),
              ...(issued
                ? {
                    statementId: issued.statementId,
                    statementNotificationStatus: issued.status,
                    statementNotificationRetryable: issued.retryable,
                  }
                : {}),
            }
          }),
        }),
      }))
      return {
        success: true,
        data: {
          kind: 'created',
          settlementId: 'stl-1',
          totalAmount: 23000,
          conversionCount: 5,
          version: 1,
          closedAt: '2026-10-31T15:00:00Z',
        },
      }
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
    expect(dialog.textContent).toContain('条件に合う未発行の 1 人')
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
        notificationStatus: 'sent',
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-2' },
        notificationStatus: 'sent',
      })
      .mockResolvedValueOnce({
        success: true,
        data: { id: 'st-3' },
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
        notificationStatus: 'sent',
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
    mocks.resendStatementNotice
      .mockResolvedValueOnce({
        success: true,
        data: { statementId: 'st-2' },
        notificationAttempted: true,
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

    /* 送り直しは、作った明細のIDを付けた専用の口だけを使い、明細を作る口は呼ばない。 */
    await waitFor(() => expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(1))
    expect(mocks.resendStatementNotice).toHaveBeenCalledWith('st-2', { lineAccountId: 'acc-1', settlementId: 'stl-1', affiliateId: 'aff-2' })
    expect(mocks.createStatement).toHaveBeenCalledTimes(3)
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

  it('応答切れ（通信切断）は「発行できませんでした」と言い切らず「発行できたか確認できませんでした」に分け、押し直しで同じ鍵を使う', async () => {
    let firstAttempt = true
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => {
      if (input.affiliateId === 'aff-2' && firstAttempt) {
        firstAttempt = false
        throw new Error('通信できませんでした。接続を確かめて、もう一度お試しください。')
      }
      return {
        success: true,
        data: { id: `st-${input.affiliateId}` },
        created: input.affiliateId !== 'aff-2',
        alreadyIssued: input.affiliateId === 'aff-2',
        notificationAttempted: input.affiliateId !== 'aff-2',
      }
    })

    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    expect((await screen.findAllByText(/発行できたか確認できませんでした/)).length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toContain('支払明細を発行できませんでした')

    const retryDialog = await screen.findByRole('dialog')
    fireEvent.click(within(retryDialog).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(4))

    const aff2Keys = mocks.createStatement.mock.calls
      .filter((call) => (call[0] as { affiliateId: string }).affiliateId === 'aff-2')
      .map((call) => call[1])
    expect(aff2Keys).toHaveLength(2)
    expect(aff2Keys[0]).toBe(aff2Keys[1])
  })

  it('ほかの画面で作っている途中の人は、失敗と言い切らず、台帳を読んで今の状態を出す', async () => {
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => {
      if (input.affiliateId === 'aff-2') throw new ApiError(409, '明細を作っている途中です。知らせは送っていません。少し待って読み直してください', 'STATEMENT_PREPARING')
      return { success: true, data: { id: `st-${input.affiliateId}` }, created: true, alreadyIssued: false, notificationAttempted: true, notificationStatus: 'sent' }
    })
    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()
    const reads = mocks.settlementCurrent.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.settlementCurrent.mock.calls.length).toBeGreaterThan(reads))
    expect(await screen.findByText(/：明細を作っている途中です。知らせは送っていません。/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('支払明細を発行できませんでした')
  })

  it.each([new ApiError(408,'時間切れ'),new ApiError(0,'接続失敗'),new Error('aborted')])('発行で %s は確認できない扱い、再試行の鍵は同じ', async (cause) => {
    let firstAttempt = true
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => {
      if (input.affiliateId === 'aff-2' && firstAttempt) {
        firstAttempt = false
        throw cause
      }
      return {
        success: true,
        data: { id: `st-${input.affiliateId}` },
        created: input.affiliateId !== 'aff-2',
        alreadyIssued: input.affiliateId === 'aff-2',
        notificationAttempted: input.affiliateId !== 'aff-2',
      }
    })

    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    expect((await screen.findAllByText(/発行できたか確認できませんでした/)).length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toContain('支払明細を発行できませんでした')

    const retryDialog = await screen.findByRole('dialog')
    fireEvent.click(within(retryDialog).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(4))

    const aff2Keys = mocks.createStatement.mock.calls
      .filter((call) => (call[0] as { affiliateId: string }).affiliateId === 'aff-2')
      .map((call) => call[1])
    expect(aff2Keys).toHaveLength(2)
    expect(aff2Keys[0]).toBe(aff2Keys[1])
  })

  it('その場で締めた後でも応答切れ時に締めを読み直し、サーバーで発行済みなら発行済みへ移す', async () => {
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => {
      if (input.affiliateId === 'aff-2') {
        mocks.settlementCurrent.mockResolvedValue({
          success: true,
          data: makeClosedLedger({
            affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item) => ({
              ...item,
              statementIssued: true,
            })),
          }),
        })
        throw new TypeError('Failed to fetch')
      }
      return {
        success: true,
        data: { id: `st-${input.affiliateId}` },
        created: true,
        notificationAttempted: true,
      }
    })

    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    const doneBtn = await screen.findByRole('button', { name: '支払明細は全員分を発行済み' })
    expect((doneBtn as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(/発行できたか確認できませんでした/)).toBeNull()
    expect(screen.queryByText(/支払明細を発行できませんでした/)).toBeNull()
  })

  it('送信中に店を A→B→A と切り替えても別店を汚さず、店名つきの消えない知らせ・未確認の名前・同じ鍵を保つ', async () => {
    let releaseBatch!: () => void
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve
    })
    let firstAff2 = true
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => {
      if (firstAff2) await batchGate
      if (input.affiliateId === 'aff-2' && firstAff2) {
        firstAff2 = false
        throw new TypeError('Failed to fetch')
      }
      return {
        success: true,
        data: { id: `st-${input.affiliateId}` },
        created: true,
        notificationAttempted: true,
      }
    })

    const view = render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))

    const firstKeyForAff2 = mocks.createStatement.mock.calls.find(
      (call) => (call[0] as { affiliateId: string }).affiliateId === 'aff-2',
    )?.[1]

    // 別店 B に切り替え中に A のバッチが完了しても、B の画面には A の失敗帯を混ぜず、消えない知らせに A の店名で出す
    mocks.settlementCurrent.mockResolvedValue({ success: true, data: null })
    view.rerender(<Shell accountId="acc-2" accountName="二号店LINE" />)
    await waitFor(() => expect(screen.queryByText('締めました')).toBeNull())

    mocks.notifyToast.mockClear()
    mocks.settlementCurrent.mockResolvedValue({
      success: true,
      data: makeClosedLedger({
        affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item) => ({
          ...item,
          statementIssued: item.affiliateId !== 'aff-2',
        })),
      }),
    })
    releaseBatch()

    await waitFor(() => expect(mocks.notifyToast).toHaveBeenCalled())
    const [toastMsg, toastOpts] = mocks.notifyToast.mock.calls[0] as [string, { duration?: number; tone?: string }]
    expect(toastMsg).toContain('本店LINE')
    expect(toastMsg).toContain('佐藤花子')
    expect(toastOpts?.duration).toBe(0)
    // 二号店 B の画面には本店 A の未確認帯を出さない
    expect(screen.queryByText(/佐藤花子：/)).toBeNull()

    // 本店 A に戻ると、未確認だった佐藤花子の帯が残り、押し直しでは aff-2 だけに同じ鍵で送る
    view.rerender(<Shell accountId="acc-1" accountName="本店LINE" />)
    await screen.findByText(/佐藤花子：/)
    const staleDialog = screen.queryByRole('dialog')
    if (staleDialog) {
      fireEvent.click(within(staleDialog).getByRole('button', { name: 'キャンセル' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    }

    const retryOpenBtn = await screen.findByRole('button', { name: '支払明細をまとめて出す（残り 1 人）' })
    fireEvent.click(retryOpenBtn)
    const retryDialog = await screen.findByRole('dialog')
    fireEvent.click(within(retryDialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(4))
    const fourthCall = mocks.createStatement.mock.calls[3]!
    expect((fourthCall[0] as { affiliateId: string }).affiliateId).toBe('aff-2')
    expect(fourthCall[1]).toBe(firstKeyForAff2)
  })

  it('送信中に画面を離れて全員失敗したときも、店名つきの消えない知らせを出す', async () => {
    let releaseBatch!: () => void
    const batchGate = new Promise<void>((resolve) => {
      releaseBatch = resolve
    })
    mocks.createStatement.mockImplementation(async () => {
      await batchGate
      throw new TypeError('Failed to fetch')
    })

    const view = render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()
    mocks.notifyToast.mockClear()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))

    view.unmount()
    releaseBatch()

    await waitFor(() => expect(mocks.notifyToast).toHaveBeenCalled())
    const [toastMsg, toastOpts] = mocks.notifyToast.mock.calls[0] as [string, { duration?: number; tone?: string }]
    expect(toastMsg).toContain('本店LINE')
    expect(toastMsg).toContain('3 人')
    expect(toastOpts?.duration).toBe(0)
  })

  it('送る直前の確かめで締め台帳が見つからない（data: null）ときは1件も送らずに止める', async () => {
    mocks.settlementCurrent
      .mockResolvedValueOnce({ success: true, data: makeClosedLedger() })
      .mockResolvedValueOnce({ success: true, data: null })

    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    const openBtn = await screen.findByRole('button', { name: '支払明細をまとめて出す' })
    fireEvent.click(openBtn)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => {
      expect(dialog.textContent).toContain('締めの状態を確認できませんでした')
    })
    expect(mocks.createStatement).not.toHaveBeenCalled()
  })

  it('締めた後に開き直して表と台帳の人数が違うときも「条件に合う未発行の n 人」と案内し、12人全員を省略せず表示する', async () => {
    const twelveAffiliates = Array.from({ length: 12 }, (_, i) => ({
      affiliateId: `aff-${i + 1}`,
      affiliateName: `紹介者${i + 1}号`,
      code: `CODE${i + 1}`,
      amount: 1000 * (i + 1),
      grossAmount: 1000 * (i + 1),
      deduction: 0,
      conversionCount: 1,
      bankProfileRegistered: true,
      statementIssued: false,
    }))
    mocks.settlementPreview.mockResolvedValue({
      success: true,
      data: {
        ...THREE_AFFILIATES_PREVIEW,
        affiliates: [twelveAffiliates[0]!],
        totalAmount: 1000,
        conversionCount: 1,
      },
    })
    mocks.settlementCurrent.mockResolvedValue({
      success: true,
      data: makeClosedLedger({
        affiliates: twelveAffiliates,
        totalAmount: 78000,
        conversionCount: 12,
      }),
    })

    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    fireEvent.change(await screen.findByRole('searchbox', { name: '名前・振込先で探す' }), {
      target: { value: '紹介者' },
    })

    const openBtn = await screen.findByRole('button', { name: '支払明細をまとめて出す（条件に合う未発行の 12 人）' })
    fireEvent.click(openBtn)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('条件に合う未発行の 12 人')
    expect(dialog.textContent).not.toContain('ほか ')
    for (let i = 1; i <= 12; i += 1) {
      expect(dialog.textContent).toContain(`紹介者${i}号`)
    }
  })

  it('確認窓を開いた後にサーバーで他担当者が発行済みにした人を除外し、発行ボタンの同期2連打でも二重送信しない', async () => {
    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')

    // 窓を開いた後に aff-1 が別担当者によって発行済みになった状態
    mocks.settlementCurrent.mockResolvedValueOnce({
      success: true,
      data: makeClosedLedger({
        affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item, idx) => ({
          ...item,
          statementIssued: idx === 0,
        })),
      }),
    })

    const confirmBtn = within(dialog).getByRole('button', { name: '支払明細を発行する' })
    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(2))
    expect(mocks.createStatement.mock.calls.map((c) => (c[0] as { affiliateId: string }).affiliateId)).toEqual([
      'aff-2',
      'aff-3',
    ])
  })

  it('LINEにつながっていない人（skipped）を「LINE通知を依頼しました」と誤表示せず、知らせていない事と名前を画面に残す', async () => {
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => ({
      success: true,
      data: { id: `st-${input.affiliateId}` },
      created: true,
      alreadyIssued: false,
      notificationAttempted: input.affiliateId !== 'aff-3',
      notificationStatus: input.affiliateId === 'aff-3' ? 'skipped' : 'sent',
      notificationRetryable: false,
    }))

    const view = render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()
    mocks.notifyToast.mockClear()

    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '支払明細を発行する' }))

    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    // 3人全員へ通知したかのようなメッセージを出さない
    const toastMessages = mocks.notifyToast.mock.calls.map((c) => String(c[0]))
    expect(toastMessages).not.toContain('3 人分の支払明細を発行し、LINE通知を依頼しました。')
    expect(toastMessages.some((msg) => msg.includes('LINEにつながっていない'))).toBe(true)

    // 誰に知らせていないかが画面に残る（再送不要なので再送ボタンは出さない）
    expect(await screen.findByText(/鈴木一郎：LINEにつながっていないため知らせていません/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'LINEの知らせだけ送り直す' })).toBeNull()

    // 画面を開き直してもサーバーが skipped を返せば同じ案内が残る
    view.unmount()
    mocks.settlementCurrent.mockResolvedValue({
      success: true,
      data: makeClosedLedger({
        affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item) => ({
          ...item,
          statementIssued: true,
          statementNotificationStatus: item.affiliateId === 'aff-3' ? 'skipped' : 'sent',
          statementNotificationRetryable: false,
        })),
      }),
    })
    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    expect(await screen.findByText(/鈴木一郎：LINEにつながっていないため知らせていません/)).toBeTruthy()
  })

  it('LINEの知らせの送り直しが通信切れになったときは無言で終わらず、失敗とは言わずに確認できないことを画面に出す', async () => {
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => ({
      success: true,
      data: { id: `st-${input.affiliateId}` },
      created: true,
      alreadyIssued: false,
      notificationAttempted: true,
      notificationStatus: 'failed',
      notificationRetryable: true,
    }))

    render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()
    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))

    const resendBtn = await screen.findByRole('button', { name: 'LINEの知らせだけ送り直す' })
    mocks.notifyToast.mockClear()
    mocks.resendStatementNotice.mockRejectedValue(new TypeError('Failed to fetch'))
    fireEvent.click(resendBtn)

    await waitFor(() => expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(3))
    expect(mocks.createStatement).toHaveBeenCalledTimes(3)
    await waitFor(() => {
      expect(mocks.notifyToast).toHaveBeenCalledWith(
        expect.stringContaining('3 人分はLINEの知らせを送り直せたか確認できませんでした'),
        expect.objectContaining({ tone: 'error' }),
      )
    })
    expect(document.body.textContent).toContain('山田太郎：返事が無く、送り直せたか確認できませんでした')
    expect(document.body.textContent).not.toContain('失敗しました')
    expect(screen.queryByRole('button', { name: 'LINEの知らせだけ送り直す' })).toBeNull()
  })

  it('別の担当者がLINEの知らせを再送したあと締めを再読込したら、画面の古い未達記憶よりサーバーの最新値（sent）を優先し、未発行に戻った明細は対象に戻す', async () => {
    mocks.createStatement.mockImplementation(async (input: { affiliateId: string }) => ({
      success: true,
      data: { id: `st-${input.affiliateId}` },
      created: true,
      alreadyIssued: false,
      notificationAttempted: true,
      notificationStatus: 'failed',
      notificationRetryable: true,
    }))

    const view = render(<Shell accountId="acc-1" accountName="本店LINE" />)
    await closePeriodOnTheSpot()
    fireEvent.click(screen.getByRole('button', { name: '支払明細をまとめて出す' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '支払明細を発行する' }))
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(3))
    await screen.findByRole('button', { name: 'LINEの知らせだけ送り直す' })

    // 別店へ切り替えて戻った時点で、サーバーでは aff-1・aff-2 が通知済み、aff-3 は明細未発行（取り消し）に変わっていた場合
    mocks.settlementCurrent.mockResolvedValue({ success: true, data: null })
    view.rerender(<Shell accountId="acc-2" accountName="二号店LINE" />)
    await waitFor(() => expect(screen.queryByText('締めました')).toBeNull())

    mocks.settlementCurrent.mockResolvedValue({
      success: true,
      data: makeClosedLedger({
        affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item) => ({
          ...item,
          statementIssued: item.affiliateId !== 'aff-3',
          statementNotificationStatus: item.affiliateId !== 'aff-3' ? 'sent' : undefined,
          statementNotificationRetryable: false,
        })),
      }),
    })
    view.rerender(<Shell accountId="acc-1" accountName="本店LINE" />)

    // aff-1・aff-2 の未達帯は消え、未発行になった aff-3（残り1人）が再び発行対象に戻る
    const remainingBtn = await screen.findByRole('button', { name: '支払明細をまとめて出す（残り 1 人）' })
    expect((remainingBtn as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/LINEの知らせが届いていません/)).toBeNull()
    expect(screen.queryByText(/LINEの知らせの送達を確認できていません/)).toBeNull()
    expect(screen.queryByText(/山田太郎：/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'LINEの知らせだけ送り直す' })).toBeNull()
  })

  it('LINEの知らせの送り直し中に店を切り替えたときも、完了時に元の店名つきの消えない知らせを出す', async () => {
    mocks.settlementCurrent.mockResolvedValue({
      success: true,
      data: makeClosedLedger({
        affiliates: THREE_AFFILIATES_PREVIEW.affiliates.map((item) => ({
          ...item,
          statementIssued: true,
          statementId: `st-${item.affiliateId}`,
          statementNotificationStatus: item.affiliateId === 'aff-2' ? 'failed' : 'sent',
          statementNotificationRetryable: item.affiliateId === 'aff-2',
        })),
      }),
    })

    let releaseResend!: () => void
    const resendGate = new Promise<void>((resolve) => {
      releaseResend = resolve
    })
    mocks.resendStatementNotice.mockImplementation(async () => {
      await resendGate
      return {
        success: true,
        data: { statementId: 'st-aff-2' },
        created: false,
        alreadyIssued: true,
        notificationAttempted: true,
        notificationRetried: true,
        notificationStatus: 'sent',
        notificationRetryable: false,
      }
    })

    const view = render(<Shell accountId="acc-1" accountName="本店LINE" />)
    const resendBtn = await screen.findByRole('button', { name: 'LINEの知らせだけ送り直す' })
    fireEvent.click(resendBtn)
    await waitFor(() => expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(1))

    mocks.settlementCurrent.mockResolvedValue({ success: true, data: null })
    view.rerender(<Shell accountId="acc-2" accountName="二号店LINE" />)
    await waitFor(() => expect(screen.queryByText('締めました')).toBeNull())

    mocks.notifyToast.mockClear()
    releaseResend()

    await waitFor(() => expect(mocks.notifyToast).toHaveBeenCalled())
    const [toastMsg, toastOpts] = mocks.notifyToast.mock.calls[0] as [string, { duration?: number }]
    expect(toastMsg).toContain('本店LINE')
    expect(toastOpts?.duration).toBe(0)
  })
})
