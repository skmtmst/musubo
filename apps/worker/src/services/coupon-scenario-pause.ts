import { jstNow } from '@line-crm/db';
import { COUPON_DELIVERY_CODE } from './coupon-delivery-error.js';

/** 公開前の拒否で止める。送達不明や成功済みの予約を上書きしない。 */
export async function pauseScenarioForCoupon(db: D1Database, enrollmentId: string, send?: { key: string; leaseToken: string }) {
  const now = new Date().toISOString();
  const updates = [db.prepare(`UPDATE friend_scenarios SET confirmation_revision=confirmation_revision+1,
    status='paused',pause_reason='coupon_not_deliverable',updated_at=? WHERE id=? AND status='delivering'`).bind(jstNow(), enrollmentId)];
  if (send) updates.push(db.prepare(`UPDATE outbound_send_requests SET status='failed',failure_code=?,retryable=0,
    next_retry_at=NULL,last_failed_at=?,updated_at=?,lease_token=NULL,lease_expires_at=NULL
    WHERE idempotency_key=? AND status='in_progress' AND lease_token=?`).bind(COUPON_DELIVERY_CODE, now, now, send.key, send.leaseToken));
  await db.batch(updates);
}
