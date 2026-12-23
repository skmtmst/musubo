// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { ApiError } from '@/lib/api'
import { AffiliateShell } from './frame'

const mocks = vi.hoisted(() => ({
  settlementPreview: vi.fn(),
  paymentSummaries: vi.fn(),
  settlementCurrent: vi.fn(),
  createStatement: vi.fn(),
  notifyToast: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/affiliates',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/shared/toast', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/shared/toast')>(),
  notifyToast: (...args: unknown[]) => mocks.notifyToast(...args),
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, affiliates: { ...actual.api.affiliates, ...mocks } } }
})

import PaymentTab from './payment'

type Notice = { status: 'sent' | 'failed' | 'unknown' | 'skipped'; retryable?: boolean }
const PEOPLE = [['aff-1', '山田太郎'], ['aff-2', '佐藤花子'], ['aff-3', '鈴木一郎']] as const
const PERIOD = { periodFrom: '2026-10-01T00:00:00.000Z', periodTo: '2026-10-31T14:59:59.999Z' }
const people = () => PEOPLE.map(([affiliateId, affiliateName]) => ({
  affiliateId, affiliateName, code: affiliateId, amount: 1000, grossAmount: 1000, deduction: 0, conversionCount: 1, bankProfileRegistered: true,
}))
const ledger = (notices: Notice[]) => ({
  success: true,
  data: {
    settlementId: 'stl-1', state: 'closed', version: 1, closedAt: '2026-10-31T15:00:00Z', totalAmount: 3000, conversionCount: 3, ...PERIOD, batch: null,
    affiliates: people().map((item, index) => ({
      ...item, statementIssued: true,
      statementNotificationStatus: notices[index]!.status,
      statementNotificationRetryable: notices[index]!.retryable ?? false,
    })),
  },
})
const FAILED: Notice = { status: 'failed', retryable: true }
const SENT: Notice = { status: 'sent' }
const sentReply = { success: true, data: { id: 'st' }, created: false, alreadyIssued: true, notificationStatus: 'sent', notificationRetryable: false }

