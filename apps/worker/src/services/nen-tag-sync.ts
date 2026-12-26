import { sqlIdSet } from '@line-crm/db/id-queries';
import * as dbPackage from '@line-crm/db';
import { attachTagAndFireSideEffects, detachTagAndFireSideEffects } from '../features/friends/friend-tag-attach/index.js';
import {
  deriveEcTagIds, deriveHealthTagIds, derivePetTagIds, derivePhotoTagIds, EC_STATE_TAGS, HEALTH_STATE_TAGS, NEN_TAG, PET_STATE_TAGS, PHOTO_STATE_TAGS,
  RankTagResolver, type HealthLog, type Pet, type Snapshot,
} from './nen-tag-rules.js';

export { deriveEcTagIds, deriveHealthTagIds, derivePetTagIds, NEN_TAG, RankTagResolver } from './nen-tag-rules.js';
export { refreshAllNenTags, type NenTagScope } from './nen-tag-refresh.js';

/** 注文・ペット・健康日記・写真の出来事で、その友だちのタグを合わせる。変わった分のきっかけは動く。 */
async function syncManagedTags(
  db: D1Database,
  friendId: string,
  managed: readonly string[],
  desired: Set<string>,
  historySourceId?: string,
): Promise<{ added: number; removed: number }> {
  const uniqueManaged = [...new Set(managed)];
  const placeholders = sqlIdSet(uniqueManaged).sql;
  const current = await db.prepare(
    `SELECT tag_id FROM friend_tags WHERE friend_id = ? AND tag_id IN (${placeholders})`,
  ).bind(friendId, ...(uniqueManaged.length ? sqlIdSet(uniqueManaged).binds : [])).all<{ tag_id: string }>();
  const currentIds = new Set(current.results.map((row) => row.tag_id));
  let added = 0;
  let removed = 0;
  for (const tagId of uniqueManaged) {
    if (desired.has(tagId) && !currentIds.has(tagId)) {
      if (historySourceId) {
        if(await dbPackage.addTagToFriend(db,friendId,tagId,{sourceEventId:`${historySourceId}:${tagId}`,strictSideEffects:true})) added++;
      } else if ((await attachTagAndFireSideEffects(db, friendId, tagId)).added) added += 1;
    } else if (!desired.has(tagId) && currentIds.has(tagId)) {
      if(historySourceId) {await dbPackage.removeTagFromFriend(db,friendId,tagId);removed++;}
      else if ((await detachTagAndFireSideEffects(db, friendId, tagId)).removed) removed += 1;
    }
  }
  return { added, removed };
}

export async function syncNenEcTags(db: D1Database, friendId: string, now = new Date(), historySourceId?: string): Promise<{ added: number; removed: number }> {
  const [snapshot, friend] = await Promise.all([
    db.prepare(
      `SELECT customer_id, orders_json, subscription_json, purchase_count, purchase_amount, member_rank,
              annual_miles_yen, member_rank_key
         FROM nen_ec_member_snapshots WHERE friend_id = ?`,
    ).bind(friendId).first<Snapshot>(),
    db.prepare(`SELECT user_id, line_account_id FROM friends WHERE id = ?`).bind(friendId).first<{ user_id: string | null; line_account_id: string | null }>(),
  ]);
  const desired = deriveEcTagIds(snapshot, now);
  if (friend?.user_id) desired.add(NEN_TAG.ecLinked);
  const resolver = new RankTagResolver(db);
  const rankTag = await resolver.desiredTagId(friend?.line_account_id ?? null, snapshot);
  if (rankTag) desired.add(rankTag);
  const managed = [...EC_STATE_TAGS, ...(snapshot?.member_rank_key?.trim() && (await resolver.ranksFor(friend?.line_account_id ?? null)).length ? await resolver.managedTagIds(friend?.line_account_id ?? null) : [])];
  return syncManagedTags(db, friendId, managed, desired, historySourceId);
}

export async function syncNenPetTags(db: D1Database, friendId: string, now = new Date()): Promise<{ added: number; removed: number }> {
  const rows = await db.prepare(
    `SELECT animal_type, birthday, weight_kg, concerns, image_url FROM nen_pet_profiles WHERE archived_at IS NULL AND friend_id = ?`,
  ).bind(friendId).all<Pet>();
  return syncManagedTags(db, friendId, PET_STATE_TAGS, derivePetTagIds(rows.results, now));
}

export async function syncNenHealthTags(db: D1Database, friendId: string, now = new Date()): Promise<{ added: number; removed: number }> {
  const [logs, flags] = await Promise.all([
    db.prepare(
      `SELECT pet_id, logged_on, weight_kg, heart_rate_bpm, respiratory_rate_bpm
         FROM nen_health_logs WHERE friend_id = ? ORDER BY logged_on DESC LIMIT 200`,
    ).bind(friendId).all<{ pet_id: string; logged_on: string; weight_kg: number | null; heart_rate_bpm: number | null; respiratory_rate_bpm: number | null }>(),
    db.prepare(`SELECT flag_type FROM nen_care_flags WHERE friend_id = ? AND status = 'active'`)
      .bind(friendId).all<{ flag_type: string }>(),
  ]);
  const desired = deriveHealthTagIds(logs.results, flags.results, now);
  return syncManagedTags(db, friendId, HEALTH_STATE_TAGS, desired);
}

export async function syncNenPhotoTags(db: D1Database, friendId: string): Promise<{ added: number; removed: number }> {
  const counts = await db.prepare(
    `SELECT COUNT(*) total,
            SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) pending,
            SUM(CASE WHEN status='adopted' THEN 1 ELSE 0 END) adopted
       FROM nen_photo_submissions WHERE friend_id = ?`,
  ).bind(friendId).first<{ total: number; pending: number; adopted: number }>();
  return syncManagedTags(db, friendId, PHOTO_STATE_TAGS, derivePhotoTagIds(counts));
}
