// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ records: vi.fn(), refundReviews: vi.fn(), refund: vi.fn(), saved: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api/helpers/booking-payment-admin', async (load) => {
  const actual = await load<typeof import('@/lib/api/helpers/booking-payment-admin')>()
  return { ...actual, bookingPaymentAdminApi: { ...actual.bookingPaymentAdminApi, ...net,
    connection: async () => ({ data: { connected: true, testMode: true } }),
  } }
})
vi.mock('@/components/shared/toast', () => ({ notifySaved: net.saved, notifyToast: net.toast }))

import PaymentRecords from './records'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'

function page(refundedAmount = 0) {
  return { success: true, data: {
    summary: { paidAmount: 1000, paidCount: 1, refundedAmount, refundedCount: refundedAmount ? 1 : 0,
      expiredCount: 0, pendingCount: 0, holdMinutes: 10 },
    total: 1, items: [{ id: 'payment-1', bookingId: 'booking-1', friendId: 'friend-1', friendName: '山田',
      bookingLabel: '相談', bookingNote: null, bookingStartsAt: null, amount: 1000,
      status: refundedAmount ? 'partially_refunded' : 'paid', method: 'online', createdAt: '2026-10-17T03:00:00Z',
      receiptUrl: null, refundedAmount, confirmationRevision: 4, actorLabel: null, reason: null }],
  } }
}

beforeEach(() => {
  verifiedStaffRole('owner')
  net.refundReviews.mockResolvedValue({ success: true, data: { items: [] } })
  net.records.mockResolvedValue(page())
  net.refund.mockResolvedValue({ success: true, data: { simulation: true, sent: false } })
})
afterEach(() => { cleanup(); verifiedStaffRole(null); vi.resetAllMocks() })

