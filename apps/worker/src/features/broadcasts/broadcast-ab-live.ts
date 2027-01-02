import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';
import { DELIVERY_CONSENT_ALLOWED_SQL } from '@line-crm/db/src/friend-delivery-consents.js';
import { assertBroadcastCondition } from './broadcast-condition-guard.js';
import { CouponDeliveryBlockedError } from '../../services/coupon-delivery-error.js';
import type {Message} from '@line-crm/line-sdk';
import {GapError} from '../../services/gap-common.js';
import {assertChanged,clearAssertions} from '../booking/booking-series/index.js';
import {abAudience,splitAb} from './broadcast-ab.js';
import {broadcastWideContext} from './broadcast-wide-context.js';
import {CommonVarResolutionFailedError,resolveSendCommonVars} from '../../services/interpolation-context.js';
import {assertNoUnresolvedBroadcastVariables,hasRecipientVariables,renderMessageContent} from '../../services/render-message.js';
import {createBroadcastRetryKey} from './broadcast-retry-key.js';

export interface AbLiveTransmitInput{broadcastId:string;variantKey:'A'|'B';to:string[];messages:Message[];retryKey:string}
export type AbLiveTransmit=(input:AbLiveTransmitInput)=>Promise<unknown>;

/**
 * A/B の本送信を始める。710 の試験用表は読むだけで変えない。送達の実績は
 * 764 の表だけに書く。通常の送信（broadcasts の sending）には流さない。
 * 旗がなければ始めない。試し（A/B）を送り、残り（R）は判定（R4b）まで待つ。
 */
export async function startAbLive(db:D1Database,id:string,expectedVersion:number,count:number,key:string,opts:{transmit:AbLiveTransmit;liveDeliveryEnabled:boolean;now?:Date}){
 if(!opts.liveDeliveryEnabled)throw new GapError('live_delivery_disabled',409);
 await assertBroadcastCondition(db,id);
 const now=opts.now??new Date(),at=now.toISOString();
 const t=await db.prepare('SELECT test_ratio_pct,metric,decide_after_minutes,undecided_policy,status FROM broadcast_ab_tests WHERE broadcast_id=?').bind(id).first<{test_ratio_pct:number;metric:'click';decide_after_minutes:number;undecided_policy:'stop'|'send_a';status:string}>();
 if(!t)throw new GapError('ab_not_found',404);
 const live=await db.prepare('SELECT start_key,start_request_json,start_result_json FROM broadcast_ab_live_tests WHERE broadcast_id=?').bind(id).first<{start_key:string|null;start_request_json:string|null;start_result_json:string|null}>();
 const request=JSON.stringify({expectedVersion,count});
 if(live?.start_key===key){
  if(!live.start_request_json||!live.start_result_json)throw new GapError('idempotency_conflict',409);
  const saved=JSON.parse(live.start_request_json) as {expectedVersion:number;count:number;plan?:LiveChunk[]};
  if(saved.expectedVersion!==expectedVersion||saved.count!==count)throw new GapError('idempotency_conflict',409);
  if(saved.plan)await sendLivePlan(db,id,saved.plan,opts.transmit,at);
  return JSON.parse(live.start_result_json);
 }
 if(live||t.status!=='draft')throw new GapError('ab_already_started',409);
 const {ids}=await abAudience(db,id);
 if(ids.length!==count)throw new GapError('SEND_PREVIEW_CHANGED',409);
 const rows=splitAb(ids,t.test_ratio_pct);
 const variantRows=(await db.prepare('SELECT variant_key,messages_json FROM broadcast_variants WHERE broadcast_id=?').bind(id).all<{variant_key:string;messages_json:string}>()).results;
 if(variantRows.length!==2)throw new GapError('two_variants_required');
 const decide=new Date(now.getTime()+t.decide_after_minutes*60000).toISOString();
 const counts={A:rows.filter(x=>x.key==='A').length,B:rows.filter(x=>x.key==='B').length,R:rows.filter(x=>x.key==='R').length};
 const result={status:'live_testing',decideAt:decide,counts,testMode:false};
 // 差し込みの解決は記録より先に確かめる。人別はまとめ送りできないため開始しない。
 const account=(await db.prepare('SELECT line_account_id FROM broadcasts WHERE id=?').bind(id).first<{line_account_id:string|null}>())?.line_account_id??null;
 const resolvedByVariant=new Map<string,Message[]>();
 for(const variantKey of ['A','B']){
  const raw=variantRows.find(v=>v.variant_key===variantKey)!.messages_json;
  let parsed:Message[];try{parsed=JSON.parse(raw) as Message[];if(!Array.isArray(parsed)||parsed.length===0)throw new GapError('two_variants_required',409);}catch(error){if(error instanceof GapError)throw error;throw new GapError('two_variants_required',409);}
  resolvedByVariant.set(variantKey,await resolveLiveVariantMessages(db,account,id,parsed,now));
 }
 // 送る本文・順序・LINE宛先・再送キーを既存の要求JSONに保存し、未着手の束だけ再開できるようにする。
 const lineUsers=new Map((await db.prepare(`SELECT id,line_platform_user_id AS line_user_id FROM friends WHERE line_account_id=? AND id IN (SELECT json_extract(value,'$.id') FROM json_each(?))`).bind(account,JSON.stringify(rows)).all<{id:string;line_user_id:string|null}>()).results.map(r=>[r.id,r.line_user_id]));
 const plan:LiveChunk[]=[];
 for(const variantKey of ['A','B'] as const){
  const sendable=rows.filter(r=>r.key===variantKey&&lineUsers.get(r.id));
  for(let i=0;i<sendable.length;i+=500){const chunk=sendable.slice(i,i+500);plan.push({broadcastId:id,variantKey,friendIds:chunk.map(r=>r.id),to:chunk.map(r=>lineUsers.get(r.id)!),messages:resolvedByVariant.get(variantKey)!,retryKey:`${key}:${variantKey}:${i/500}`});}
 }
 const frozenRequest=JSON.stringify({expectedVersion,count,plan});
 const statements=[db.prepare("UPDATE broadcasts SET lock_version=lock_version+1 WHERE id=? AND status='draft' AND stopped_at IS NULL AND lock_version=?").bind(id,expectedVersion),assertChanged(db),
  db.prepare("INSERT INTO broadcast_ab_live_tests(broadcast_id,test_ratio_pct,metric,decide_after_minutes,undecided_policy,status,started_at,decide_at,version,start_key,start_request_json,start_result_json,created_at) VALUES(?,?,?,?,?,'live_testing',?,?,1,?,?,?,?)").bind(id,t.test_ratio_pct,t.metric,t.decide_after_minutes,t.undecided_policy,at,decide,key,frozenRequest,JSON.stringify(result),at)];
 for(let i=0;i<rows.length;i+=100){const chunk=rows.slice(i,i+100);statements.push(db.prepare("INSERT INTO broadcast_ab_live_recipients(broadcast_id,friend_id,variant_key,state) SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.key'),'pending' FROM json_each(?)").bind(id,JSON.stringify(chunk)));}
 statements.push(clearAssertions(db));
 try{await db.batch(statements);}catch(e){if(/CHECK constraint|UNIQUE constraint/.test(String(e)))throw new GapError('version_conflict',409);throw e;}
 for(const variantKey of ['A','B'] as const){const missing=rows.filter(r=>r.key===variantKey&&!lineUsers.get(r.id)).map(r=>r.id);if(missing.length)await markLive(db,id,variantKey,missing,'failed',at);}
 await sendLivePlan(db,id,plan,opts.transmit,at);
 return result;
}

