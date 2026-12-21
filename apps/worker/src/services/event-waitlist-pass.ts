import type { WaitlistOfferAcceptanceRow } from './event-waitlist-types.js';

/** 券を使えない案内の保留を解除し、理由を残して次の候補へ進む。 */
export async function expireWaitlistWithoutPass(db:D1Database,offer:WaitlistOfferAcceptanceRow,nowIso:string,tokenHash:string,bookingId:string) {
  await db.batch([
      db.prepare(`UPDATE event_waitlist SET status='expired',version=version+1,updated_at=?
        WHERE id=? AND status IN ('offered','accepted') AND offer_token_hash=?
          AND NOT EXISTS(SELECT 1 FROM event_bookings WHERE id=?)`)
        .bind(nowIso,offer.id,tokenHash,bookingId),
      db.prepare(`INSERT OR IGNORE INTO event_waitlist_promotion_jobs
        (id,line_account_id,event_id,slot_id,source_key,status,attempts,available_at,created_at,updated_at)
        SELECT ?,line_account_id,event_id,slot_id,?,'pending',0,?,?,? FROM event_waitlist
        WHERE id=? AND status='expired' AND offer_token_hash=?`)
        .bind(crypto.randomUUID(),`waitlist:${offer.id}:pass-unavailable`,nowIso,nowIso,nowIso,offer.id,tokenHash),
    ]);
}

/** 券を用意して再承諾できるよう、期限を変えず承諾前へ戻す。 */
export async function holdWaitlistWithoutPass(db:D1Database,offer:WaitlistOfferAcceptanceRow,nowIso:string,tokenHash:string,bookingId:string) {
 await db.prepare(`UPDATE event_waitlist SET status='offered',version=version+1,updated_at=?
   WHERE id=? AND status='accepted' AND offer_token_hash=?
     AND NOT EXISTS(SELECT 1 FROM event_bookings WHERE id=?)`)
   .bind(nowIso,offer.id,tokenHash,bookingId).run();
}
