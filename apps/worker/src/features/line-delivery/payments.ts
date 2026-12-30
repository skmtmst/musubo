/**
 * お支払いの準備。お店の決済・特定商取引法の表示・musubo の利用料の率は、予約のカード決済と同じ土台を使う。
 * その土台が入るまでは、どのお店も「まだ」になり、受け付けを始められない。
 */
export interface PaymentReadiness { payments: boolean; legalNotice: boolean; ratePercent: number | null }
export const paymentReadiness = (): PaymentReadiness => ({ payments: false, legalNotice: false, ratePercent: null });
