/** Scheduling uses instants (UTC ISO); +24h/+23h are identical in JST, including year boundaries.
 * Notices remain dryRun/sent:false. No proof of delivery means NO automatic external charge. */
export async function scheduleStripeTestCharges(db:D1Database,now=new Date()):Promise<number>{
 const result=await db.batch([
 db.prepare(`UPDATE booking_charges SET scheduled_at=strftime('%Y-%m-%dT%H:%M:%fZ',COALESCE(confirmed_at,created_at),'+24 hours'),
  notice_due_at=strftime('%Y-%m-%dT%H:%M:%fZ',COALESCE(confirmed_at,created_at),'+23 hours'),notice_status='held',updated_at=?
  WHERE status='pending' AND scheduled_at IS NULL AND test_mode=1
   AND EXISTS(SELECT 1 FROM booking_stripe_test_settings s WHERE s.line_account_id=booking_charges.line_account_id AND s.auto_charge=1)
   AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=booking_charges.booking_id AND b.line_account_id=booking_charges.line_account_id AND b.status IN('cancelled','no_show'))`).bind(now.toISOString()),
 db.prepare(`INSERT INTO booking_stripe_test_notices(charge_id,kind,policy_version,due_at)
 SELECT id,'charge_notice',COALESCE(CAST(json_extract(CASE WHEN json_valid(policy_snapshot_json) THEN policy_snapshot_json ELSE '{}' END,'$.version') AS TEXT),'legacy'),notice_due_at FROM booking_charges
 WHERE status='pending' AND notice_status='held' AND notice_due_at IS NOT NULL
 ON CONFLICT(charge_id,kind,policy_version) DO NOTHING`)]);
 return result[0].meta.changes;
}
