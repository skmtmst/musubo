// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const net = vi.hoisted(() => ({ refundReviews: vi.fn(), refund: vi.fn() }))
vi.mock('@/lib/api/helpers/booking-payment-admin', () => ({ bookingPaymentAdminApi: net }))
import RefundReviewList from './refund-review-list'
import { ApiError } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
const item = { paymentId: 'payment-a', amount: 1200, refundedAmount: 200, currency: 'JPY', status: 'requires_review', code: 'customer_redacted_refund_review_required', friendName: '秘密の名前', receiptUrl: 'https://private.test/' }
beforeEach(() => { verifiedStaffRole('viewer'); net.refundReviews.mockResolvedValue({ success: true, data: { items: [item] } }); })
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.resetAllMocks() })
it('匿名化後の金額・理由・手順だけを表示し、返金を再実行しない', async () => {
 render(<RefundReviewList accountId="a" canEdit />)
 await screen.findByText('payment-a')
 expect(screen.getByText('¥1,200')).toBeTruthy()
 expect(screen.getByText('¥200')).toBeTruthy()
 expect(screen.getAllByText(/自動で返金できなかった/).length).toBeGreaterThan(0)
 expect(screen.queryByText(item.friendName)).toBeNull()
 expect(screen.queryByRole('link')).toBeNull()
 fireEvent.click(screen.getByRole('button', { name: '返金についてのご案内' }))
 expect(screen.getByRole('dialog', { name: '返金についてのご案内' }).textContent).toContain('Stripeの画面で直接返金せず')
 expect(net.refund).not.toHaveBeenCalled()
})
it('閲覧のみの手順ボタンは灰色と理由。読み直しはできる', async () => {
 render(<RefundReviewList accountId="a" canEdit={false} />)
 await screen.findByText('payment-a')
 const button = screen.getByRole('button', { name: '返金についてのご案内' })
 expect(button.getAttribute('aria-disabled')).toBe('true')
 fireEvent.click(button)
 expect(screen.queryByRole('dialog')).toBeNull()
 expect(button.getAttribute('aria-describedby')).toBeTruthy()
 fireEvent.click(screen.getByRole('button', { name: '要対応を読み直す' }))
 await screen.findByText('payment-a')
 expect(net.refundReviews).toHaveBeenCalledTimes(2)
})
it('読込中と取得失敗を0件にせず、読み直しで回復する', async () => {
 net.refundReviews.mockRejectedValueOnce(new Error('秘密のエラー'))
 render(<RefundReviewList accountId="a" canEdit />)
 expect(screen.queryByText('返金の要対応はありません')).toBeNull()
 await screen.findAllByRole('alert')
 expect(screen.queryByText('秘密のエラー')).toBeNull()
 fireEvent.click(screen.getByRole('button', { name: '要対応を読み直す' }))
 await screen.findByText('payment-a')
})
it('成功した空配列だけ0件にする。不正応答はエラー', async () => {
 net.refundReviews.mockResolvedValueOnce({ success: true, data: { items: [] } })
 const view = render(<RefundReviewList accountId="a" canEdit />)
 await screen.findByText('返金の要対応はありません')
 net.refundReviews.mockResolvedValueOnce({ success: false, data: { items: [] } })
 view.rerender(<RefundReviewList accountId="b" canEdit />)
 await screen.findAllByRole('alert')
 expect(screen.queryByText('返金の要対応はありません')).toBeNull()
})
it('店舗切替前の遅い応答を捨てる', async () => {
 let done!: (value: unknown) => void
 net.refundReviews.mockReturnValueOnce(new Promise(resolve => { done = resolve }))
 const view = render(<RefundReviewList accountId="a" canEdit />)
 net.refundReviews.mockResolvedValueOnce({ success: true, data: { items: [{ ...item, paymentId: 'payment-b' }] } })
 view.rerender(<RefundReviewList accountId="b" canEdit />)
 await screen.findByText('payment-b')
 await act(async () => done({ success: true, data: { items: [item] } }))
 expect(screen.queryByText('payment-a')).toBeNull()
 expect(screen.getByText('payment-b')).toBeTruthy()
 expect(net.refundReviews).toHaveBeenLastCalledWith('b')
})

it.each([403,500])('権限なし403と一般の取得失敗500を分ける（%s）', async status => {
 net.refundReviews.mockRejectedValueOnce(new ApiError(status,'private-error'))
 const {container}=render(<RefundReviewList accountId="a" canEdit />)
 await screen.findAllByRole('alert')
 expect(container.querySelector(`[data-list-state="${status===403?'forbidden':'error'}"]`)).toBeTruthy()
 expect(container.querySelector(`[data-list-state="${status===403?'error':'forbidden'}"]`)).toBeNull()
 expect(screen.queryByText('private-error')).toBeNull()
 if(status===403) expect(screen.getByText('表示する権限がありません')).toBeTruthy()
})
it.each(['viewer','staff'] as const)('ロック理由は共通の権限理由を使う（%s）',async role=>{
 verifiedStaffRole(role)
 render(<RefundReviewList accountId="a" canEdit={false} />)
 await screen.findByText('payment-a')
 expect(screen.getByText(PERMISSION_LOCK_REASON[role==='viewer'?'viewer':'feature'])).toBeTruthy()
})
it('読み直しの連打と読込中の再押下でも追加取得は1回だけ',async()=>{
 render(<RefundReviewList accountId="a" canEdit />)
 await screen.findByText('payment-a')
 let done!: (value: unknown)=>void
 net.refundReviews.mockReturnValueOnce(new Promise(resolve=>{done=resolve}))
 const button=screen.getByRole('button',{name:'要対応を読み直す'})
 act(()=>{ for(let i=0;i<5;i++)fireEvent.click(button) })
 expect(button.hasAttribute('disabled')).toBe(true)
 expect(screen.queryByText('payment-a')).toBeNull()
 for(let i=0;i<5;i++)fireEvent.click(button)
 expect(net.refundReviews).toHaveBeenCalledTimes(2)
 await act(async()=>done({success:true,data:{items:[item]}}))
 expect(button.hasAttribute('disabled')).toBe(false)
 fireEvent.click(button)
 await screen.findByText('payment-a')
 expect(net.refundReviews).toHaveBeenCalledTimes(3)
})

it('100件を超える場合は全体の件数と表示の順序・上限を伝える', async () => {
 net.refundReviews.mockResolvedValueOnce({success:true,data:{items:[item],total:123}})
 render(<RefundReviewList accountId="a" canEdit />)
 expect(await screen.findByText('全体 123件（古い順に100件を表示）')).toBeTruthy()
})