type LiveChunk=AbLiveTransmitInput&{friendIds:string[]};
async function sendLivePlan(db:D1Database,id:string,plan:LiveChunk[],transmit:AbLiveTransmit,at:string){
 const blocked=new Set<string>();
 for(const frozen of plan){
  let chunk=frozen;
  if(blocked.has(chunk.variantKey))continue;
  const ids=JSON.stringify(chunk.friendIds);
  const states=(await db.prepare(`SELECT friend_id,state FROM broadcast_ab_live_recipients WHERE broadcast_id=? AND variant_key=? AND friend_id IN (SELECT value FROM json_each(?))`).bind(id,chunk.variantKey,ids).all<{friend_id:string;state:string}>()).results;
  if(states.some(r=>r.state==='sent'||r.state==='unknown'))continue;
  const pending=new Set(states.filter(r=>r.state==='pending').map(r=>r.friend_id));
  const remaining=chunk.friendIds.flatMap((friendId,i)=>pending.has(friendId)?[{friendId,to:chunk.to[i]}]:[]);
  if(!remaining.length)continue;
  chunk={...chunk,friendIds:remaining.map(r=>r.friendId),to:remaining.map(r=>r.to)};
  await assertBroadcastCondition(db,id);
  const pairs=JSON.stringify(chunk.friendIds.map((friendId,i)=>({friendId,to:chunk.to[i]})));
  const available=new Set((await db.prepare(`SELECT f.id FROM friends f JOIN json_each(?) p ON f.id=json_extract(p.value,'$.friendId') AND f.line_platform_user_id=json_extract(p.value,'$.to') WHERE f.line_account_id=(SELECT line_account_id FROM broadcasts WHERE id=?) AND f.is_following=1 AND COALESCE(f.is_hidden,0)=0 AND ${liveCustomerCondition('f')} AND ${DELIVERY_CONSENT_ALLOWED_SQL}`).bind(pairs,id).all<{id:string}>()).results.map(r=>r.id));
  const missing=chunk.friendIds.filter(id=>!available.has(id));
  if(missing.length){await markLive(db,id,chunk.variantKey,missing,'failed',at);const active=chunk.friendIds.flatMap((friendId,i)=>available.has(friendId)?[{friendId,to:chunk.to[i]}]:[]);chunk={...chunk,friendIds:active.map(r=>r.friendId),to:active.map(r=>r.to)};}
  if(!chunk.friendIds.length)continue;
  const activeIds=JSON.stringify(chunk.friendIds);
  // 外へ出す前にunknownへ押さえる。同時再開・応答喪失・記録前の中断でも二重に出さない。
  const claimed=await db.prepare(`UPDATE broadcast_ab_live_recipients SET state='unknown',attempt_count=attempt_count+1 WHERE broadcast_id=? AND variant_key=? AND state='pending' AND friend_id IN (SELECT value FROM json_each(?)) AND (SELECT COUNT(*) FROM broadcast_ab_live_recipients p WHERE p.broadcast_id=? AND p.variant_key=? AND p.state='pending' AND p.friend_id IN (SELECT value FROM json_each(?)))=? AND EXISTS(SELECT 1 FROM broadcasts b WHERE b.id=? AND b.stopped_at IS NULL)`).bind(id,chunk.variantKey,activeIds,id,chunk.variantKey,activeIds,chunk.friendIds.length,id).run();
  if(claimed.meta.changes!==chunk.friendIds.length)continue;
  let state:'sent'|'failed'='sent';
  try{await transmit(chunk);}catch(error){if(error instanceof CouponDeliveryBlockedError)state='failed';else{blocked.add(chunk.variantKey);continue;}}
  await db.prepare(`UPDATE broadcast_ab_live_recipients SET state=?,sent_at=CASE WHEN ?='sent' THEN ? ELSE NULL END WHERE broadcast_id=? AND variant_key=? AND state='unknown' AND friend_id IN (SELECT value FROM json_each(?))`).bind(state,state,at,id,chunk.variantKey,activeIds).run();
 }
}