function Shell({ accountId = 'acc-1', accountName = '本店LINE' }: { accountId?: string; accountName?: string }) {
  return (
    <AffiliateShell.Provider value={{
      tab: 'payment', readonly: false, rolePending: false, narrow: false, accountId, accountName,
      counts: {}, setCount: () => {}, focusAffiliateId: null,
    } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
      <PaymentTab />
    </AffiliateShell.Provider>
  )
}

const RESEND = { name: 'LINEの知らせだけ送り直す' }
const RELOAD = { name: '明細の状態を読み直す' }
const replies = (byId: Record<string, () => Promise<unknown>>) => {
  mocks.createStatement.mockImplementation((input: { affiliateId: string }) => byId[input.affiliateId]!())
}
const toastText = () => mocks.notifyToast.mock.calls.map((call) => String(call[0])).join('\n')
const resend = async () => { fireEvent.click(await screen.findByRole('button', RESEND)) }

describe('LINEの知らせの再送で返事が無かった人', () => {
  beforeEach(() => {
    flushListUrlState()
    window.history.replaceState(null, '', '/affiliates?tab=payment')
    vi.clearAllMocks()
    mocks.settlementPreview.mockResolvedValue({ success: true, data: { lineAccountId: 'acc-1', ...PERIOD, currency: 'JPY', totalAmount: 3000, conversionCount: 3, affiliates: people(), previewVersion: 'a'.repeat(64) } })
    mocks.paymentSummaries.mockResolvedValue({ success: true, data: [] })
    mocks.settlementCurrent.mockResolvedValue(ledger([FAILED, FAILED, FAILED]))
  })
  afterEach(cleanup)

  it('送れた人・失敗した人・確認できない人を分けて数え、確認できない人は再送の対象から外す', async () => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    replies({
      'aff-1': async () => sentReply,
      'aff-2': async () => { throw new ApiError(409, '締め内容が更新されています', 'VERSION_CONFLICT') },
      'aff-3': async () => { throw new TypeError('Failed to fetch') },
    })
    mocks.settlementCurrent.mockResolvedValue(ledger([SENT, FAILED, FAILED]))
    await resend()
    await waitFor(() => expect(mocks.notifyToast).toHaveBeenCalled())
    expect(toastText()).toBe('LINEの知らせ：送り直した 1 人・失敗 1 人・送り直せたか確認できない 1 人')
    expect(screen.getByText(/1 人分のLINEの知らせを送り直しましたが、1 人分は失敗しました：佐藤花子/)).toBeTruthy()
    expect(screen.getByText(/鈴木一郎：返事が無く、送り直せたか確認できませんでした/)).toBeTruthy()
    expect(screen.getByText(/届いていない 1 人・届いたか確認できない 1 人/)).toBeTruthy()

    mocks.createStatement.mockClear()
    replies({ 'aff-2': async () => sentReply })
    await resend()
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(1))
    expect(mocks.createStatement.mock.calls[0]![0]).toMatchObject({ affiliateId: 'aff-2' })
  })

  it.each([
    ['応答の途切れ', () => new TypeError('Failed to fetch')],
    ['時間切れ', () => new ApiError(408, '時間切れ')],
    ['サーバーの不調', () => new ApiError(503, '一時的な不調')],
    ['理由の分からない中断', () => new Error('aborted')],
  ])('%s は失敗と言わず、読み直すまで送り直せない', async (_name, cause) => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.createStatement.mockImplementation(async () => { throw cause() })
    mocks.settlementCurrent.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    expect(await screen.findByRole('button', RELOAD)).toBeTruthy()
    expect(screen.queryByRole('button', RESEND)).toBeNull()
    expect(toastText()).toContain('3 人分はLINEの知らせを送り直せたか確認できませんでした')
    expect(toastText()).not.toContain('失敗')
    expect(document.body.textContent).not.toContain('失敗しました')
  })

  it('読み直しは何も送らず、台帳で未達と分かった人だけ送り直せるように戻す', async () => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.createStatement.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    const reload = await screen.findByRole('button', RELOAD)
    await waitFor(() => expect((reload as HTMLButtonElement).disabled).toBe(false))
    expect(mocks.createStatement).toHaveBeenCalledTimes(3)

    mocks.settlementCurrent.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(reload)
    expect(await screen.findByText(/明細の状態を読み直せませんでした/)).toBeTruthy()
    expect(screen.queryByRole('button', RESEND)).toBeNull()

    mocks.settlementCurrent.mockResolvedValue(ledger([SENT, FAILED, { status: 'unknown' }]))
    fireEvent.click(screen.getByRole('button', RELOAD))
    await screen.findByRole('button', RESEND)
    expect(screen.queryByRole('button', RELOAD)).toBeNull()
    expect(mocks.createStatement).toHaveBeenCalledTimes(3)
    replies({ 'aff-2': async () => sentReply })
    await resend()
    await waitFor(() => expect(mocks.createStatement).toHaveBeenCalledTimes(4))
    expect(mocks.createStatement.mock.calls[3]![0]).toMatchObject({ affiliateId: 'aff-2' })
  })

  it('明細は発行済みのまま扱い、案内を残す（再発行も送り直しもできない）', async () => {
    mocks.settlementCurrent.mockResolvedValue(ledger([SENT, FAILED, SENT]))
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.settlementCurrent.mockRejectedValue(new TypeError('Failed to fetch'))
    mocks.createStatement.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    expect(await screen.findByText(/佐藤花子：返事が無く、送り直せたか確認できませんでした/)).toBeTruthy()
    expect(mocks.createStatement).toHaveBeenCalledTimes(1)
    expect(mocks.createStatement.mock.calls[0]![0]).toMatchObject({ settlementId: 'stl-1', affiliateId: 'aff-2', lineAccountId: 'acc-1' })
    expect(screen.getByRole('button', { name: '支払明細は全員分を発行済み' })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', RESEND)).toBeNull()
  })

  it('欄の名前 value の失敗でも帯を出し、関係のない件数の欄を赤くしない', async () => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.createStatement.mockRejectedValue(new TypeError('Failed to fetch'))
    mocks.settlementCurrent.mockImplementation(() => { throw new ApiError(422, '再送の確認に失敗', 'VALIDATION_ERROR', undefined, undefined, undefined, { value: '再送の確認に失敗' }) })
    await resend()
    expect(await screen.findByText(/再送の確認に失敗/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '1ページに出す件数' }).getAttribute('aria-invalid')).not.toBe('true')
  })

  it('ほかの店へ切り替えた後の知らせでも、確認できない人を失敗に数えない', async () => {
    const view = render(<Shell />)
    await screen.findByRole('button', RESEND)
    const release: Array<() => void> = []
    replies({
      'aff-1': async () => sentReply,
      'aff-2': async () => { throw new ApiError(409, '締め内容が更新されています', 'VERSION_CONFLICT') },
      'aff-3': () => new Promise((_resolve, reject) => { release.push(() => reject(new TypeError('Failed to fetch'))) }),
    })
    await resend()
    await waitFor(() => expect(release).toHaveLength(1))
    view.rerender(<Shell accountId="acc-2" accountName="二号店LINE" />)
    release[0]!()
    await waitFor(() => expect(toastText()).toContain('本店LINEのLINEの知らせ再送'))
    expect(toastText()).toContain('1 人分を送り直しました／1 人分は失敗（佐藤花子）／1 人分は送り直せたか未確認（鈴木一郎）')
  })
})
