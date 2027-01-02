import type { SegmentCondition } from '@line-crm/shared';
import type { D1Database } from '@cloudflare/workers-types';
import { getBroadcastById, createNotification, type Broadcast } from '@line-crm/db';
import { jstNow } from '@line-crm/db';
import { buildSegmentWhere } from '../../services/segment-query.js';
import { validateConditionReferences } from '../../services/segment-condition-owner.js';
import { GapError } from '../../services/gap-common.js';
import { broadcastConditionNotice } from './broadcast-condition-notice.js';

class UnreadableCondition extends Error {}
const labels = {tag:'タグ',member_tier:'会員ランク',support_mark:'対応マーク',friend_field:'友だち情報欄',scenario:'シナリオ',form:'フォーム',broadcast:'配信（リンク）'};
/** 旧保存値に細かい条件が残っていても、現在の選び方を正本にする。 */
export function broadcastTargetConditions(b:Broadcast):string|null {
 if(b.target_type==='tag')return JSON.stringify({operator:'AND',rules:[{type:'tag_exists',value:b.target_tag_id??''}]});
 if(b.target_type==='all')return JSON.stringify({operator:'AND',rules:[{type:'is_following',value:true}]});
 return b.segment_conditions??null;
}
/** 保存・集計の契約を変えず、送る入口だけで参照を調べる。 */
export async function broadcastConditionIssue(db:D1Database,b:Broadcast):Promise<string|null> {
 if(b.account_ids){
  let accounts:string[];try{accounts=JSON.parse(b.account_ids);}catch{throw new UnreadableCondition();}
  if(!Array.isArray(accounts)||accounts.length===0||accounts.some(id=>typeof id!=='string'||!id))throw new UnreadableCondition();
  for(const account of accounts){const issue=await broadcastConditionIssue(db,{...b,line_account_id:account,account_ids:null});if(issue)return issue;}
  return null;
 }
 let condition:SegmentCondition|null;
 try{const stored=broadcastTargetConditions(b);condition=stored?JSON.parse(stored):null;if(b.target_type==='segment'&&(!condition||!Array.isArray(condition.rules)||(condition.operator!=='AND'&&condition.operator!=='OR')))throw new UnreadableCondition();if(condition)buildSegmentWhere(condition);}catch{throw new UnreadableCondition();}
 const prune=(node:SegmentCondition):SegmentCondition=>({...node,rules:(node.rules??[]).filter(r=>r.type!=='member_tier'||(typeof r.value==='string'&&r.value.trim()!=='')),groups:node.groups?.map(prune)});
 const check=await validateConditionReferences(db,b.line_account_id??null,condition?prune(condition):null,undefined,{allowArchived:true});
 if(!check.ok && check.reason!=='empty')return labels[check.kind];
 if(b.target_type==='tag'&&!b.target_tag_id)return 'タグ';
 if(b.target_type!=='all'&&b.target_tag_id){
  const tag=await validateConditionReferences(db,b.line_account_id??null,{operator:'AND',rules:[{type:'tag_exists',value:b.target_tag_id}]});
  if(!tag.ok)return 'タグ';
 }
 const search=await db.prepare(`SELECT 1 FROM saved_search_references r LEFT JOIN saved_searches s ON s.id=r.saved_search_id
  WHERE r.reference_kind='broadcast' AND r.reference_id=? AND (s.id IS NULL OR s.line_account_id<>r.line_account_id OR (? IS NOT NULL AND s.line_account_id<>?)) LIMIT 1`).bind(b.id,b.line_account_id,b.line_account_id).first();
 if(search)return '保存した検索';
 return null;
}
/** 固定済みの宛先は条件から選び直さず、送達台帳を正本にして続ける。 */
export async function holdUnavailableBroadcastCondition(db:D1Database,b:Broadcast,options?:{ignoreFixed?:boolean;expectedOffset?:number}):Promise<boolean>{
 const expectedOffset=options?.expectedOffset??Number((b as Broadcast & {batch_offset?:number}).batch_offset??0);
 let label:string|null;
 try{
  if(b.target_type!=='multi-account-dedup'&&!options?.ignoreFixed){
   const fixed=await db.prepare(`SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=?
    UNION ALL SELECT 1 FROM broadcast_ab_live_recipients WHERE broadcast_id=?
    UNION ALL SELECT 1 FROM broadcast_ab_recipients WHERE broadcast_id=? LIMIT 1`).bind(b.id,b.id,b.id).first();
   if(fixed)return false;
  }
  label=await broadcastConditionIssue(db,b);
 }catch(error){
  if(error instanceof UnreadableCondition)label='絞り込み条件';
  else{
   if(options?.ignoreFixed)await db.prepare(`DELETE FROM broadcast_send_claims WHERE broadcast_id=? AND dispatched_at IS NULL AND NOT EXISTS(SELECT 1 FROM broadcast_send_claims c WHERE c.broadcast_id=? AND (c.dispatched_at IS NOT NULL OR c.state IN ('sent','unknown'))) AND EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND lock_version=? AND status=? AND batch_offset=?)` ).bind(b.id,b.id,b.id,b.lock_version??1,b.status,expectedOffset).run();
   // 読み取りの一時障害は送達済みを消さず、必ずロックを外して次回へ回す。
   const marker=broadcastTargetConditions(b)??JSON.stringify({operator:'AND',rules:b.target_tag_id?[{type:'tag_exists',value:b.target_tag_id}]:[{type:'is_following',value:true}]});
   const nextStatus=`CASE WHEN status='sending' AND NOT EXISTS(SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=broadcasts.id)
    THEN CASE WHEN scheduled_at IS NOT NULL THEN 'scheduled' WHEN segment_conditions IS NOT NULL OR account_ids IS NOT NULL THEN 'sending' ELSE 'draft' END ELSE status END`;
   // キューの印は送信中に残す時だけ。予約/下書きに残すとinlineとqueueが別々に送れる。
   const release=db.prepare(`UPDATE broadcasts SET batch_lock_at=NULL,batch_offset=CASE WHEN batch_offset<0 THEN 0 ELSE batch_offset END,
    segment_conditions=CASE WHEN target_type IN ('tag','all') THEN CASE WHEN (${nextStatus})='sending' THEN ? ELSE NULL END
      WHEN segment_conditions IS NULL AND EXISTS(SELECT 1 FROM broadcast_send_claims WHERE broadcast_id=broadcasts.id) THEN ? ELSE segment_conditions END,
    status=${nextStatus} WHERE id=? AND lock_version=? AND stopped_at IS NULL AND status=? AND batch_offset=?`).bind(marker,marker,b.id,b.lock_version??1,b.status,expectedOffset);
   if(b.status==='sending'&&!b.scheduled_at&&!b.segment_conditions&&!b.account_ids){
    // 下書きへの復帰と案内を同じトランザクションにし、通知だけが欠ける道を作らない。
    await db.batch([release,db.prepare(`INSERT INTO notifications(id,event_type,title,body,channel,category,line_account_id,metadata,created_at)
     SELECT ?,'broadcast.condition_missing',?,?,'dashboard','error',?,?,? FROM broadcasts WHERE id=? AND status='draft' AND lock_version=? AND changes()=1`)
     .bind(crypto.randomUUID(),`「${b.title}」の配信を停止しました`,'条件の読み取りで一時的なエラーが起きたため、送っていません。配信を開き、送る相手を確認してもう一度送信してください。',b.line_account_id,JSON.stringify({broadcastId:b.id,url:`/broadcasts/detail?id=${encodeURIComponent(b.id)}`}),jstNow(),b.id,b.lock_version??1)]);
   }else await release.run();
   return true;
  }
 }
 if(!label)return false;
 const cause=label==='絞り込み条件'?'絞り込み条件を読み取れないので':`条件に使っている${label}が見つからないので`;
 const dispatched=`EXISTS(SELECT 1 FROM broadcast_send_claims c WHERE c.broadcast_id=broadcasts.id AND (c.dispatched_at IS NOT NULL OR c.state IN ('sent','unknown'))) OR EXISTS(SELECT 1 FROM broadcast_ab_live_recipients a WHERE a.broadcast_id=broadcasts.id AND a.state IN ('sent','unknown'))`;
 const [result]=await db.batch([
  db.prepare(`UPDATE broadcasts SET stopped_at=CASE WHEN ${dispatched} THEN ? ELSE NULL END,scheduled_at=NULL,batch_lock_at=NULL,batch_offset=CASE WHEN batch_offset<0 THEN 0 ELSE batch_offset END,segment_conditions=CASE WHEN target_type IN ('tag','all') AND NOT (${dispatched}) THEN NULL ELSE segment_conditions END,status=CASE WHEN ${dispatched} THEN status ELSE 'draft' END WHERE id=? AND lock_version=? AND status=? AND batch_offset=?`).bind(jstNow(),b.id,b.lock_version??1,b.status,expectedOffset),
  db.prepare(`DELETE FROM broadcast_send_claims WHERE broadcast_id=? AND dispatched_at IS NULL AND state='claimed' AND NOT EXISTS(SELECT 1 FROM broadcast_send_claims c WHERE c.broadcast_id=? AND (c.dispatched_at IS NOT NULL OR c.state IN ('sent','unknown'))) AND EXISTS(SELECT 1 FROM broadcasts WHERE id=? AND status='draft' AND lock_version=?) AND changes()=1`).bind(b.id,b.id,b.id,b.lock_version??1),
 ]);
 if(result.meta.changes)await createNotification(db,{eventType:'broadcast.condition_missing',title:`「${b.title}」の配信を停止しました`,body:await broadcastConditionNotice(db,b.id,cause),channel:'dashboard',category:'error',lineAccountId:b.line_account_id,metadata:JSON.stringify({broadcastId:b.id,url:`/broadcasts/detail?id=${encodeURIComponent(b.id)}`})});
 return true;
}
export async function assertBroadcastCondition(db:D1Database,id:string):Promise<void>{
 const b=await getBroadcastById(db,id);
 if(!b)throw new GapError('broadcast_not_found',404);
 if(b.stopped_at)throw new GapError('配信は停止しています。条件を選び直してください',409);
 if(await holdUnavailableBroadcastCondition(db,b))throw new GapError(await broadcastConditionNotice(db,id,'条件を確認できないため'),409);
}
