/** クーポンの数・履歴・停止と、お客さまのクーポンの記載済み operation。openapi-coverage.test.ts の基準へ足す。 */
export const COUPONS_BASELINE = [
  'GET /api/coupons/stats',
  'GET /api/coupons/{id}/redemptions',
  'GET /api/liff/coupons',
  'GET /api/liff/coupons/count',
  'GET /api/liff/coupons/{id}',
  'POST /api/coupons/{id}/redemptions/{redemptionId}/revoke',
  'POST /api/coupons/{id}/resume',
  'POST /api/coupons/{id}/stop',
  'POST /api/liff/coupons/{id}/use',
] as const;