async function openRefund() {
  fireEvent.click(await screen.findByRole('button', { name: '山田の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '返金する' }))
  return screen.findByRole('dialog', { name: '返金する' })
}

async function confirm(amount?: number, notify = true) {
  const dialog = await openRefund()
  if (amount !== undefined) {
    fireEvent.click(within(dialog).getByRole('radio', { name: '一部を返金する' }))
    fireEvent.change(within(dialog).getByRole('textbox', { name: '返金する金額' }), { target: { value: String(amount) } })
  }
  fireEvent.change(within(dialog).getByRole('textbox', { name: /返金の理由/ }), { target: { value: '人数の変更' } })
  if (!notify) fireEvent.click(within(dialog).getByRole('checkbox', { name: 'LINE でお客さまに返金を知らせる' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '次へ' }))
  await new Promise(resolve => setTimeout(resolve, 610))
  const confirmation = await screen.findByRole('alertdialog')
  fireEvent.click(within(confirmation).getByRole('button', { name: /を返金する$/ }))
}

it.each([undefined, 300])('全額/一部の金額・理由・通知の選択を新APIへ渡す (%s)', async (amount) => {
  render(<PaymentRecords accountId="account-1" canEdit />)
  await confirm(amount, false)
  await waitFor(() => expect(net.refund).toHaveBeenCalledTimes(1))
  expect(net.refund).toHaveBeenCalledWith('payment-1', {
    amount: amount ?? 1000, reason: '人数の変更', notifyLine: false, idempotencyKey: expect.any(String), expectedRevision: 4,
  })
  expect(net.refund.mock.calls[0][1].idempotencyKey.length).toBeGreaterThan(0)
  await waitFor(() => expect(net.saved).toHaveBeenCalledWith(expect.stringContaining('模擬')))
  expect(net.saved).toHaveBeenCalledWith(expect.stringContaining('実際の返金・LINE送信はしていません'))
  expect(net.records).toHaveBeenCalledTimes(2)
})

it('返事が失われた同じ操作の再試行では同じキーを使い、入力を残す', async () => {
  net.refund.mockRejectedValueOnce(new Error('network'))
  render(<PaymentRecords accountId="account-1" canEdit />)
  await confirm(300)
  await screen.findByText('返金できませんでした。Stripe の管理画面で状態を確かめてください。')
  expect(net.saved).not.toHaveBeenCalled()
  const first = net.refund.mock.calls[0][1]
  expect(first).toMatchObject({ amount: 300, reason: '人数の変更', notifyLine: true })
  const dialog = screen.getByRole('alertdialog')
  fireEvent.click(within(dialog).getByRole('button', { name: /を返金する$/ }))
  await waitFor(() => expect(net.refund).toHaveBeenCalledTimes(2))
  expect(net.refund.mock.calls[1]).toEqual(net.refund.mock.calls[0])
})

it('既に一部返金した支払いは残額だけを全額として扱う', async () => {
  net.records.mockResolvedValue(page(300))
  render(<PaymentRecords accountId="account-1" canEdit />)
  await confirm()
  await waitFor(() => expect(net.refund).toHaveBeenCalledTimes(1))
  expect(net.refund.mock.calls[0][1]).toMatchObject({ amount: 700 })
})

it.each(['viewer', 'staff'] as const)('%s は返金を理由付きの押せない形で表示し、クリック・Enter・Spaceで窓を開かない', async (role) => {
  verifiedStaffRole(role)
  render(<PaymentRecords accountId="account-1" canEdit={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '山田の操作' }))
  const item = screen.getByRole('menuitem', { name: '返金する' }) as HTMLButtonElement
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.disabled).toBe(false)
  expect(item.tabIndex).toBe(0)
  const reason = PERMISSION_LOCK_REASON[role === 'viewer' ? 'viewer' : 'manager']
  expect(document.getElementById(item.getAttribute('aria-describedby')!)?.textContent).toBe(reason)
  fireEvent.pointerEnter(item, { pointerType: 'mouse' })
  expect(screen.getByRole('tooltip').textContent).toBe(reason)
  act(() => item.focus())
  expect(document.activeElement).toBe(item)
  fireEvent.click(item)
  fireEvent.keyDown(item, { key: 'Enter' })
  fireEvent.keyDown(item, { key: ' ' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(net.refund).not.toHaveBeenCalled()
})

it('同じ描画中の連打でも返金APIは1回だけ送り、完了まで閉じない', async () => {
  let complete!: (value: unknown) => void
  net.refund.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  render(<PaymentRecords accountId="account-1" canEdit />)
  const dialog = await openRefund()
  fireEvent.change(within(dialog).getByRole('textbox', { name: /返金の理由/ }), { target: { value: '人数の変更' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '次へ' }))
  await new Promise(resolve => setTimeout(resolve, 610))
  const confirmation = await screen.findByRole('alertdialog')
  const button = within(confirmation).getByRole('button', { name: /を返金する$/ })
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(net.refund).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('alertdialog')).toBeTruthy()
  await act(async () => { complete({ success: true, data: { simulation: true, sent: false } }) })
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(net.records).toHaveBeenCalledTimes(2)
})

it('確認する窓にも対象を表示し、版がない支払いは返金しない', async () => {
  const result = page()
  result.data.items[0].confirmationRevision = undefined as unknown as number
  net.records.mockResolvedValue(result)
  render(<PaymentRecords accountId="account-1" canEdit />)
  const dialog = await openRefund()
  expect(within(dialog).getByText('返金する支払い')).toBeTruthy()
  fireEvent.change(within(dialog).getByRole('textbox', { name: /返金の理由/ }), { target: { value: '人数の変更' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '次へ' }))
  await new Promise(resolve => setTimeout(resolve, 610))
  const confirmation = await screen.findByRole('alertdialog')
  expect(within(confirmation).getByText('返金する支払い')).toBeTruthy()
  fireEvent.click(within(confirmation).getByRole('button', { name: /を返金する$/ }))
  expect(await screen.findByText(/支払いの情報を読み直して/)).toBeTruthy()
  expect(net.refund).not.toHaveBeenCalled()
})

it('アカウント切替後は古い返金の確認を閉じる', async () => {
  const view = render(<PaymentRecords accountId="account-1" canEdit />)
  await openRefund()
  view.rerender(<PaymentRecords accountId="account-2" canEdit />)
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '返金する' })).toBeNull())
  expect(net.refund).not.toHaveBeenCalled()
})

it('古い版で拒否されたら、画面を読み直すよう理由を出す', async () => {
  const { ApiError } = await import('@/lib/api')
  net.refund.mockRejectedValueOnce(new ApiError(409, 'conflict', 'stale_confirmation'))
  render(<PaymentRecords accountId="account-1" canEdit />)
  await confirm(300)
  await waitFor(() => expect(net.toast).toHaveBeenCalledWith(expect.stringContaining('支払いの内容が変わりました'), expect.anything()))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await waitFor(() => expect(net.records).toHaveBeenCalledTimes(2))
  expect(net.saved).not.toHaveBeenCalled()
})

