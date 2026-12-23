export const COUPON_DELIVERY_CODE = 'COUPON_NOT_DELIVERABLE';
// シナリオの台帳専用。過去の送信が無いと確認できた拒否だけに記録する。
export const SCENARIO_COUPON_UNSENT_CODE = 'COUPON_NOT_DELIVERABLE_UNSENT';
export const COUPON_DELIVERY_MESSAGE = '送信できるメッセージがありません。クーポンの公開状態を確認してください';

export class CouponDeliveryBlockedError extends Error {
  readonly status = 422;
  readonly code = COUPON_DELIVERY_CODE;
  constructor() {
    super(COUPON_DELIVERY_MESSAGE);
    this.name = 'CouponDeliveryBlockedError';
  }
}
