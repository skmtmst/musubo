import {GapError} from '../../../services/gap-common.js';
import {actorFence,eligibleFriend,fence,friendFence,requireMakeupActor,requireMakeupTest,type MakeupActor,type MakeupTestEnv} from './access.js';
import {makeupRule} from './rules.js';
import {commitManual,expiryOf,history,reasonOf,replay,type Credit} from './manual-common.js';
import {assertChanged,clearAssertions} from '../booking-series.js';
// Only confirmed absences and no-shows can supply the source of a manual credit.
const eligibleSource=`(b.status='no_show' OR (b.status='cancelled' AND b.absence_reported_at IS NOT NULL AND EXISTS(SELECT 1 FROM event_booking_transition_runs t WHERE t.operation_key='event-transition:'||b.id||':'||b.lock_version AND json_extract(t.before_json,'$.status')='confirmed')))`;
export async function grantMakeup(db:D1Database,env:MakeupTestEnv,a:string,actor:MakeupActor,key:string,body:Record<string,unknown>){
 requireMakeupTest(env);await requireMakeupActor(db,a,actor);
 const reason=reasonOf(body),expires=await expiryOf(db,body.expiresAt);
 if(typeof body.friendId!=='string'||!body.friendId)throw new GapError('friend_id_required');
 if(body.overrideMonthlyCap!==undefined&&typeof body.overrideMonthlyCap!=='boolean')throw new GapError('invalid_monthly_override');
 const override=body.overrideMonthlyCap===true;if(override)await requireMakeupActor(db,a,actor,true);
 if(!await db.prepare('SELECT id FROM friends WHERE id=? AND line_account_id=?').bind(body.friendId,a).first())throw new GapError('not_found',404);
 if(!await db.prepare(eligibleFriend).bind(body.friendId,a).first())throw new GapError('makeup_conflict',409);
 let event=body.sourceEventId,booking:string|null=null;
 if(body.sourceEventBookingId!==undefined){
  if(typeof body.sourceEventBookingId!=='string')throw new GapError('invalid_source_booking');
  const b=await db.prepare(`SELECT b.event_id,CASE WHEN ${eligibleSource} THEN 1 ELSE 0 END source_eligible FROM event_bookings b WHERE b.id=? AND b.line_account_id=? AND b.friend_id=?`).bind(body.sourceEventBookingId,a,body.friendId).first<{event_id:string;source_eligible:number}>();
  if(!b)throw new GapError('not_found',404);
  if(b.source_eligible!==1)throw new GapError('source_not_absent',409);
  if(event!==undefined&&event!==b.event_id)throw new GapError('invalid_source_event');
  event=b.event_id;booking=body.sourceEventBookingId;
 }
 if(typeof event!=='string'||!event)throw new GapError('source_event_required');
 const source=await db.prepare('SELECT makeup_rule_json,version FROM events WHERE id=? AND line_account_id=? AND deleted_at IS NULL').bind(event,a).first<{makeup_rule_json:string;version:number}>();
 if(!source)throw new GapError('not_found',404);
 const rule=makeupRule(JSON.parse(source.makeup_rule_json));if(!rule.enabled)throw new GapError('makeup_disabled',409);
 const request=JSON.stringify({kind:'grant',friendId:body.friendId,sourceEventId:event,sourceEventBookingId:booking,expiresAt:expires,reason,overrideMonthlyCap:override});
 const previous=await replay(db,a,key,request,actor.id);if(previous)return previous;
 if(Date.parse(expires)<=Date.now())throw new GapError('invalid_makeup_expiry');
 const id=crypto.randomUUID(),now=new Date().toISOString();
 const credit={id,line_account_id:a,friend_id:body.friendId,source_event_booking_id:booking,source_event_id:event,entitlement_id:null,expires_at:expires,status:'open',used_event_booking_id:null,reason,granted_by:actor.id,version:1,created_at:now,rule_snapshot_json:JSON.stringify(rule),use_idempotency_key:null,use_request_json:null,manual_test_mode:1} satisfies Credit;
 const receipt=history(db,a,crypto.randomUUID(),id,body.friendId,'grant',key,request,null,reason,actor.id,null,credit);
 const statements=[actorFence(db,a,actor,override),friendFence(db,a,body.friendId),
  fence(db,'EXISTS(SELECT 1 FROM events WHERE id=? AND line_account_id=? AND version=? AND makeup_rule_json=? AND deleted_at IS NULL)',[event,a,source.version,source.makeup_rule_json])];
 if(booking)statements.push(fence(db,`EXISTS(SELECT 1 FROM event_bookings b WHERE b.id=? AND b.line_account_id=? AND b.friend_id=? AND b.event_id=? AND ${eligibleSource})`,[booking,a,body.friendId,event]));
 if(!override)statements.push(fence(db,`(SELECT COUNT(*) FROM booking_makeup_credits WHERE line_account_id=? AND friend_id=? AND status<>'revoked' AND strftime('%Y-%m',created_at,'+9 hours')=strftime('%Y-%m',?,'+9 hours'))<?`,[a,body.friendId,now,rule.monthlyCap]));
 statements.push(db.prepare(`INSERT INTO booking_makeup_credits(id,line_account_id,friend_id,source_event_booking_id,source_event_id,entitlement_id,expires_at,reason,granted_by,created_at,rule_snapshot_json,manual_test_mode)
 VALUES(?,?,?,?,?,(SELECT entitlement_id FROM event_booking_entitlement_uses WHERE event_booking_id=?),?,?,?,?,?,1)`).bind(id,a,body.friendId,booking,event,booking,expires,reason,actor.id,now,JSON.stringify(rule)),assertChanged(db));
 // 821 fences returned/unconsumed uses; linking in this batch also blocks subsequent ticket returns.
 if(booking)statements.push(db.prepare(`UPDATE event_booking_entitlement_uses SET makeup_credit_id=? WHERE event_booking_id=? AND consumed_at IS NOT NULL AND returned_at IS NULL AND makeup_credit_id IS NULL`).bind(id,booking));
 // Read the actual row into the receipt so entitlement provenance is included.
 statements.push(db.prepare(`INSERT INTO booking_makeup_operations(id,line_account_id,credit_id,credit_id_history,friend_id,kind,request_key,request_json,expected_version,reason,actor_id,before_json,after_json,created_at)
 SELECT ?,?,?,?,?,'grant',?,?,NULL,?,?,NULL,json_set(?,'$.credit.entitlement_id',entitlement_id),? FROM booking_makeup_credits WHERE id=?`).bind(receipt.data.operationId,a,id,id,body.friendId,key,request,reason,actor.id,JSON.stringify(receipt.data),now,id),assertChanged(db),clearAssertions(db));
 const concurrent=await commitManual(db,a,key,request,actor.id,statements);return concurrent??(await replay(db,a,key,request,actor.id))!;
}
