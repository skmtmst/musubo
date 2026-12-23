export const COUPON_DELIVERY_MESSAGE = '送信できるメッセージがありません。クーポンの公開状態を確認してください';

export class CouponDeliveryBlockedError extends Error {
  readonly status = 422;
  constructor() {
    super(COUPON_DELIVERY_MESSAGE);
    this.name = 'CouponDeliveryBlockedError';
  }
}
