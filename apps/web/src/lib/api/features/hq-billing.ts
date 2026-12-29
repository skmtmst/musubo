import type { PlanKey, BillingInterval, BillingSummary, BillingInvoice, BillingPaymentFailureView, BillingPayNowResult } from '../../hq-billing'
import { fetchApi } from '../transport/request'
import type { ApiResponse } from '@line-crm/shared'
import type { FetchApiOptions } from '../types/transport'

export const hqBillingMethods = {
  hqBilling: {
    preview: (planKey: PlanKey, interval: BillingInterval = 'month') =>
      fetchApi<ApiResponse<{ planKey: PlanKey; interval: BillingInterval; afterAmountYen: number;
        amountDueYen: number; prorationDifferenceYen: number; nextBillingAt: string | null;
        estimatedAt: string; isEstimate: true; notice: string }>>(
        `/api/hq/billing/preview?${new URLSearchParams({ planKey, interval })}`),
    /** view='billing'＝「請求」の画面。登録中のカードの種類・下4けた・期限も一緒に返る。 */
    summary: (options?: FetchApiOptions, view?: 'billing') => fetchApi<ApiResponse<BillingSummary>>(
      `/api/hq/billing/summary${view ? `?view=${view}` : ''}`, options),
    paymentFailure: (options?: FetchApiOptions) => fetchApi<ApiResponse<BillingPaymentFailureView | null>>('/api/hq/billing/payment-failure', options),
    /** Stripe の申込画面の URL。オーナーだけ。 */
    checkout: (planKey: PlanKey, interval: BillingInterval = 'month') =>
      fetchApi<ApiResponse<{ url: string }>>('/api/hq/billing/checkout', { method: 'POST', body: JSON.stringify({ planKey, interval }) }),
    /** 請求・契約を作らず、Stripe 上でカードだけ登録する。 */
    cardSetup: (quoteId?: string, resumption = false) => fetchApi<ApiResponse<{ url: string }>>('/api/hq/billing/card-setup', {
      method: 'POST', body: JSON.stringify(resumption ? { resumption: true } : quoteId ? { quoteId } : {}),
    }),
    /** カード番号を返さず、Stripe の既定支払い方法があるかだけ確認する。 */
    cardStatus: (options?: FetchApiOptions) => fetchApi<ApiResponse<{ registered: boolean }>>('/api/hq/billing/card-status', options),
    cardConfirm: (sessionId: string) => fetchApi<ApiResponse<{ registered: boolean }>>('/api/hq/billing/card-confirm', {
      method: 'POST', body: JSON.stringify({ sessionId }),
    }),
    /** 支払い方法・解約（Stripe のカスタマーポータル）の URL。 */
    portal: (place: 'hq' | 'store' = 'hq') => fetchApi<ApiResponse<{ url: string }>>('/api/hq/billing/portal', { method: 'POST', body: JSON.stringify({ place }) }),
    /** 未払いを、登録中のカードで今すぐ支払う。画面に出した合計と違えば、支払わずに changed が返る。 */
    payNow: (totalYen: number) => fetchApi<ApiResponse<BillingPayNowResult>>('/api/hq/billing/pay-now', { method: 'POST', body: JSON.stringify({ totalYen }) }),
    invoices: (after?: string) => fetchApi<ApiResponse<BillingInvoice[]> & { nextAfter?: string | null }>(
      `/api/hq/billing/invoices${after ? `?${new URLSearchParams({ after })}` : ''}`),
  },
}
