/** 予約のConnect試験API。記載漏れと経路の消失を両方検査する。 */
export const STRIPE_TEST_BASELINE=[
 'GET /api/booking/admin/stripe-review',
 'POST /api/booking/stripe-test/webhook',
 'GET /api/booking/admin/stripe-test/operations/{id}',
 'POST /api/booking/admin/stripe-test/bookings/{id}/setup',
 'POST /api/booking/admin/stripe-test/charges/{id}/charge',
 'POST /api/booking/admin/stripe-test/charges/{id}/refund',
 'POST /api/booking/admin/stripe-test/operations/{id}/reconcile',
 'POST /api/booking/admin/stripe-test/payments/{id}/checkout',
 'POST /api/booking/admin/stripe-test/payments/{id}/refund',
 'PUT /api/booking/admin/stripe-test/auto-charge',
] as const;
