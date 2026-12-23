import { jstNow } from '@line-crm/db';
import { SCENARIO_COUPON_UNSENT_CODE } from './coupon-delivery-error.js';

/** 公開前の拒否で止める。過去の送信を否定できない回復は送達不明として残す。 */
export async function pauseScenarioForCoupon(db: D1Database, enrollmentId: string, send?: { key: string; leaseToken: string; neverSent: boolean }) {
  if (!send) {
    await db.prepare(`UPDATE friend_scenarios SET confirmation_revision=confirmation_revision+1,
      status='paused',pause_reason='coupon_not_deliverable',updated_at=? WHERE id=? AND status='delivering'`).bind(jstNow(), enrollmentId).run();
    return;
  }
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`UPDATE outbound_send_requests SET status=?,failure_code=?,retryable=0,
      next_retry_at=NULL,last_failed_at=?,updated_at=?,lease_token=NULL,lease_expires_at=NULL
      WHERE idempotency_key=? AND status='in_progress' AND lease_token=?`)
      .bind(send.neverSent ? 'failed' : 'unknown',send.neverSent ? SCENARIO_COUPON_UNSENT_CODE : 'LINE_DELIVERY_UNKNOWN',now,now,send.key,send.leaseToken),
    db.prepare(`UPDATE friend_scenarios SET confirmation_revision=confirmation_revision+1,
      status='paused',pause_reason=?,updated_at=? WHERE id=? AND status='delivering' AND changes()=1`)
      .bind(send.neverSent ? 'coupon_not_deliverable' : 'delivery_unconfirmed',jstNow(),enrollmentId),
  ]);
}
