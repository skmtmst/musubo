// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { ApiError, type AffiliateSettlementResume } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { AffiliateShell } from './frame'

const mocks = vi.hoisted(() => ({
  unpaidSettlements: vi.fn(async () => ({ success: true, data: { items: [], hasMore: false } })),
  settlementPreview: vi.fn(),
  paymentSummaries: vi.fn(),
  settlementCurrent: vi.fn(),
  createStatement: vi.fn(),
  resendStatementNotice: vi.fn(),
  settlementRecords: vi.fn(async () => ({ success: true, data: { items: [], truncated: false } })),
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
import { acceptLedger, createStatementClock, newStatementMemory } from './statement-memory'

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
      ...item, statementIssued: true, statementId: `st-${item.affiliateId}`,
      statementNotificationStatus: notices[index]!.status,
      statementNotificationRetryable: notices[index]!.retryable ?? false,
    })),
  },
})
const FAILED: Notice = { status: 'failed', retryable: true }
const SENT: Notice = { status: 'sent' }
const sentReply = { success: true, data: { id: 'st' }, created: false, alreadyIssued: true, notificationStatus: 'sent', notificationRetryable: false }

function Shell({ accountId = 'acc-1', accountName = '本店LINE', readonly = false }: { accountId?: string; accountName?: string; readonly?: boolean }) {
  return (
    <AffiliateShell.Provider value={{
      tab: 'payment', readonly, rolePending: false, narrow: false, accountId, accountName,
      counts: {}, setCount: () => {}, focusAffiliateId: null,
    } as React.ComponentProps<typeof AffiliateShell.Provider>['value']}>
      <PaymentTab />
    </AffiliateShell.Provider>
  )
}

