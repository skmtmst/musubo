// @vitest-environment happy-dom
/*
 * 運用状態 › 健全性チェックの「決済通知の要確認」カード。
 *
 * - オーナー・管理者（閲覧のみを含む）は、選んだアカウントの試験モードの要確認を一覧で見る。
 * - 再処理の口はまだ無いので、押せる再処理のボタンを置かない。行には再処理しない・できない理由を出す。
 * - 0件は「要確認はありません」。読めないときは0件に見せず、失敗ともう一度読み込むを出す。
 * - スタッフ・閲覧専用の役割は口が403なので取りに行かず、見られる人を説明する。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:9'
})

const f = vi.hoisted(() => ({ reviews: vi.fn() }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, operations: { ...actual.api.operations, stripeReviews: f.reviews } } }
})

import { ApiError, type StripeReviewItem } from '@/lib/api'
import { PaymentNoticeReviewCard, paymentReviewAccess } from './payment-notice-review'

/** 発生日時の見本。日本時間の 12/11 19:48。 */
const DEC_11 = 1796986080
const item = (extra: Partial<StripeReviewItem> = {}): StripeReviewItem => ({
  eventType: 'payment_intent.succeeded', objectKind: 'payment_intent', paymentId: 'pi_test_1',
  amount: 1200, currency: 'jpy', occurredAt: DEC_11, reason: 'stripe_binding_mismatch', ...extra,
})
/** 削除済み以外の行の最後に出す、運用者の次の行動。 */
const NEXT_ACTION = 'Stripe の管理画面で支払いを確かめ、必要なら支払いを手で記録してください。'
const page = (items: StripeReviewItem[], extra: { hasMore?: boolean; nextCursor?: string | null } = {}) =>
  ({ success: true, data: { items, hasMore: false, nextCursor: null, ...extra } })
const card = () => screen.findByRole('region', { name: '決済通知の要確認' })
const bodyRows = (region: HTMLElement) => within(region).getAllByRole('row').slice(1)

beforeEach(() => { f.reviews.mockReset() })
afterEach(cleanup)