it.each([
  ['simulation_only', 'この支払いは模擬返金できません'],
  ['refund_not_available', 'この支払いは返金できません'],
  ['refund_idempotency_conflict', '前の操作と返金内容が異なります'],
])('409 の %s は対応する理由を出す', async (code, message) => {
  const { ApiError } = await import('@/lib/api')
  net.refund.mockRejectedValueOnce(new ApiError(409, 'conflict', code))
  render(<PaymentRecords accountId="account-1" canEdit />)
  await confirm(300)
  expect(await screen.findByText(new RegExp(message))).toBeTruthy()
  expect(net.toast).not.toHaveBeenCalled()
})

/** お客さまの情報を削除した支払い（口は名前・予約へのつながりを返さず、印 customerRedacted を 1 にする）。 */
function deletedPage(overrides: Record<string, unknown> = {}) {
  const result = page()
  Object.assign(result.data.items[0], { friendId: null, friendName: null, bookingId: null, bookingLabel: null, customerRedacted: 1, ...overrides })
  return result
}

it('削除済みのお客さまの支払いは、理由を「削除済み」にして LINE では知らせずに返金する', async () => {
  net.records.mockResolvedValue(deletedPage())
  render(<PaymentRecords accountId="account-1" canEdit />)
  fireEvent.click(await screen.findByRole('button', { name: '削除済みのお客さまの操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '返金する' }))
  const dialog = await screen.findByRole('dialog', { name: '返金する' })
  expect(within(dialog).queryByRole('textbox', { name: /返金の理由/ })).toBeNull()
  expect(within(dialog).queryByRole('checkbox', { name: 'LINE でお客さまに返金を知らせる' })).toBeNull()
  expect(within(dialog).getByText('お客さまの情報を削除したため、理由は「削除済み」で記録します。LINE では知らせません。')).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('radio', { name: '一部を返金する' }))
  fireEvent.change(within(dialog).getByRole('textbox', { name: '返金する金額' }), { target: { value: '300' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '次へ' }))
  await new Promise(resolve => setTimeout(resolve, 610))
  const confirmation = await screen.findByRole('alertdialog')
  expect(within(confirmation).getByText('削除済み')).toBeTruthy()
  expect(within(confirmation).getByText('お客さまの情報を削除したため、LINE では知らせません。')).toBeTruthy()
  fireEvent.click(within(confirmation).getByRole('button', { name: /を返金する$/ }))
  await waitFor(() => expect(net.refund).toHaveBeenCalledTimes(1))
  expect(net.refund).toHaveBeenCalledWith('payment-1', {
    amount: 300, reason: '削除済み', notifyLine: false, idempotencyKey: expect.any(String), expectedRevision: 4,
  })
  await waitFor(() => expect(net.saved).toHaveBeenCalledWith(expect.stringMatching(/^削除済みのお客さまの .+ の返金を模擬で記録しました/)))
  expect(net.records).toHaveBeenCalledTimes(2)
})

it('削除済みの印があれば、名前が届いても出さず、お客さまの詳細へもつながない', async () => {
  net.records.mockResolvedValue(deletedPage({ friendId: 'friend-1', friendName: '山田', bookingId: 'booking-1', bookingLabel: '相談' }))
  render(<PaymentRecords accountId="account-1" canEdit />)
  expect(await screen.findByText('削除済みのお客さま')).toBeTruthy()
  expect(screen.queryByText('山田')).toBeNull()
  expect(screen.queryByRole('link', { name: '削除済みのお客さま' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '削除済みのお客さまの操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '返金する' }))
  const dialog = await screen.findByRole('dialog', { name: '返金する' })
  expect(within(dialog).queryByText(/山田/)).toBeNull()
  expect(within(dialog).getAllByText(/削除済みのお客さま・相談/).length).toBeGreaterThan(0)
})

it('削除済みのお客さまには支払いのリンクを作らない', async () => {
  net.records.mockResolvedValue(deletedPage({ status: 'pending' }))
  render(<PaymentRecords accountId="account-1" canEdit />)
  expect(await screen.findByText('削除済みのお客さま')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '削除済みのお客さまの操作' })).toBeNull()
})

it('閲覧のみでは、削除済みのお客さまの返金も押せない形で表示する', async () => {
  verifiedStaffRole('viewer')
  net.records.mockResolvedValue(deletedPage())
  render(<PaymentRecords accountId="account-1" canEdit={false} />)
  expect(await screen.findByText('削除済みのお客さま')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '削除済みのお客さまの操作' }))
  const item = screen.getByRole('menuitem', { name: '返金する' })
  expect(item.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(item)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(net.refund).not.toHaveBeenCalled()
})

it('開いたあとにお客さまの情報が削除されたら、窓を閉じて読み直し、もう一度返金するよう知らせる', async () => {
  const { ApiError } = await import('@/lib/api')
  net.refund.mockRejectedValueOnce(new ApiError(409, 'conflict', 'deleted_customer_reason_required'))
  render(<PaymentRecords accountId="account-1" canEdit />)
  await confirm(300)
  await waitFor(() => expect(net.toast).toHaveBeenCalledWith(expect.stringContaining('このお客さまの情報は削除されました'), expect.anything()))
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await waitFor(() => expect(net.records).toHaveBeenCalledTimes(2))
  expect(net.saved).not.toHaveBeenCalled()
})

it('お支払いの記録から独立した要対応一覧を読み直せる', async () => {
  net.refundReviews.mockResolvedValue({success:true,data:{items:[{paymentId:'review-only',amount:2000,refundedAmount:0,currency:'JPY'}]}})
  render(<PaymentRecords accountId="account-1" canEdit />)
  await screen.findByText('review-only')
  fireEvent.click(screen.getByRole('button',{name:'要対応を読み直す'}))
  await waitFor(()=>expect(net.refundReviews).toHaveBeenCalledTimes(2))
  expect(net.records).toHaveBeenCalledTimes(1)
  expect(net.refund).not.toHaveBeenCalled()
})

it('通常の一部返金は戻っても入力と通知の選択を保ち、確かめる前には送らない', async () => {
  render(<PaymentRecords accountId="account-1" canEdit />)
  const dialog = await openRefund()
  fireEvent.click(within(dialog).getByRole('radio', { name: '一部を返金する' }))
  fireEvent.change(within(dialog).getByRole('textbox', { name: '返金する金額' }), { target: { value: '300' } })
  fireEvent.change(within(dialog).getByRole('textbox', { name: /返金の理由/ }), { target: { value: '人数の変更' } })
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'LINE でお客さまに返金を知らせる' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '次へ' }))
  await new Promise(resolve => setTimeout(resolve, 610))
  const confirmation = await screen.findByRole('alertdialog')
  expect(within(confirmation).getByText('¥300（一部）')).toBeTruthy()
  expect(within(confirmation).getByText('支払い済み ¥700 が残ります')).toBeTruthy()
  expect(within(confirmation).getByText('LINE では知らせません。')).toBeTruthy()
  expect(net.refund).not.toHaveBeenCalled()
  fireEvent.click(within(confirmation).getByRole('button', { name: '戻る' }))
  const edit = await screen.findByRole('dialog', { name: '返金する' })
  expect((within(edit).getByRole('textbox', { name: '返金する金額' }) as HTMLInputElement).value).toBe('300')
  expect((within(edit).getByRole('textbox', { name: /返金の理由/ }) as HTMLInputElement).value).toBe('人数の変更')
  expect((within(edit).getByRole('checkbox', { name: 'LINE でお客さまに返金を知らせる' }) as HTMLInputElement).checked).toBe(false)
})

