import type { SegmentCondition } from '@line-crm/shared';
import type { D1Database } from '@cloudflare/workers-types';
import { getBroadcastById, createNotification, type Broadcast } from '@line-crm/db';
import { jstNow } from '@line-crm/db';
import { buildSegmentWhere } from '../../services/segment-query.js';
import { validateConditionReferences, collectConditionReferenceIds } from '../../services/segment-condition-owner.js';
import { GapError } from '../../services/gap-common.js';

const labels = {tag:'タグ',member_tier:'会員ランク',support_mark:'対応マーク',friend_field:'友だち情報欄',scenario:'シナリオ',form:'フォーム',broadcast:'配信（リンク）'};
/** 保存・集計の契約を変えず、送る入口だけで参照を調べる。 */
export async function broadcastConditionIssue(db:D1Database,b:Broadcast):Promise<string|null> {
 if(b.account_ids){
  const accounts=JSON.parse(b.account_ids) as string[];
  if(!Array.isArray(accounts)||accounts.length===0||accounts.some(id=>typeof id!=='string'||!id))throw new Error('送信先の店を確認できません');
  for(const account of accounts){const issue=await broadcastConditionIssue(db,{...b,line_account_id:account,account_ids:null});if(issue)return issue;}
  return null;
 }
 const condition=b.segment_conditions?JSON.parse(b.segment_conditions):null;
 if(condition) buildSegmentWhere(condition);
 const prune=(node:SegmentCondition):SegmentCondition=>({...node,rules:(node.rules??[]).filter(r=>r.type!=='member_tier'||(typeof r.value==='string'&&r.value.trim()!=='')),groups:node.groups?.map(prune)});
 const check=await validateConditionReferences(db,b.line_account_id??null,condition?prune(condition):null);
 if(!check.ok && check.reason!=='empty')return labels[check.kind];
 if(b.target_type==='tag'&&!b.target_tag_id)return 'タグ';
 if(b.target_tag_id){
  const tag=await validateConditionReferences(db,b.line_account_id??null,{operator:'AND',rules:[{type:'tag_exists',value:b.target_tag_id}]});
  if(!tag.ok)return 'タグ';
 }
 // 共通配信でも保管済みの定義を使って送らない。
 const refs=collectConditionReferenceIds(condition);
 if(b.target_tag_id&&!refs.tag.includes(b.target_tag_id))refs.tag.push(b.target_tag_id);
 for(const [kind,table,predicate] of [['tag','tags',"status='archived'"],['support_mark','support_marks','archived_at IS NOT NULL'],['friend_field','friend_fields',"status='archived'"],['form','forms',"archived_at IS NOT NULL OR status='archived'"]] as const){
  if(!refs[kind].length)continue;
  const row=await db.prepare(`SELECT 1 FROM ${table} WHERE id IN (SELECT value FROM json_each(?)) AND (${predicate}) LIMIT 1`).bind(JSON.stringify(refs[kind])).first();
  if(row)return labels[kind];
 }
 const search=await db.prepare(`SELECT 1 FROM saved_search_references r LEFT JOIN saved_searches s ON s.id=r.saved_search_id
  WHERE r.reference_kind='broadcast' AND r.reference_id=? AND (s.id IS NULL OR s.line_account_id<>r.line_account_id OR (? IS NOT NULL AND s.line_account_id<>?)) LIMIT 1`).bind(b.id,b.line_account_id,b.line_account_id).first();
 if(search)return '保存した検索';
 return null;
}
/** 一時障害は送らず次回まで待つ。確定した欠落は台帳を保持して停止する。 */
export async function holdUnavailableBroadcastCondition(db:D1Database,b:Broadcast):Promise<boolean>{
 let label:string|null;
 try{label=await broadcastConditionIssue(db,b);}catch{return true;}
 if(!label)return false;
 const reason=`条件に使っている${label}が見つからないので送っていません。条件を選び直してください`;
 const [result]=await db.batch([
  db.prepare(`UPDATE broadcasts SET stopped_at=?,scheduled_at=NULL,batch_lock_at=NULL,status=CASE WHEN EXISTS(SELECT 1 FROM broadcast_send_claims c WHERE c.broadcast_id=broadcasts.id AND c.dispatched_at IS NOT NULL) THEN status ELSE 'draft' END WHERE id=? AND stopped_at IS NULL AND lock_version=?`).bind(jstNow(),b.id,b.lock_version??1),
  db.prepare(`DELETE FROM broadcast_send_claims WHERE broadcast_id=? AND dispatched_at IS NULL AND state='claimed' AND NOT EXISTS(SELECT 1 FROM broadcast_send_claims c WHERE c.broadcast_id=? AND (c.dispatched_at IS NOT NULL OR c.state IN ('sent','unknown'))) AND EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND stopped_at IS NOT NULL AND lock_version=?)`).bind(b.id,b.id,b.id,b.lock_version??1),
 ]);
 if(result.meta.changes)await createNotification(db,{eventType:'broadcast.condition_missing',title:'配信を停止しました',body:reason,channel:'dashboard',category:'error',lineAccountId:b.line_account_id,metadata:JSON.stringify({broadcastId:b.id})});
 return true;
}
export async function assertBroadcastCondition(db:D1Database,id:string):Promise<void>{
 const b=await getBroadcastById(db,id);
 if(!b)throw new GapError('broadcast_not_found',404);
 if(b.stopped_at)throw new GapError('配信は停止しています。条件を選び直してください',409);
 if(await holdUnavailableBroadcastCondition(db,b))throw new GapError('条件を確認できないため送っていません。条件を選び直してください',409);
}
