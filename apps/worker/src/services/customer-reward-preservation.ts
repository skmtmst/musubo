import { customerDeletionDigest, deletedCustomerId } from '@line-crm/db';

/** 友だちを消しても、金融上の関係をたどるために残す表。 */
export const CUSTOMER_REWARD_TABLES = new Set([
 'conversion_events', 'affiliate_attribution_decisions', 'conversion_event_reversals',
 'affiliate_reward_calculations', 'affiliate_reward_entries', 'affiliate_adjustments',
 'affiliate_links', 'affiliate_offer_versions',
 'affiliate_payout_batch_lines','affiliate_payout_batches','affiliate_payout_results','affiliate_statements',
]);

/** 削除グラフから切り離しても、並行追加と書き換えの照合は続ける。 */
export function customerRewardConditions(friendIdSlot = '?1'): Record<string, string> {
 const events=`SELECT id FROM conversion_events WHERE friend_id=${friendIdSlot}`;
 const affiliates=`SELECT id FROM affiliates WHERE friend_id=${friendIdSlot}`;
 return {
  affiliate_payout_batches:`id IN (SELECT batch_id FROM affiliate_payout_batch_lines WHERE affiliate_id IN (${affiliates}))`,
  affiliate_payout_batch_lines:`affiliate_id IN (${affiliates})`,
  affiliate_payout_results:`affiliate_id IN (${affiliates})`,
  affiliate_statements:`affiliate_id IN (${affiliates})`,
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
export async function preserveCustomerRewards(
 db: D1Database, accountId: string | null, friendId: string,
 events: Array<Record<string, unknown>>, guard: Fence,
): Promise<D1PreparedStatement[]> {
 if (!events.length) return [guard('NOT EXISTS(SELECT 1 FROM affiliate_attribution_decisions WHERE friend_id=?)',[friendId])];
 const statements: D1PreparedStatement[]=[guard(`NOT EXISTS(SELECT 1 FROM conversion_events ce JOIN conversion_points cp ON cp.id=ce.conversion_point_id WHERE ce.friend_id=?1 AND ce.tenant_id IS NOT NULL AND cp.tenant_id IS NOT NULL AND ce.tenant_id IS NOT cp.tenant_id)`,[friendId])];
 const unassigned:unknown[]=[];
 const groups=new Map<string,Array<Record<string,unknown>>>();
 const rewards=(await db.prepare(`SELECT conversion_event_id,line_account_id,organization_id FROM affiliate_reward_calculations WHERE conversion_event_id IN (SELECT value FROM json_each(?1)) UNION SELECT conversion_event_id,line_account_id,organization_id FROM affiliate_reward_entries WHERE conversion_event_id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(events.map(row=>row.id))).all<{conversion_event_id:string;line_account_id:string;organization_id:string}>()).results;
 for(const event of events){
  const rows=rewards.filter(row=>row.conversion_event_id===event.id);
  const stores=[...new Set(rows.map(row=>row.line_account_id))];
  if(stores.length>1) throw new Error('customer_reward_account_conflict');
  const store=stores[0] ?? accountId;
  if(!store){
   if(rows.length)throw new Error('customer_reward_account_missing');
   unassigned.push(event.id);continue;
  }
  const group=groups.get(store) ?? [];group.push(event);groups.set(store,group);
 }
 if(unassigned.length)statements.push(db.prepare('DELETE FROM conversion_events WHERE id IN (SELECT value FROM json_each(?)) AND friend_id=?').bind(JSON.stringify(unassigned),friendId));
 for(const [store,group] of groups){
 const company=await db.prepare('SELECT tenant_id FROM line_accounts WHERE id=?').bind(store).first<{tenant_id:string}>();
 const holder=deletedCustomerId(store);
 const ids=JSON.stringify(group.map(row=>row.id));
 const owned=`SELECT value FROM json_each(?1)`;
 statements.push(
  // 成果・帰属・計算の会社と店が一致しない記録を、別店舗へ移さない。
  guard(`?2 IS NOT NULL AND EXISTS(SELECT 1 FROM line_accounts WHERE id=?2 AND tenant_id IS NOT NULL)
   AND (?3 IS NULL OR EXISTS(SELECT 1 FROM line_accounts origin JOIN line_accounts destination ON destination.id=?2 WHERE origin.id=?3 AND origin.tenant_id=destination.tenant_id))
   AND NOT EXISTS(SELECT 1 FROM conversion_events ce JOIN conversion_points cp ON cp.id=ce.conversion_point_id
    JOIN line_accounts la ON la.id=?2 WHERE ce.id IN (SELECT value FROM json_each(?1))
    AND ((ce.tenant_id IS NOT NULL AND ce.tenant_id IS NOT la.tenant_id) OR (cp.tenant_id IS NOT NULL AND cp.tenant_id IS NOT la.tenant_id)))`,[ids,store,accountId]),
  ...['affiliate_reward_calculations','affiliate_reward_entries'].map(table=>guard(`NOT EXISTS(SELECT 1 FROM ${table} r JOIN line_accounts la ON la.id=?2
    WHERE r.conversion_event_id IN (${owned}) AND (r.line_account_id IS NOT ?2 OR r.organization_id IS NOT la.tenant_id))`,[ids,store])),
  guard(`NOT EXISTS(SELECT 1 FROM affiliate_attribution_decisions d WHERE d.friend_id=?1 AND d.conversion_event_id NOT IN (SELECT id FROM conversion_events WHERE friend_id=?1))`,[friendId]),
  // 会員番号は既存のINSERTトリガーが共用行へ新しく発行する。本人の番号はコピーしない。
  db.prepare(`INSERT OR IGNORE INTO friends(id,line_user_id,line_account_id,display_name,is_following,is_hidden)
   VALUES(?,?,?,'削除済みのお客さま',0,1)`).bind(holder,holder,store),
  guard(`EXISTS(SELECT 1 FROM friends WHERE id=?1 AND line_user_id=?1 AND line_account_id=?2 AND is_following=0 AND is_hidden=1
)`,[holder,store]),
  db.prepare(`UPDATE friends SET display_name='削除済みのお客さま',picture_url=NULL,status_message=NULL,user_id=NULL,ig_igsid=NULL,real_name=NULL,system_display_name=NULL,private_memo=NULL,last_ref_code=NULL,ref_code=NULL,score=0,metadata='{}',last_ref_at=NULL,first_followed_at=NULL,current_follow_started_at=NULL,last_followed_at=NULL,last_unfollowed_at=NULL,unfollow_count=0,first_tracked_link_id=NULL,support_mark_id=NULL,photo_watch_required=0 WHERE id=?`).bind(holder),
  db.prepare(`UPDATE affiliate_attribution_decisions SET friend_id=?,candidates_json='[]'
   WHERE conversion_event_id IN (SELECT value FROM json_each(?))`).bind(holder,ids),
  db.prepare(`UPDATE conversion_event_reversals SET reason='削除済みのお客さま',actor_id=NULL,actor_name=NULL
   WHERE conversion_event_id IN (SELECT value FROM json_each(?))`).bind(ids),
  db.prepare(`UPDATE affiliate_reward_calculations SET offer_name_snapshot='' WHERE conversion_event_id IN (SELECT value FROM json_each(?))`).bind(ids),
  db.prepare(`UPDATE affiliate_adjustments SET reason='削除済みのお客さま'
   WHERE source_entry_id IN (SELECT id FROM affiliate_reward_entries WHERE conversion_event_id IN (SELECT value FROM json_each(?)))`).bind(ids),
 );
 for(let offset=0;offset<group.length;offset+=40){
 const updates=await Promise.all(group.slice(offset,offset+40).map(async event=>{
  const tenant=String(event.tenant_id ?? company?.tenant_id ?? '');
  let order:unknown;try{order=JSON.parse(String(event.metadata ?? '{}')).orderNumber;}catch{order=null;}
  return {id:event.id,key:event.idempotency_key==null?null:await customerDeletionDigest('conversion-key',tenant,String(event.idempotency_key)),metadata:typeof order==='string'?JSON.stringify({orderNumber:await customerDeletionDigest('order-number',tenant,order)}):null};
 }));
 statements.push(db.prepare(`UPDATE conversion_events SET friend_id=?1,user_id=NULL,point_name_snapshot=NULL,event_type_snapshot=NULL,
 idempotency_key=(SELECT json_extract(value,'$.key') FROM json_each(?2) WHERE json_extract(value,'$.id')=conversion_events.id),
 metadata=(SELECT json_extract(value,'$.metadata') FROM json_each(?2) WHERE json_extract(value,'$.id')=conversion_events.id)
 WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?2)) AND friend_id=?3`).bind(holder,JSON.stringify(updates),friendId));
 }

 }
 return statements;
}
