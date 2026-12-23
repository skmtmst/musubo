export const COUPON_DELIVERY_CODE = 'COUPON_NOT_DELIVERABLE';
export const COUPON_DELIVERY_MESSAGE = '送信できるメッセージがありません。クーポンの公開状態を確認してください';

export class CouponDeliveryBlockedError extends Error {
  readonly status = 422;
  readonly code = COUPON_DELIVERY_CODE;
  constructor() {
    super(COUPON_DELIVERY_MESSAGE);
    this.name = 'CouponDeliveryBlockedError';
  }
}
