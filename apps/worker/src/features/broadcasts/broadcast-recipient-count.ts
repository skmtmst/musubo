import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import { type Broadcast } from '@line-crm/db';
import { broadcastTargetConditions } from './broadcast-condition-guard.js';
import { DELIVERY_CONSENT_ALLOWED_SQL } from '@line-crm/db/src/friend-delivery-consents.js';
import { broadcastAudienceCounts } from '../../services/gap-send-preview.js';
import { parseStoredConditions } from './broadcast-queue-planning.js';
import { buildBroadcastAudienceQuery as buildSegmentQuery } from './broadcast-audience-query.js';
import { scopeStoredBroadcastSegmentQuery,restrictSegmentInput } from '../../services/segment-query-scope.js';

export async function countScheduledRecipients(
  db: D1Database,
  broadcast: Broadcast,
  accountId: string,
): Promise<number | null> {
  try {
    if(broadcast.correction_of_broadcast_id)return (await broadcastAudienceCounts(db,broadcast)).recipients;
    const stored = broadcastTargetConditions(broadcast);
    if (stored) {
      const conditions = parseStoredConditions(stored);
      if (!conditions) return null;
      const query = buildSegmentQuery(conditions);
      const scoped = await scopeStoredBroadcastSegmentQuery(db, query, accountId);
      const consented = restrictSegmentInput(scoped, DELIVERY_CONSENT_ALLOWED_SQL);
      const row = await db.prepare(`SELECT COUNT(*) AS total FROM (${consented.sql})`)
        .bind(...consented.bindings).first<{ total: number }>();
      const total = Number(row?.total ?? 0);
      return Number.isFinite(total) ? total : null;
    }
    const where: string[] = ['f.is_following = 1', 'f.line_account_id = ?', 'COALESCE(f.is_hidden,0)=0', DELIVERY_CONSENT_ALLOWED_SQL, liveCustomerCondition('f')];
    const binds: unknown[] = [accountId];
    if (broadcast.target_type === 'tag' && broadcast.target_tag_id) {
      where.push('EXISTS (SELECT 1 FROM friend_tags ft WHERE ft.friend_id = f.id AND ft.tag_id = ?)');
      binds.push(broadcast.target_tag_id);
    }
    const row = await db
      .prepare(`SELECT COUNT(*) AS total FROM friends f WHERE ${where.join(' AND ')}`)
      .bind(...binds)
      .first<{ total: number }>();
    const total = Number(row?.total ?? 0);
    return Number.isFinite(total) ? total : null;
  } catch {
    // 数えられないことを 0 と読まない。**分からないものは止める理由にしない。**
    return null;
  }
}