it.each([
  { deleted: false, step: 1 },
  { deleted: false, step: 2 },
  { deleted: true, step: 1 },
  { deleted: true, step: 2 },
])('返金の窓は共通の窓の720px・2列で、左に読み合わせ、右に入力と確かめを置く (deleted=$deleted, step=$step)', async ({ deleted, step }) => {
  if (deleted) net.records.mockResolvedValue(deletedPage())
  render(<PaymentRecords accountId="account-1" canEdit />)
  let dialog: HTMLElement
  if (deleted) {
    fireEvent.click(await screen.findByRole('button', { name: '削除済みのお客さまの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '返金する' }))
    dialog = await screen.findByRole('dialog', { name: '返金する' })
  } else {
    dialog = await openRefund()
    fireEvent.change(within(dialog).getByRole('textbox', { name: /返金の理由/ }), { target: { value: '人数の変更' } })
  }
  if (step === 2) {
    fireEvent.click(within(dialog).getByRole('button', { name: '次へ' }))
    await new Promise(resolve => setTimeout(resolve, 610))
    dialog = await screen.findByRole('alertdialog')
  }
  // happy-dom では画素の配置を測れないので、共通の窓に渡した設定と、中身がどちらの列にあるかを守る。画素は撮影で確かめる。
  expect.soft(dialog.style.getPropertyValue('--dialog-design-width')).toBe('720px')
  expect.soft(dialog.hasAttribute('data-fit-inline-shadow')).toBe(true)
  expect.soft(dialog.querySelectorAll('[data-dialog-column]').length).toBe(2)
  const summaryLabel = within(dialog).getByText(step === 1 ? '支払った額' : '返金する額')
  expect.soft(summaryLabel.closest('[data-dialog-column="summary"]')).not.toBeNull()
  const inputOrReason = step === 1
    ? deleted
      ? within(dialog).getByText('お客さまの情報を削除したため、理由は「削除済み」で記録します。LINE では知らせません。')
      : within(dialog).getByRole('textbox', { name: /返金の理由/ })
    : within(dialog).getByText('理由')
  expect.soft(inputOrReason.closest('[data-dialog-column="content"]')).not.toBeNull()
  // 手順2の確かめも手順1と同じ真ん中に置く（共通の窓の、手順つきの確認の印）。
  expect.soft(dialog.parentElement?.hasAttribute('data-stepped')).toBe(step === 2)
  expect.soft(dialog.parentElement?.hasAttribute('data-design-top')).toBe(false)
  // 左の読み合わせは箱を重ねず、対象と同じ左端に置く。
  expect.soft(summaryLabel.closest('[data-layout]')?.getAttribute('data-layout')).toBe('plain')
  if (step === 2) {
    // 右の理由・記録は項目名の下に中身を置き、長い理由も欄の幅で折り返す。
    expect.soft(inputOrReason.closest('[data-detail-fields]')).not.toBeNull()
    expect.soft(within(dialog).getByText(deleted ? '削除済み' : '人数の変更').closest('dd')?.previousElementSibling?.textContent).toBe('理由')
  }
  expect(net.refund).not.toHaveBeenCalled()
})

it('返金成功時に要対応も更新し、返金済みの支払いを表示しない', async () => {
  net.refundReviews.mockResolvedValueOnce({ success: true, data: { items: [
    { paymentId: 'review-payment', status: 'requires_review', code: 'customer_redacted_refund_review_required', amount: 1000, refundedAmount: 0, currency: 'JPY' },
  ] } })
  render(<PaymentRecords accountId="account-1" canEdit />)
  await screen.findByText('review-payment')
  await confirm(undefined, false)
  await waitFor(() => expect(net.saved).toHaveBeenCalled())
  await screen.findByText('返金の要対応はありません')
  expect(net.refundReviews).toHaveBeenCalledTimes(2)
  expect(screen.queryByText('review-payment')).toBeNull()
})

it('自動返金不能の応答後は要対応を読み直して追加分を表示し、成功とは知らせない', async () => {
  const { ApiError } = await import('@/lib/api')
  net.refundReviews.mockResolvedValueOnce({ success: true, data: { items: [] } })
    .mockResolvedValue({ success: true, data: { items: [
      { paymentId: 'review-payment', status: 'requires_review', code: 'customer_redacted_refund_review_required', amount: 1000, refundedAmount: 0, currency: 'JPY' },
    ] } })
  net.refund.mockRejectedValueOnce(new ApiError(409, 'conflict', 'customer_refund_review_required'))
  render(<PaymentRecords accountId="account-1" canEdit />)
  await screen.findByText('返金の要対応はありません')
  await confirm(undefined, false)
  await screen.findByText('review-payment')
  expect(net.refundReviews).toHaveBeenCalledTimes(2)
  expect(net.saved).not.toHaveBeenCalled()
  expect(screen.getByText('自動で返金できなかったため、返金の要対応に記録しました。Stripeの画面で直接返金せず、musuboの運営にお問い合わせください。')).toBeTruthy()
})

it('一部返金の支払いは一覧に「一部返金」と支払額・返金額を並べ、状態の絞り込みで一部返金だけを要求する', async () => {
  const partialRow = {
    id: 'payment-partial', bookingId: 'booking-1', friendId: 'friend-1', friendName: '見本 143',
    bookingLabel: 'カット＋カラー', bookingNote: null, bookingStartsAt: null, amount: 8800,
    status: 'partially_refunded' as const, method: 'online' as const, createdAt: '2026-10-17T03:00:00Z',
    receiptUrl: null, refundedAmount: 2200, confirmationRevision: 2, actorLabel: '担当 甲', reason: 'オプション変更',
  }
  const paidRow = {
    id: 'payment-paid', bookingId: 'booking-2', friendId: 'friend-2', friendName: '見本 118',
    bookingLabel: 'トリートメント', bookingNote: null, bookingStartsAt: null, amount: 5500,
    status: 'paid' as const, method: 'online' as const, createdAt: '2026-10-16T03:00:00Z',
    receiptUrl: null, refundedAmount: 0, confirmationRevision: 1, actorLabel: null, reason: null,
  }
  const refundedRow = {
    id: 'payment-refunded', bookingId: 'booking-3', friendId: 'friend-3', friendName: '見本 29',
    bookingLabel: '前髪カット', bookingNote: null, bookingStartsAt: null, amount: 4400,
    status: 'refunded' as const, method: 'online' as const, createdAt: '2026-10-15T03:00:00Z',
    receiptUrl: null, refundedAmount: 4400, confirmationRevision: 3, actorLabel: '担当 甲', reason: '日程変更',
  }
  net.records.mockImplementation(async (_accountId: string, params: { status?: string }) => {
    const items = [partialRow, paidRow, refundedRow].filter((item) => !params.status || item.status === params.status)
    return {
      success: true,
      data: {
        summary: { paidAmount: 14300, paidCount: 2, refundedAmount: 6600, refundedCount: 2, expiredCount: 0, pendingCount: 0, holdMinutes: 10 },
        total: items.length,
        items,
      },
    }
  })

  render(<PaymentRecords accountId="account-1" canEdit />)
  const table = await screen.findByRole('table', { name: 'お支払いの記録' })
  const rows = within(table).getAllByRole('row')
  const partialTr = rows.find((row) => row.textContent?.includes('見本 143'))!
  const paidTr = rows.find((row) => row.textContent?.includes('見本 118'))!
  const refundedTr = rows.find((row) => row.textContent?.includes('見本 29'))!

  const partialCells = within(partialTr).getAllByRole('cell')
  expect(partialCells[3].textContent).toContain('¥8,800')
  expect(partialCells[3].textContent).toContain('返金 ¥2,200')
  expect(within(partialCells[4]).getByText('一部返金')).toBeTruthy()

  expect(within(paidTr).getAllByRole('cell')[3].textContent).toBe('¥5,500')
  expect(within(paidTr).getByText('支払い済み')).toBeTruthy()
  expect(within(refundedTr).getAllByRole('cell')[3].textContent).toBe('¥4,400')
  expect(within(refundedTr).getByText('返金済み')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'よく使う絞り込み' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '一部返金' }))
  await waitFor(() => expect(net.records).toHaveBeenLastCalledWith('account-1', expect.objectContaining({ status: 'partially_refunded' })))
  await waitFor(() => expect(screen.queryByText('見本 118')).toBeNull())
  expect(screen.getByText('見本 143')).toBeTruthy()
  expect(screen.queryByText('見本 29')).toBeNull()
})

it('窓を開いた後の権限喪失を灰色と理由で伝える',async()=>{
 const view=render(<PaymentRecords accountId="account-1" canEdit />)
 await openRefund()
 view.rerender(<PaymentRecords accountId="account-1" canEdit={false}/>)
 const button=screen.getByRole('button',{name:'次へ'})
 expect(button.getAttribute('aria-disabled')).toBe('true')
 expect(button.getAttribute('aria-describedby')).toBeTruthy()
 fireEvent.click(button)
 expect(net.refund).not.toHaveBeenCalled()
})