const RESEND = { name: 'LINEの知らせだけ送り直す' }
const RELOAD = { name: '明細の状態を読み直す' }
const replies = (byId: Record<string, () => Promise<unknown>>) => {
  mocks.resendStatementNotice.mockImplementation((_statementId: string, input: { affiliateId: string }) => byId[input.affiliateId]!())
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
  /* どの場面でも、送り直しから明細を作る口は呼ばない。 */
  afterEach(() => { cleanup(); verifiedStaffRole(null); expect(mocks.createStatement).not.toHaveBeenCalled() })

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

    /* 2回目も3回目も、断られた人だけへ送る。台帳を読んでいない間、確認できない人の印は消えない。 */
    replies({ 'aff-2': async () => { throw new ApiError(409, '締め内容が更新されています', 'VERSION_CONFLICT') } })
    const ledgerReads = mocks.settlementCurrent.mock.calls.length
    for (const round of [2, 3]) {
      mocks.resendStatementNotice.mockClear()
      mocks.notifyToast.mockClear()
      await waitFor(() => expect(screen.getByRole('button', RESEND)).toHaveProperty('disabled', false))
      await resend()
      await waitFor(() => expect(mocks.notifyToast, `${round}回目`).toHaveBeenCalled())
      expect(mocks.resendStatementNotice.mock.calls.map((call) => call[1].affiliateId), `${round}回目`).toEqual(['aff-2'])
      expect(screen.getByRole('button', RELOAD)).toBeTruthy()
    }
    expect(mocks.settlementCurrent).toHaveBeenCalledTimes(ledgerReads)
  })

  it('リンクの期限が切れた人は、送り直しの対象に入れず理由を出す', async () => {
    const expired = ledger([FAILED, FAILED, SENT])
    Object.assign(expired.data.affiliates[1]!, { statementNotificationRetryable: false, statementLinkState: 'expired' })
    mocks.settlementCurrent.mockResolvedValue(expired)
    replies({ 'aff-1': async () => sentReply })
    render(<Shell />)
    expect(await screen.findByText('佐藤花子：明細のリンクの期限が切れています。知らせは送れません（明細は作成済みです）')).toBeTruthy()
    await resend()
    await waitFor(() => expect(mocks.resendStatementNotice.mock.calls.map((call) => call[1].affiliateId)).toEqual(['aff-1']))
  })

  it('押した時に期限が切れていた人は、理由を出し、次の台帳からは送り直しの対象から外す', async () => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    const expired = ledger([SENT, FAILED, SENT])
    Object.assign(expired.data.affiliates[1]!, { statementNotificationRetryable: false, statementLinkState: 'expired' })
    mocks.settlementCurrent.mockResolvedValue(expired)
    replies({
      'aff-1': async () => sentReply,
      'aff-2': async () => { throw new ApiError(409, '明細のリンクの期限が切れています。知らせは送っていません', 'STATEMENT_LINK_EXPIRED') },
      'aff-3': async () => sentReply,
    })
    await resend()
    expect(await screen.findByText('佐藤花子：明細のリンクの期限が切れています。知らせは送れません（明細は作成済みです）')).toBeTruthy()
    expect(screen.queryByRole('button', RESEND)).toBeNull()
  })

  it('台帳を読めても、その人の状態が分からなければ印を残す', async () => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.resendStatementNotice.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    const reload = await screen.findByRole('button', RELOAD)
    await waitFor(() => expect(reload).toHaveProperty('disabled', false))
    const partial = ledger([FAILED, SENT, SENT])
    delete (partial.data.affiliates[0] as { statementNotificationStatus?: string }).statementNotificationStatus
    mocks.settlementCurrent.mockResolvedValue(partial)
    fireEvent.click(reload)
    await waitFor(() => expect(toastText()).toContain('明細の状態を読み直しました'))
    expect(screen.queryByRole('button', RESEND)).toBeNull()
  })

  it('印は店と締めごとに持ち、同じ紹介者がいるほかの店の再送を止めない', async () => {
    const view = render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.resendStatementNotice.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    await screen.findByRole('button', RELOAD)
    const other = ledger([FAILED, FAILED, FAILED])
    other.data.settlementId = 'stl-2'
    mocks.settlementCurrent.mockResolvedValue(other)
    view.rerender(<Shell accountId="acc-2" accountName="二号店LINE" />)
    await screen.findByRole('button', RESEND)
    expect(screen.queryByRole('button', RELOAD)).toBeNull()
    mocks.resendStatementNotice.mockClear()
    await resend()
    await waitFor(() => expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(3))
    expect(mocks.resendStatementNotice.mock.calls.every((call) => call[1].lineAccountId === 'acc-2' && call[1].settlementId === 'stl-2')).toBe(true)
  })

  it.each([
    ['応答の途切れ', () => new TypeError('Failed to fetch')],
    ['時間切れ', () => new ApiError(408, '時間切れ')],
    ['サーバーの不調', () => new ApiError(503, '一時的な不調')],
    ['理由の分からない中断', () => new Error('aborted')],
  ])('%s は失敗と言わず、読み直すまで送り直せない', async (_name, cause) => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.resendStatementNotice.mockImplementation(async () => { throw cause() })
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
    mocks.resendStatementNotice.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    const reload = await screen.findByRole('button', RELOAD)
    await waitFor(() => expect((reload as HTMLButtonElement).disabled).toBe(false))
    expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(3)

    mocks.settlementCurrent.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(reload)
    expect(await screen.findByText(/明細の状態を読み直せませんでした/)).toBeTruthy()
    expect(screen.queryByRole('button', RESEND)).toBeNull()

    mocks.settlementCurrent.mockResolvedValue(ledger([SENT, FAILED, { status: 'unknown' }]))
    fireEvent.click(screen.getByRole('button', RELOAD))
    await screen.findByRole('button', RESEND)
    expect(screen.queryByRole('button', RELOAD)).toBeNull()
    expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(3)
    replies({ 'aff-2': async () => sentReply })
    await resend()
    await waitFor(() => expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(4))
    expect(mocks.resendStatementNotice.mock.calls[3]![1]).toMatchObject({ affiliateId: 'aff-2' })
  })

  it('明細は発行済みのまま扱い、案内を残す（再発行も送り直しもできない）', async () => {
    mocks.settlementCurrent.mockResolvedValue(ledger([SENT, FAILED, SENT]))
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.settlementCurrent.mockRejectedValue(new TypeError('Failed to fetch'))
    mocks.resendStatementNotice.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    expect(await screen.findByText(/佐藤花子：返事が無く、送り直せたか確認できませんでした/)).toBeTruthy()
    expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(1)
    expect(mocks.resendStatementNotice.mock.calls[0]![1]).toMatchObject({ settlementId: 'stl-1', affiliateId: 'aff-2', lineAccountId: 'acc-1' })
    expect(screen.getByRole('button', { name: '支払明細は全員分を発行済み' })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', RESEND)).toBeNull()
  })

  it('欄の名前 value の失敗でも帯を出し、関係のない件数の欄を赤くしない', async () => {
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.resendStatementNotice.mockRejectedValue(new TypeError('Failed to fetch'))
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


  it('知らせの記録が無い人と、処理の途中の人には、そう伝えて送り直しを出さない', async () => {
    const mixed = ledger([{ status: 'unknown' }, FAILED, SENT])
    Object.assign(mixed.data.affiliates[0]!, { statementNotificationRecorded: false })
    Object.assign(mixed.data.affiliates[1]!, { statementPreparing: true, statementNotificationRetryable: false })
    mocks.settlementCurrent.mockResolvedValue(mixed)
    render(<Shell />)
    expect(await screen.findByText('山田太郎：知らせたかは記録がありません（二重送信を防ぐため送り直しません）')).toBeTruthy()
    expect(screen.getByText('佐藤花子：明細か知らせを処理している途中です（少し待って読み直してください）')).toBeTruthy()
    expect(document.body.textContent).not.toContain('通信が切れた')
    expect(screen.queryByRole('button', RESEND)).toBeNull()
    /* 読み直すと、済んだ人の案内は消える。 */
    mocks.settlementCurrent.mockResolvedValue(ledger([SENT, SENT, SENT]))
    fireEvent.click(screen.getByRole('button', RELOAD))
    await waitFor(() => expect(screen.queryByText(/佐藤花子：/)).toBeNull())
    expect(mocks.resendStatementNotice).not.toHaveBeenCalled()
  })

  it('明細のIDが分からない人には、送り直しを出さない', async () => {
    const lacking = ledger([FAILED, SENT, SENT])
    Object.assign(lacking.data.affiliates[0]!, { statementId: undefined })
    mocks.settlementCurrent.mockResolvedValue(lacking)
    render(<Shell />)
    expect(await screen.findByText(/山田太郎：/)).toBeTruthy()
    expect(screen.queryByRole('button', RESEND)).toBeNull()
  })

  it.each([['owner', false], ['staff', true], [null, true]] as const)('支払いの行の「確定した支払いを見る」は、役割が %s の時に灰色か（%s）', async (role, locked) => {
    verifiedStaffRole(role)
    render(<Shell />)
    fireEvent.click(await screen.findByRole('button', { name: '山田太郎の支払いの操作' }))
    const item = await screen.findByRole('menuitem', { name: /確定した支払いを見る/ })
    expect(item.getAttribute('aria-disabled') === 'true').toBe(locked)
    fireEvent.click(item)
    expect(screen.queryByRole('dialog', { name: '山田太郎' }) === null).toBe(locked)
  })

  it('閲覧だけの人にも「確定した支払いを見る」を隠さず、灰色にしてオーナーと管理者だけが使えると伝える', async () => {
    verifiedStaffRole('staff')
    render(<Shell readonly />)
    fireEvent.click(await screen.findByRole('button', { name: '山田太郎の支払いの操作' }))
    const item = await screen.findByRole('menuitem', { name: /確定した支払いを見る/ })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(item.getAttribute('aria-describedby') ?? '')?.textContent).toContain('オーナーと管理者だけが使えます')
    fireEvent.click(item)
    expect(screen.queryByRole('dialog', { name: '山田太郎' })).toBeNull()
  })

  it('確定した支払いの引き出しは、別の店へ替えて元の店へ戻っても出さない', async () => {
    verifiedStaffRole('owner')
    const view = render(<Shell />)
    fireEvent.click(await screen.findByRole('button', { name: '山田太郎の支払いの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /確定した支払いを見る/ }))
    expect(await screen.findByRole('dialog', { name: '山田太郎' })).toBeTruthy()
    view.rerender(<Shell accountId="acc-2" accountName="二号店LINE" />)
    expect(screen.queryByRole('dialog')).toBeNull()
    view.rerender(<Shell />)
    await screen.findByRole('button', { name: '山田太郎の支払いの操作' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('別の未達者だけを再送して失敗しても、台帳を読み直さずに前の未確認者を戻さない', async () => {
    mocks.settlementCurrent.mockResolvedValue(ledger([FAILED,FAILED,SENT]))
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    const rejected = () => Promise.reject(new ApiError(409, '締め内容が更新されています','VERSION_CONFLICT'))
    replies({'aff-1':async()=>{throw new TypeError('Failed to fetch')}, 'aff-2':rejected})
    mocks.settlementCurrent.mockRejectedValue(new TypeError('Failed to fetch'))
    await resend()
    await screen.findByText(/山田太郎：返事が無く、送り直せたか確認できませんでした/)
    await waitFor(()=>expect(screen.getByRole('button',RESEND)).toHaveProperty('disabled',false))
    mocks.settlementCurrent.mockClear()
    mocks.resendStatementNotice.mockClear()
    mocks.notifyToast.mockClear()
    replies({'aff-1':async()=>sentReply, 'aff-2':rejected})
    await resend()
    await waitFor(()=>expect(mocks.notifyToast).toHaveBeenCalled())
    expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(1)
    expect(mocks.resendStatementNotice.mock.calls[0]![1]).toMatchObject({affiliateId:'aff-2'})
    expect(mocks.settlementCurrent).not.toHaveBeenCalled()
    expect(screen.getByRole('button', RELOAD)).toBeTruthy()
    expect(screen.getByText(/山田太郎：返事が無く、送り直せたか確認できませんでした/)).toBeTruthy()
    mocks.resendStatementNotice.mockClear()
    await resend()
    await waitFor(()=>expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(1))
    expect(mocks.resendStatementNotice.mock.calls[0]![1]).toMatchObject({affiliateId:'aff-2'})
  })

  it('再送より前に開始した裏の読み取りの遅い返事で新しい未確認の印を消さない', async () => {
    mocks.settlementCurrent.mockResolvedValue(ledger([FAILED, FAILED, SENT]))
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    let release!: (value: ReturnType<typeof ledger>) => void
    const delayed = new Promise<ReturnType<typeof ledger>>(resolve => { release = resolve })
    mocks.settlementCurrent.mockClear()
    mocks.settlementCurrent.mockImplementationOnce(() => delayed)
    replies({'aff-1':async()=>{throw new ApiError(409,'締め内容が更新されています','VERSION_CONFLICT')},'aff-2':async()=>sentReply})
    await resend()
    await waitFor(()=>expect(mocks.settlementCurrent).toHaveBeenCalledTimes(1))
    await waitFor(()=>expect(screen.getByRole('button',RESEND)).toHaveProperty('disabled',false))
    mocks.settlementCurrent.mockRejectedValue(new TypeError('Failed to fetch'))
    mocks.resendStatementNotice.mockClear()
    replies({'aff-1':async()=>{throw new TypeError('Failed to fetch')}})
    await resend()
    await screen.findByRole('button',RELOAD)
    expect(mocks.resendStatementNotice).toHaveBeenCalledTimes(1)
    expect(mocks.resendStatementNotice.mock.calls[0]![1]).toMatchObject({affiliateId:'aff-1'})
    await act(async()=>{release(ledger([FAILED,SENT,SENT]));await Promise.resolve()})
    expect(screen.getByRole('button',RELOAD)).toBeTruthy()
    expect(screen.queryByRole('button',RESEND)).toBeNull()
  })

  it('送り直しより前に始めた読み取りの遅い返事で、送れた人を未達へ戻さない', async () => {
    mocks.settlementCurrent.mockResolvedValue(ledger([FAILED, FAILED, SENT]))
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    let release!: (value: ReturnType<typeof ledger>) => void
    mocks.settlementCurrent.mockClear()
    mocks.settlementCurrent.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    mocks.settlementCurrent.mockImplementation(() => new Promise(() => {}))
    replies({ 'aff-1': async () => { throw new ApiError(409, '締め内容が更新されています', 'VERSION_CONFLICT') }, 'aff-2': async () => sentReply })
    await resend()
    await waitFor(() => expect(mocks.settlementCurrent).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', RESEND)).toHaveProperty('disabled', false))
    /* 2回目は送れるが、届いたか分からない。裏の読み直しはまだ返らない。 */
    mocks.settlementPreview.mockImplementation(() => new Promise(() => {}))
    replies({ 'aff-1': async () => ({ ...sentReply, notificationStatus: 'failed', notificationRetryable: false }) })
    await resend()
    await waitFor(() => expect(screen.queryByRole('button', RESEND)).toBeNull())
    await act(async () => { release(ledger([FAILED, SENT, SENT])); await Promise.resolve() })
    expect(screen.queryByRole('button', RESEND)).toBeNull()
  })

  /** 山田さんは確認できない・佐藤さんは再送できて、裏の読み直しの返事だけがまだ来ない所まで進める。 */
  const waitingBackgroundRead = async () => {
    mocks.settlementCurrent.mockResolvedValue(ledger([FAILED, FAILED, SENT]))
    render(<Shell />)
    await screen.findByRole('button', RESEND)
    mocks.settlementCurrent.mockRejectedValue(new TypeError('Failed to fetch'))
    replies({ 'aff-1': async () => { throw new TypeError('Failed to fetch') }, 'aff-2': async () => { throw new ApiError(409, '締め内容が更新されています', 'VERSION_CONFLICT') } })
    await resend()
    await screen.findByRole('button', RELOAD)
    await waitFor(() => expect(screen.getByRole('button', RESEND)).toHaveProperty('disabled', false))
    let release!: (value: ReturnType<typeof ledger>) => void
    mocks.settlementCurrent.mockClear()
    mocks.settlementCurrent.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    replies({ 'aff-2': async () => sentReply })
    await resend()
    await waitFor(() => expect(mocks.settlementCurrent).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', RELOAD)).toHaveProperty('disabled', false))
    return async () => { await act(async () => { release(ledger([FAILED, SENT, SENT])); await Promise.resolve() }) }
  }

  it('明示の読み直しで分かった状態を、先に始めた裏の読み直しの遅い返事で戻さない', async () => {
    const releaseOld = await waitingBackgroundRead()
    mocks.settlementCurrent.mockResolvedValueOnce(ledger([{ status: 'unknown' }, SENT, SENT]))
    fireEvent.click(screen.getByRole('button', RELOAD))
    await waitFor(() => expect(screen.queryByRole('button', RELOAD)).toBeNull())
    await releaseOld()
    expect(screen.queryByRole('button', RESEND)).toBeNull()
    expect(screen.getByText(/LINEの知らせの送達を確認できていません/)).toBeTruthy()
  })

  it('明示の読み直しが失敗した後に古い返事が届いても、印を消さず再送も戻さない', async () => {
    const releaseOld = await waitingBackgroundRead()
    mocks.settlementCurrent.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(screen.getByRole('button', RELOAD))
    await screen.findByText(/明細の状態を読み直せませんでした/)
    await releaseOld()
    expect(screen.queryByRole('button', RESEND)).toBeNull()
    expect(screen.getByRole('button', RELOAD)).toBeTruthy()
    mocks.settlementCurrent.mockResolvedValueOnce(ledger([FAILED, SENT, SENT]))
    fireEvent.click(screen.getByRole('button', RELOAD))
    expect(await screen.findByRole('button', RESEND)).toBeTruthy()
  })
})

describe('台帳を控えへ写す時の順番', () => {
  it('送った後に始めた読み取りだけが、発行済み・知らせの状態・確認できない印を変える', () => {
    const memory = newStatementMemory()
    const clock = createStatementClock()
    const before = clock.beginRead()
    memory.issuedIds.add('aff-1')
    memory.noticeStates = { 'aff-1': { status: 'sent', retryable: false } }
    memory.uncertainNoticeIds.add('aff-1')
    clock.stamp(memory, ['aff-1'])
    const old = ledger([FAILED, FAILED, SENT]).data as unknown as AffiliateSettlementResume
    old.affiliates[0]!.statementIssued = false

    const kept = acceptLedger(memory, old, before)
    expect(kept.affiliates[0]).toMatchObject({ statementIssued: true, statementNotificationStatus: 'sent' })
    expect(kept.affiliates[1]).toMatchObject({ statementIssued: true, statementNotificationStatus: 'failed' })
    expect([...memory.issuedIds].sort()).toEqual(['aff-1', 'aff-2', 'aff-3'])
    expect([...memory.uncertainNoticeIds]).toEqual(['aff-1'])

    const fresh = acceptLedger(memory, ledger([FAILED, SENT, SENT]).data as unknown as AffiliateSettlementResume, clock.beginRead())
    expect(fresh.affiliates[0]).toMatchObject({ statementNotificationStatus: 'failed', statementNotificationRetryable: true })
    expect(memory.uncertainNoticeIds.size).toBe(0)
  })

  it('読み直し同士が追い越した時は、後に始めた方の台帳を残す', () => {
    const memory = newStatementMemory()
    const clock = createStatementClock()
    const data = (notices: Notice[]) => ledger(notices).data as unknown as AffiliateSettlementResume
    const first = clock.beginRead()
    const second = clock.beginRead()
    acceptLedger(memory, data([{ status: 'unknown' }, SENT, SENT]), second)
    const late = acceptLedger(memory, { ...data([FAILED, FAILED, FAILED]), version: 99 }, first)
    expect(late.version).toBe(1)
    expect(late.affiliates.map((item) => item.statementNotificationStatus)).toEqual(['unknown', 'sent', 'sent'])
  })
})
