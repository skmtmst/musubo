import { deletedCustomerId } from '@line-crm/db';

/** 友だちを消しても、金融上の関係をたどるために残す表。 */
export const CUSTOMER_REWARD_TABLES = new Set([
 'conversion_events', 'affiliate_attribution_decisions', 'conversion_event_reversals',
 'affiliate_reward_calculations', 'affiliate_reward_entries', 'affiliate_adjustments',
 'affiliate_links', 'affiliate_offer_versions',
]);

/** 削除グラフから切り離しても、並行追加と書き換えの照合は続ける。 */
export function customerRewardConditions(friendIdSlot = '?1'): Record<string, string> {
 const events=`SELECT id FROM conversion_events WHERE friend_id=${friendIdSlot}`;
 return {
  conversion_events:`friend_id=${friendIdSlot}`,
  affiliate_attribution_decisions:`(conversion_event_id IN (${events}) OR friend_id=${friendIdSlot})`,
  conversion_event_reversals:`conversion_event_id IN (${events})`,
  affiliate_reward_calculations:`conversion_event_id IN (${events})`,
  affiliate_reward_entries:`conversion_event_id IN (${events})`,
  affiliate_adjustments:`source_entry_id IN (SELECT id FROM affiliate_reward_entries WHERE conversion_event_id IN (${events}))`,
 };
}

type Fence = (condition: string, values: unknown[]) => D1PreparedStatement;
/** 付替え・匿名化・本人削除と同じD1 batch内でのみ使う。 */
export function preserveCustomerRewards(
 db: D1Database, accountId: string | null, friendId: string,
 events: Array<Record<string, unknown>>, guard: Fence,
): D1PreparedStatement[] {
 if (!events.length) return [guard('NOT EXISTS(SELECT 1 FROM affiliate_attribution_decisions WHERE friend_id=?)',[friendId])];
 const holder=deletedCustomerId(accountId ?? '');
 const ids=JSON.stringify(events.map(row=>row.id));
 const owned=`SELECT id FROM conversion_events WHERE friend_id=?1`;
 const statements=[
  // 成果・帰属・計算の会社と店が一致しない記録を、別店舗へ移さない。
  guard(`?2 IS NOT NULL AND EXISTS(SELECT 1 FROM line_accounts WHERE id=?2 AND tenant_id IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM conversion_events ce JOIN conversion_points cp ON cp.id=ce.conversion_point_id
    JOIN line_accounts la ON la.id=?2 WHERE ce.friend_id=?1
    AND (cp.line_account_id IS NOT ?2 OR (ce.tenant_id IS NOT NULL AND ce.tenant_id IS NOT la.tenant_id) OR (cp.tenant_id IS NOT NULL AND cp.tenant_id IS NOT la.tenant_id)))`,[friendId,accountId]),
  ...['affiliate_reward_calculations','affiliate_reward_entries'].map(table=>guard(`NOT EXISTS(SELECT 1 FROM ${table} r JOIN line_accounts la ON la.id=?2
    WHERE r.conversion_event_id IN (${owned}) AND (r.line_account_id IS NOT ?2 OR r.organization_id IS NOT la.tenant_id))`,[friendId,accountId])),
  guard(`NOT EXISTS(SELECT 1 FROM affiliate_attribution_decisions d WHERE d.friend_id=?1 AND d.conversion_event_id NOT IN (${owned}))`,[friendId]),
  // 会員番号は既存のINSERTトリガーが共用行へ新しく発行する。本人の番号はコピーしない。
  db.prepare(`INSERT OR IGNORE INTO friends(id,line_user_id,line_account_id,display_name,is_following,is_hidden)
   VALUES(?,?,?,'削除済みのお客さま',0,1)`).bind(holder,holder,accountId),
  guard(`EXISTS(SELECT 1 FROM friends WHERE id=?1 AND line_user_id=?1 AND line_account_id=?2 AND is_following=0 AND is_hidden=1
    AND display_name='削除済みのお客さま' AND picture_url IS NULL AND status_message IS NULL
    AND user_id IS NULL AND ig_igsid IS NULL AND real_name IS NULL AND system_display_name IS NULL AND private_memo IS NULL
    AND last_ref_code IS NULL AND ref_code IS NULL AND score=0 AND metadata='{}')`,[holder,accountId]),
  db.prepare(`UPDATE affiliate_attribution_decisions SET friend_id=?,candidates_json='[]'
   WHERE conversion_event_id IN (SELECT value FROM json_each(?))`).bind(holder,ids),
  db.prepare(`UPDATE conversion_event_reversals SET reason='削除済みのお客さま',actor_id=NULL,actor_name=NULL
   WHERE conversion_event_id IN (SELECT value FROM json_each(?))`).bind(ids),
  db.prepare(`UPDATE affiliate_reward_calculations SET offer_name_snapshot='' WHERE conversion_event_id IN (SELECT value FROM json_each(?))`).bind(ids),
  db.prepare(`UPDATE affiliate_adjustments SET reason='削除済みのお客さま'
   WHERE source_entry_id IN (SELECT id FROM affiliate_reward_entries WHERE conversion_event_id IN (SELECT value FROM json_each(?)))`).bind(ids),
 ];
 for(const event of events) statements.push(db.prepare(`UPDATE conversion_events SET friend_id=?,user_id=NULL,metadata=NULL,point_name_snapshot=NULL,event_type_snapshot=NULL,
  idempotency_key=CASE WHEN idempotency_key IS NULL THEN NULL ELSE ? END WHERE id=? AND friend_id=?`)
  .bind(holder,`deleted:${crypto.randomUUID()}`,event.id,friendId));
 return statements;
}
