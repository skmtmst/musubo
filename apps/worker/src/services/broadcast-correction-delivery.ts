import type { Broadcast } from '@line-crm/db';
import { DELIVERY_CONSENT_ALLOWED_SQL } from '@line-crm/db/src/friend-delivery-consents.js';
import { listInterpolations } from '@line-crm/shared';
import { GapError } from './gap-common.js';
import { RELEASE_RESERVATION_PIN_SQL } from './common-var-snapshot.js';
import { combinedMessageContent,parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set/index.js';
import { BROADCAST_DEFINITION_GUARD_SQL,broadcastDefinitionGuardArgs } from '../features/broadcasts/broadcast-definition-guard/index.js';

/** The count, name guard and claims all use the saved set, in one write transaction. */
export async function prepareCorrectionRecipients(db:D1Database,b:Broadcast,expectedRecipients?:number):Promise<number>{
 if(!b.line_account_id)throw new GapError('correction_account_required',409);
 const from=`FROM broadcast_correction_recipients cr JOIN friends f ON f.id=cr.friend_id
 WHERE cr.broadcast_id=? AND f.line_account_id=? AND f.is_following=1 AND COALESCE(f.is_hidden,0)=0
 AND trim(COALESCE(f.line_platform_user_id,''))!='' AND (${DELIVERY_CONSENT_ALLOWED_SQL})`;
 const binds=[b.id,b.line_account_id];
 const parts=parseBroadcastMessageParts({messageType:b.message_type,messageContent:b.message_content,messageBubblesJson:b.message_bubbles_json,messageOptionsJson:b.message_options_json,altText:b.alt_text});
 const usesName=listInterpolations(combinedMessageContent(parts)).includes('name');
 const totals=await db.prepare(`SELECT COUNT(*) n,COALESCE(SUM(f.display_name IS NULL OR trim(f.display_name)=''),0) missing ${from}`).bind(...binds).first<{n:number;missing:number}>();
 if(!totals?.n)throw new GapError('correction_recipients_missing',409);
 if(usesName&&totals.missing)throw new GapError('correction_missing_name',400);
 const expected=expectedRecipients??totals.n;
 const [started]=await db.batch([
  db.prepare(`UPDATE broadcasts SET status='sending',batch_offset=0,total_count=(SELECT COUNT(*) ${from}),${RELEASE_RESERVATION_PIN_SQL}
   WHERE id=? AND status=? AND stopped_at IS NULL ${BROADCAST_DEFINITION_GUARD_SQL}
   AND NOT EXISTS(SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=?)
   AND (SELECT COUNT(*) ${from})=?
   AND (?=0 OR NOT EXISTS(SELECT 1 ${from} AND (f.display_name IS NULL OR trim(f.display_name)='')))`)
   .bind(...binds,b.id,b.status,...broadcastDefinitionGuardArgs(b),b.id,...binds,expected,usesName?1:0,...binds),
  db.prepare(`INSERT INTO broadcast_send_claims(broadcast_id,friend_id,line_account_id,attempt_no,state)
   SELECT ?,f.id,?,?,'claimed' ${from} AND changes()=1`)
   .bind(b.id,b.line_account_id,b.send_attempt_no??1,...binds),
 ]);
 if(!started.meta.changes)throw new GapError('correction_send_changed',409);
 return expected;
}