/** 案文の共通情報を厳格に解く。人別の差し込みはまとめ送りできないため開始しない。 */
async function resolveLiveVariantMessages(db:D1Database,accountId:string|null,id:string,messages:Message[],now:Date):Promise<Message[]>{
 const out:Message[]=[];
 for(const message of messages){
  if(message.type!=='text'){out.push(message);continue;}
  const text=(message as {text?:unknown}).text;
  if(typeof text!=='string'){out.push(message);continue;}
  if(hasRecipientVariables(text))throw new GapError('ab_live_personalization_unsupported',409);
  const context=await broadcastWideContext(db,accountId,text,undefined,id);
  try{context.vars=await resolveSendCommonVars(db,accountId,text,{kind:'broadcast',id},now.toISOString());}
  catch(error){if(error instanceof CommonVarResolutionFailedError)throw new GapError('common_var_unresolved',409);throw error;}
  const rendered=renderMessageContent(text,{...context,deliveredAt:now});
  try{assertNoUnresolvedBroadcastVariables(rendered);}catch{throw new GapError('common_var_unresolved',409);}
  out.push({...message,text:rendered} as Message);
 }
 return out;
}

async function markLive(db:D1Database,id:string,variantKey:'A'|'B',friendIds:string[],state:'sent'|'failed'|'unknown',at:string){
 for(let i=0;i<friendIds.length;i+=500){
  await db.prepare("UPDATE broadcast_ab_live_recipients SET state=?,sent_at=CASE WHEN ?='sent' THEN ? ELSE NULL END,attempt_count=attempt_count+1 WHERE broadcast_id=? AND variant_key=? AND state='pending' AND friend_id IN (SELECT value FROM json_each(?))").bind(state,state,at,id,variantKey,JSON.stringify(friendIds.slice(i,i+500))).run();
 }
}

/** 通常の送信と同じ multicast（500人ずつ）で試しを送る。 */
export function createAbLiveTransmit(lineClient:{multicast:(to:string[],messages:Message[],units?:string[],retryKey?:string)=>Promise<unknown>}):AbLiveTransmit{
 return async input=>{
  for(let i=0;i<input.to.length;i+=500){
   const chunk=input.to.slice(i,i+500);
   const retryKey=await createBroadcastRetryKey(input.broadcastId,'ab-live',input.variantKey,input.retryKey,String(i/500),...chunk,JSON.stringify(input.messages));
   await lineClient.multicast(chunk,input.messages,undefined,retryKey);
  }
 };
}
