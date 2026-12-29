import {withStampQueryBudget,stampQueryBudgetLeft} from './visit-stamp-query-budget.js';
import {activeTenantLineAccountSql,isOperationCapabilityStopped,resolveLineCredential,wasBeforeRestore} from '@line-crm/db';
import type {VisitStampSettings} from '@line-crm/shared';
import {featureJobCanRun} from './feature-enforcement.js';
import {pushViaHarnessProxy,type HarnessProxyDispatch} from './line-proxy-send.js';
import {stampAwardText,STAMP_NOTIFY_KEY} from './visit-stamp-notify-settings.js';
import {stampRewardsAt} from './visit-stamp-group-read.js';
import {rawStampCard} from './visit-stamp-definition-read.js';
interface Notice {id:string;line_account_id:string;dedupe_key:string;source_metadata_json:string}
interface Item {entryId:string;cardName:string;balance:number}
interface Metadata {recipientId:string;items:Item[]}
interface Source {channel_access_token:string;channel_access_token_encrypted:string|null;line_user_id:string;delta:number;occurred_at:string;card_id:string}
async function liveSource(db:D1Database,row:Notice,recipientId:string,entryId:string){
 return db.prepare(`SELECT a.channel_access_token,a.channel_access_token_encrypted,f.line_platform_user_id line_user_id,e.delta,e.occurred_at,e.card_id FROM visit_stamp_entries e
 JOIN visit_stamp_cards c ON c.id=e.card_id JOIN visit_stamp_cards current ON COALESCE(current.series_id,current.id)=COALESCE(c.series_id,c.id) AND current.is_current=1
 JOIN visit_stamp_card_accounts ca ON ca.card_id=current.id AND ca.line_account_id=e.line_account_id
 JOIN friends f ON f.id=? AND f.line_account_id=e.line_account_id
 JOIN line_accounts a ON a.id=f.line_account_id AND a.tenant_id=c.tenant_id
 JOIN account_settings s ON s.line_account_id=a.id AND s.key=?
 WHERE e.id=? AND a.id=? AND f.is_following=1 AND current.active=1
 AND ${activeTenantLineAccountSql('a.id')} AND json_extract(s.value,'$.data.enabled')=1
 AND julianday(e.occurred_at)>=julianday(json_extract(s.value,'$.data.enabledAt'))
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries r WHERE r.original_id=e.id)
 AND NOT EXISTS(SELECT 1 FROM operation_audit d WHERE d.target_kind='customer_deletion' AND d.action<>'deleted' AND d.target_id IN(f.id,e.friend_id))
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations o WHERE o.source_entry_id=e.id AND o.status<>'completed')`)
 .bind(recipientId,STAMP_NOTIFY_KEY,entryId,row.line_account_id).first<Source>();
}
async function noticeText(db:D1Database,row:Notice,item:Item,source:Source,rewardCache:Map<string,VisitStampSettings['rewards']>){
 const parts=(await db.prepare(`SELECT i.id,i.card_id,SUM(a.delta) added,
 (SELECT COALESCE(SUM(b.delta),0) FROM visit_stamp_issue_allocations b WHERE b.issued_card_id=i.id AND b.rowid<=(SELECT MAX(z.rowid) FROM visit_stamp_issue_allocations z WHERE z.operation_id=o.id)) progress
 FROM visit_stamp_award_operations o JOIN visit_stamp_issue_allocations a ON a.operation_id=o.id AND a.kind='award' AND a.delta>0
 JOIN visit_stamp_issued_cards i ON i.id=a.issued_card_id WHERE o.source_entry_id=? GROUP BY i.id ORDER BY i.ordinal`).bind(item.entryId).all<{id:string;card_id:string;added:number;progress:number}>()).results;
 let balance=item.balance??0,remaining:number|null=null;const reached:string[]=[];
 const inspect=async(cardId:string,progress:number,added:number)=>{
  let rewards=rewardCache.get(cardId);if(!rewards){if(rewardCache.size>=10)throw new Error('notification_card_limit');rewards=await stampRewardsAt(db,await rawStampCard(db,cardId),row.line_account_id);rewardCache.set(cardId,rewards);}
  reached.push(...rewards.filter(r=>r.stamps>progress-added&&r.stamps<=progress).map(r=>r.name));
  balance=progress;const next=rewards.filter(r=>r.stamps>progress).sort((a,b)=>a.stamps-b.stamps)[0];remaining=next?next.stamps-progress:null;
 };
 if(parts.length)for(const part of parts)await inspect(part.card_id,part.progress,part.added);
 else await inspect(source.card_id,balance,source.delta);
 return {text:stampAwardText(item.cardName,source.delta,balance,remaining,[...new Set(reached)]),reward:reached.length>0};
}
/** 送信結果不明は再送しない。原本の押印とは別の処理なので、送れなくても押印は成功する。 */
export async function processVisitStampAwards(db:D1Database,options:{now:Date;proxyBaseUrl:string;proxyDispatch?:HarnessProxyDispatch}){
 db=withStampQueryBudget(db,900).db;
 const now=options.now.toISOString();let sent=0,failed=0;
 // 押印処理の故障で待ち続けた通知は失敗一覧へ残す。後から黙って送らない。
 await db.batch([
  db.prepare(`INSERT OR IGNORE INTO notification_deliveries(id,line_account_id,instance_id,audience_type,recipient_type,recipient_id,channel,idempotency_key,status,error_code,queued_at,failed_at,updated_at)
   SELECT lower(hex(randomblob(16))),i.line_account_id,i.id,'customer','friend',json_extract(i.source_metadata_json,'$.recipientId'),'line',i.dedupe_key,'failed','stamp_operation_pending_timeout',i.created_at,?,?
   FROM account_settings settings CROSS JOIN notification_instances i ON i.line_account_id=settings.line_account_id AND i.dedupe_key>='visit-stamp-award:' AND i.dedupe_key<'visit-stamp-award;' WHERE settings.key=? AND i.source_event_type='visit_stamp_award' AND i.status='pending' AND julianday(i.created_at)<julianday(?)-30.0/1440
   AND (EXISTS(SELECT 1 FROM visit_stamp_visit_queue q WHERE q.kind||':'||q.visit_id=json_extract(i.source_metadata_json,'$.visitKey'))
    OR EXISTS(SELECT 1 FROM json_each(i.source_metadata_json,'$.items') item JOIN visit_stamp_award_operations o ON o.source_entry_id=json_extract(item.value,'$.entryId') WHERE o.status='pending'))`).bind(now,now,STAMP_NOTIFY_KEY,now),
  db.prepare(`UPDATE notification_instances SET status='failed',updated_at=? WHERE id IN(SELECT i.id FROM account_settings settings CROSS JOIN notification_instances i ON i.line_account_id=settings.line_account_id AND i.dedupe_key>='visit-stamp-award:' AND i.dedupe_key<'visit-stamp-award;' WHERE settings.key=? AND i.source_event_type='visit_stamp_award' AND i.status='pending' AND EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.line_account_id=i.line_account_id AND d.idempotency_key=i.dedupe_key AND d.error_code='stamp_operation_pending_timeout'))`).bind(now,STAMP_NOTIFY_KEY),
 ]);
 const pending=(await db.prepare(`SELECT i.line_account_id FROM account_settings settings CROSS JOIN notification_instances i ON i.line_account_id=settings.line_account_id AND i.dedupe_key>='visit-stamp-award:' AND i.dedupe_key<'visit-stamp-award;' WHERE settings.key=? AND source_event_type='visit_stamp_award' AND status='pending'
 AND NOT EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.line_account_id=i.line_account_id AND d.idempotency_key=i.dedupe_key) GROUP BY i.line_account_id ORDER BY MIN(i.updated_at),i.line_account_id LIMIT 1000`).bind(STAMP_NOTIFY_KEY).all<{line_account_id:string}>()).results;
 const accounts:string[]=[];
 for(const candidate of pending){
  if(stampQueryBudgetLeft(db)<650)break;
  const id=candidate.line_account_id;
  // 停止中の店も走査順を進める。後ろの店を永久に待たせない。
  await db.prepare("UPDATE notification_instances SET updated_at=? WHERE line_account_id=? AND source_event_type='visit_stamp_award' AND status='pending'").bind(now,id).run();
  if(await featureJobCanRun(db,{accountId:id,featureId:'visit_stamps',job:'visit stamp award'})&&!await isOperationCapabilityStopped(db,id,'reminder_dispatch'))accounts.push(id);
 }
 if(!accounts.length)return {sent,failed};
 const rows=(await db.prepare(`SELECT i.*,ROW_NUMBER() OVER(PARTITION BY i.line_account_id ORDER BY i.created_at,i.id) turn FROM notification_instances i WHERE i.line_account_id IN(SELECT value FROM json_each(?)) AND source_event_type='visit_stamp_award' AND status='pending'
 AND NOT EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.line_account_id=i.line_account_id AND d.idempotency_key=i.dedupe_key)
 AND NOT EXISTS(SELECT 1 FROM json_each(i.source_metadata_json,'$.items') item JOIN visit_stamp_award_operations o ON o.source_entry_id=json_extract(item.value,'$.entryId') WHERE o.status='pending')
 AND NOT EXISTS(SELECT 1 FROM visit_stamp_visit_queue q WHERE q.kind||':'||q.visit_id=json_extract(i.source_metadata_json,'$.visitKey'))
 ORDER BY turn,i.updated_at,i.id LIMIT 100`).bind(JSON.stringify(accounts)).all<Notice>()).results;
 for(const row of rows){
  if(stampQueryBudgetLeft(db)<160)break;
  const enabled=()=>featureJobCanRun(db,{accountId:row.line_account_id,featureId:'visit_stamps',job:'visit stamp award'});
  if(!await enabled()||await isOperationCapabilityStopped(db,row.line_account_id,'reminder_dispatch'))continue;
  const meta=JSON.parse(row.source_metadata_json) as Metadata,deliveryId=crypto.randomUUID();
  const claimed=await db.prepare(`INSERT OR IGNORE INTO notification_deliveries(id,line_account_id,instance_id,audience_type,recipient_type,recipient_id,channel,idempotency_key,status,attempts,error_code,failed_at,queued_at,updated_at)
   SELECT ?,?,?,'customer','friend',?,'line',?,'failed',1,'dispatch_outcome_unknown',?,?,? FROM notification_instances WHERE id=? AND source_metadata_json=? AND status='pending'`).bind(deliveryId,row.line_account_id,row.id,meta.recipientId,row.dedupe_key,now,now,now,row.id,row.source_metadata_json).run();
  if(!claimed.meta.changes)continue;
  const finish=async(status:'excluded'|'failed'|'provider_accepted',code:string|null,requestId:string|null=null)=>{
   await db.batch([db.prepare(`UPDATE notification_deliveries SET status=?,retryable=0,error_code=?,provider_request_id=?,accepted_at=?,failed_at=?,updated_at=? WHERE id=?`)
    .bind(status,code,requestId,status==='provider_accepted'?now:null,status==='failed'?now:null,now,deliveryId),
    db.prepare('UPDATE notification_instances SET status=?,updated_at=? WHERE id=?').bind(status==='provider_accepted'?'completed':status,now,row.id)]);
  };
  let dispatchStarted=false;
  try{
   if(meta.items.length>10){await finish('failed','too_many_cards');failed++;continue;}
   const rewardCache=new Map<string,VisitStampSettings['rewards']>();
   const ready:Array<{item:Item;source:Source;text:string;reward:boolean}>=[];
   for(const item of meta.items){const source=await liveSource(db,row,meta.recipientId,item.entryId);if(source&&!await wasBeforeRestore(db,meta.recipientId,source.occurred_at))ready.push({item,source,...await noticeText(db,row,item,source,rewardCache)});}
   if(!ready.length){await finish('excluded','source_or_recipient_ineligible');continue;}
   const source=ready[0].source;
   const token=await resolveLineCredential(source.channel_access_token_encrypted,source.channel_access_token,{lineAccountId:row.line_account_id,field:'channel_access_token'});
   if(!await enabled()||await isOperationCapabilityStopped(db,row.line_account_id,'reminder_dispatch')){await db.prepare('DELETE FROM notification_deliveries WHERE id=?').bind(deliveryId).run();continue;}
   const texts:Array<{text:string;reward:boolean}>=[];
   for(const item of ready){const current=await liveSource(db,row,meta.recipientId,item.item.entryId);if(current&&current.line_user_id===source.line_user_id)texts.push(item);}
   if(!texts.length){await finish('excluded','dispatch_disabled');continue;}
   const chosen=texts.some(t=>t.reward)?texts.filter(t=>t.reward):texts;
   dispatchStarted=true;
   const accepted=await pushViaHarnessProxy(options.proxyBaseUrl,token,source.line_user_id,[{type:'text',text:chosen.map(t=>t.text).join('\n')}],deliveryId,options.proxyDispatch,'reminder_dispatch');
   await finish('provider_accepted',null,accepted.requestId);sent++;
  }catch(error){
   const status=(error as {status?:number}).status;
   await finish('failed',!dispatchStarted?'notification_preparation_failed':status===429?'line_quota_rejected':status&&status<500?'line_delivery_rejected':'line_delivery_failed_or_unknown');failed++;
  }
 }
 return {sent,failed};
}