describe('決済通知の要確認', () => {
  it('選んだアカウントの要確認を1回だけ読み、削除済みと照合できない物の理由を行に出す', async () => {
    f.reviews.mockResolvedValue(page([
      item({ paymentId: 'in_deleted', eventType: 'invoice.paid', objectKind: 'invoice', amount: 3300, reason: 'customer_deleted' }),
      item(),
    ]))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    await within(region).findByText(/pi_test_1/)
    expect(f.reviews).toHaveBeenCalledExactlyOnceWith('account-1')
    const rows = bodyRows(region)
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('削除済みのお客さまのため自動では処理しません')
    expect(rows[0].textContent).toContain('¥3,300')
    expect(rows[0].textContent).toContain('in_deleted')
    expect(rows[0].textContent).toContain('削除済み')
    expect(rows[1].textContent).toContain(NEXT_ACTION)
    expect(rows[1].textContent).toContain('¥1,200')
    expect(rows[1].textContent).toContain('12/11 19:48')
    expect(rows[1].textContent).toContain('要確認')
    expect(within(region).getByText(/2 件/)).toBeTruthy()
  })

  it('再処理の口が無いので、押せる再処理のボタンを置かない', async () => {
    f.reviews.mockResolvedValue(page([item(), item({ paymentId: 'pi_deleted', reason: 'customer_deleted' })]))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    await within(region).findByText(/pi_test_1/)
    expect(within(region).queryAllByRole('button').filter((button) => /再処理|処理し直す|やり直す/.test(button.textContent ?? ''))).toEqual([])
  })

  it('理由・種類のコードと分からない値は、そのまま出さずに言葉にする', async () => {
    f.reviews.mockResolvedValue(page([
      item({ eventType: null, objectKind: null, paymentId: null, amount: null, currency: null, occurredAt: null, reason: 'review_required' }),
      item({ reason: 'something_new' }),
    ]))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    await waitFor(() => expect(bodyRows(region)).toHaveLength(2))
    const [unknown, newReason] = bodyRows(region)
    expect(unknown.textContent).toContain('決済IDなし')
    expect(unknown.textContent).toContain('種類が分からない通知')
    expect(unknown.textContent).toContain('—')
    expect(unknown.textContent).toContain('自動の処理を最後まで進められませんでした')
    expect(unknown.textContent).toContain(NEXT_ACTION)
    expect(newReason.textContent).toContain('自動の処理を最後まで進められませんでした')
    expect(newReason.textContent).toContain(NEXT_ACTION)
    expect(region.textContent).not.toMatch(/review_required|something_new|stripe_binding|payment_intent/)
  })

  it('削除済み以外の行は止まった原因の後に次の行動を出し、削除済みの行には出さない', async () => {
    f.reviews.mockResolvedValue(page([
      item({ paymentId: 'pi_deleted', reason: 'customer_deleted' }),
      item({ paymentId: 'pi_deleted_unknown', reason: 'customer_deleted_unknown' }),
      item({ paymentId: 'pi_overdue', reason: 'stripe_binding_overdue' }),
    ]))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    await waitFor(() => expect(bodyRows(region)).toHaveLength(3))
    const [deleted, deletedUnknown, overdue] = bodyRows(region)
    expect(deleted.textContent).toContain('削除済みのお客さまのため自動では処理しません。')
    expect(deleted.textContent).not.toContain(NEXT_ACTION)
    expect(deletedUnknown.textContent).toContain('削除済みのお客さまのため自動では処理しません。削除の時点で処理が終わっていたかは分かりません。')
    expect(deletedUnknown.textContent).not.toContain(NEXT_ACTION)
    expect(overdue.textContent).toContain(`30日たっても、この決済に対応する記録が見つかりません。${NEXT_ACTION}`)
    expect(region.textContent).not.toMatch(/再処理できません/)
  })

  it('0件は「要確認はありません」と出す', async () => {
    f.reviews.mockResolvedValue(page([]))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    expect(await within(region).findByText(/要確認はありません/)).toBeTruthy()
    expect(within(region).queryByRole('table')).toBeNull()
  })

  it('読めないときは0件に見せず、もう一度読み込むで読み直す', async () => {
    f.reviews.mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce(page([item()]))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    expect(await within(region).findByText('決済通知の要確認を読み込めませんでした')).toBeTruthy()
    expect(within(region).queryByText(/要確認はありません/)).toBeNull()
    expect(within(region).queryByText(/\d+ 件/)).toBeNull()
    fireEvent.click(within(region).getByRole('button', { name: 'もう一度読み込む' }))
    expect(await within(region).findByText(/pi_test_1/)).toBeTruthy()
    expect(f.reviews).toHaveBeenCalledTimes(2)
  })

  it('success:false の応答も失敗として扱う', async () => {
    f.reviews.mockResolvedValue({ success: false, error: 'payment_admin_unavailable' })
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    expect(await within(region).findByText('決済通知の要確認を読み込めませんでした')).toBeTruthy()
    expect(within(region).queryByText(/要確認はありません/)).toBeNull()
  })

  it('403 は失敗の読み直しではなく、見られる人を説明する', async () => {
    f.reviews.mockRejectedValue(new ApiError(403, 'forbidden', 'forbidden'))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    expect(await within(region).findByText(/オーナーと管理者だけが確認できます/)).toBeTruthy()
    expect(within(region).queryByRole('button', { name: 'もう一度読み込む' })).toBeNull()
  })

  it('スタッフ・閲覧専用の役割は取りに行かず、見られる人を説明する', async () => {
    render(<PaymentNoticeReviewCard accountId="account-1" access="denied" />)
    const region = await card()
    expect(within(region).getByText(/オーナーと管理者だけが確認できます/)).toBeTruthy()
    expect(within(region).getByText(/オーナーか管理者に頼んでください/)).toBeTruthy()
    expect(f.reviews).not.toHaveBeenCalled()
  })

  it('役割が分かるまでは取りに行かず、読み込み中にする', async () => {
    render(<PaymentNoticeReviewCard accountId="account-1" access="unknown" />)
    const region = await card()
    expect(region.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(f.reviews).not.toHaveBeenCalled()
  })

  it('アカウントを選んでいないときは出さない', () => {
    const view = render(<PaymentNoticeReviewCard accountId={null} access="read" />)
    expect(view.container.textContent).toBe('')
    expect(f.reviews).not.toHaveBeenCalled()
  })

  it('閲覧のみのオーナー・管理者は読め、スタッフ・閲覧専用は読めない', () => {
    expect(paymentReviewAccess(null)).toBe('unknown')
    expect(paymentReviewAccess({ role: 'owner', readOnly: true })).toBe('read')
    expect(paymentReviewAccess({ role: 'admin', readOnly: true })).toBe('read')
    expect(paymentReviewAccess({ role: 'owner', readOnly: false })).toBe('read')
    expect(paymentReviewAccess({ role: 'staff', readOnly: false })).toBe('denied')
    expect(paymentReviewAccess({ role: 'viewer', readOnly: true })).toBe('denied')
  })

  it('続きがあるときは「以上」と出し、続きを1回だけ読んで後ろへ足す', async () => {
    let finish!: (value: unknown) => void
    f.reviews
      .mockResolvedValueOnce(page([item({ paymentId: 'pi_first' })], { hasMore: true, nextCursor: '1796986080:5' }))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    const more = await within(region).findByRole('button', { name: '続きを読み込む' })
    expect(within(region).getByText(/1 件以上/)).toBeTruthy()
    fireEvent.click(more)
    fireEvent.click(more)
    expect(f.reviews).toHaveBeenCalledTimes(2)
    expect(f.reviews).toHaveBeenLastCalledWith('account-1', '1796986080:5')
    await act(async () => { finish(page([item({ paymentId: 'pi_second' })])) })
    expect(await within(region).findByText(/pi_second/)).toBeTruthy()
    expect(bodyRows(region).map((row) => row.textContent)).toEqual([expect.stringContaining('pi_first'), expect.stringContaining('pi_second')])
    expect(within(region).queryByRole('button', { name: '続きを読み込む' })).toBeNull()
    expect(within(region).getByText(/2 件/)).toBeTruthy()
  })

  it('続きが読めないときは今の行を残し、続きの失敗を出す', async () => {
    f.reviews
      .mockResolvedValueOnce(page([item({ paymentId: 'pi_first' })], { hasMore: true, nextCursor: '1796986080:5' }))
      .mockRejectedValueOnce(new Error('network down'))
    render(<PaymentNoticeReviewCard accountId="account-1" access="read" />)
    const region = await card()
    fireEvent.click(await within(region).findByRole('button', { name: '続きを読み込む' }))
    expect(await within(region).findByText(/続きを読み込めませんでした/)).toBeTruthy()
    expect(within(region).getByText(/pi_first/)).toBeTruthy()
    expect(within(region).getByRole('button', { name: '続きを読み込む' })).toBeTruthy()
  })

  it('アカウントを切り替えたら、前のアカウントの遅い応答を捨てる', async () => {
    let finishOld!: (value: unknown) => void
    f.reviews
      .mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve }))
      .mockResolvedValueOnce(page([]))
    const view = render(<PaymentNoticeReviewCard accountId="account-a" access="read" />)
    view.rerender(<PaymentNoticeReviewCard accountId="account-b" access="read" />)
    const region = await card()
    expect(await within(region).findByText(/要確認はありません/)).toBeTruthy()
    await act(async () => { finishOld(page([item({ paymentId: 'pi_old_account' })])) })
    expect(within(region).queryByText(/pi_old_account/)).toBeNull()
    expect(f.reviews.mock.calls).toEqual([['account-a'], ['account-b']])
  })

  it('「いますぐ確かめる」で読み直す', async () => {
    f.reviews.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([item()]))
    const view = render(<PaymentNoticeReviewCard accountId="account-1" access="read" refreshRequest={0} />)
    const region = await card()
    await within(region).findByText(/要確認はありません/)
    view.rerender(<PaymentNoticeReviewCard accountId="account-1" access="read" refreshRequest={1} />)
    expect(await within(region).findByText(/pi_test_1/)).toBeTruthy()
    expect(f.reviews).toHaveBeenCalledTimes(2)
  })
})
