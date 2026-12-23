import {GapError} from '../../services/gap-common.js';
import {assertChanged,clearAssertions} from './booking-series.js';
import {enqueueEventWaitlistPromotion} from '../../services/event-waitlist.js';
import {cancelPendingRemindersFor,computeRemindersForBooking,insertRemindersForBooking} from '../../services/event-booking-reminders.js';
import {computeIdentityKey} from '../../lib/identity-key.js';
import {cancelByTrigger} from '../../services/reminder-trigger.js';
export interface MakeupRule{enabled:boolean;cutoffHours:number;validDays:number;monthlyCap:number;target:'same_kind'|'list';targetIds:string[]}
export function makeupRule(v:unknown):MakeupRule{
 const r=v as MakeupRule;if(!r||typeof r.enabled!=='boolean'||!Number.isInteger(r.cutoffHours)||r.cutoffHours<0||r.cutoffHours>168||!Number.isInteger(r.validDays)||r.validDays<1||r.validDays>366||!Number.isInteger(r.monthlyCap)||r.monthlyCap<1||r.monthlyCap>52||!['same_kind','list'].includes(r.target)||!Array.isArray(r.targetIds)||r.targetIds.length>100||r.targetIds.some(x=>typeof x!=='string')||(r.target==='list'&&!r.targetIds.length))throw new GapError('invalid_makeup_rule');return r;
}
export async function expireMakeup(db:D1Database,now=new Date()) {await db.prepare("UPDATE booking_makeup_credits SET status='expired',version=version+1 WHERE status='open' AND julianday(expires_at)<=julianday(?)").bind(now.toISOString()).run();}
interface AbsenceBooking {
 id:string;status:string;lock_version:number;absence_reported_at:string|null;slot_id:string;event_id:string;starts_at:string;makeup_rule_json:string;
 entitlement_id:string|null;consumed_at:string|null;returned_at:string|null;makeup_credit_id:string|null;previous_status:string|null;replacement_credit_id:string|null;
}
export async function absence(db:D1Database,a:string,friend:string,id:string,actor:string,grant?:boolean,reason?:string){
 const readBooking=()=>db.prepare(`SELECT b.*,s.starts_at,e.makeup_rule_json,u.entitlement_id,u.consumed_at,u.returned_at,u.makeup_credit_id,
  json_extract(t.before_json,'$.status') previous_status,
  COALESCE((SELECT id FROM booking_makeup_credits WHERE used_event_booking_id=b.id),json_extract(b.event_snapshot_json,'$.makeupCreditId')) replacement_credit_id
 FROM event_bookings b JOIN event_slots s ON s.id=b.slot_id JOIN events e ON e.id=b.event_id
 LEFT JOIN event_booking_entitlement_uses u ON u.event_booking_id=b.id
 LEFT JOIN event_booking_transition_runs t ON t.operation_key='event-transition:'||b.id||':'||b.lock_version
 WHERE b.id=? AND b.line_account_id=? AND b.friend_id=?`).bind(id,a,friend).first<AbsenceBooking>();
 const b=await readBooking();if(!b)throw new GapError('not_found',404);
 const now=new Date(),rule=makeupRule(JSON.parse(b.makeup_rule_json)),timely=Date.parse(b.starts_at)-now.getTime()>=rule.cutoffHours*3600000;
 const ineligible=b.status==='requested'?'booking_not_confirmed':b.entitlement_id&&b.returned_at?'entitlement_returned':b.entitlement_id&&!b.consumed_at?'entitlement_not_consumed':b.makeup_credit_id?'entitlement_already_exchanged':null;
 const finish=async()=>{
  await cancelPendingRemindersFor(db,id);
  await enqueueEventWaitlistPromotion(db,{lineAccountId:a,eventId:b.event_id,occurrenceId:b.slot_id,sourceKey:`absence:${id}`});
  const latest=await readBooking();if(!latest)throw new GapError('not_found',404);
  const replacement=latest.replacement_credit_id;
  const restored=replacement?await db.prepare('SELECT * FROM booking_makeup_credits WHERE id=? AND line_account_id=? AND friend_id=?').bind(replacement,a,friend).first<{status:string;used_event_booking_id:string|null}>():null;
  const makeupCredit=restored?.status==='open'?restored:await db.prepare('SELECT * FROM booking_makeup_credits WHERE source_event_booking_id=? AND line_account_id=?').bind(id,a).first();
  const currentRule=makeupRule(JSON.parse(latest.makeup_rule_json)),reportedAt=latest.absence_reported_at??now.toISOString();
  const monthly=await db.prepare(`SELECT COUNT(*) n FROM booking_makeup_credits WHERE line_account_id=? AND friend_id=?
   AND strftime('%Y-%m',created_at,'+9 hours')=strftime('%Y-%m',?,'+9 hours')`).bind(a,friend,reportedAt).first<{n:number}>();
  const originalStatus=latest.absence_reported_at?latest.previous_status:latest.status;
  const reasonIfNone=makeupCredit?null:replacement?(restored?.status==='expired'?'makeup_expired':restored?.status==='revoked'?'makeup_revoked':restored?.status==='used'&&restored.used_event_booking_id!==id?'makeup_already_used':restored?.status==='used'?'cutoff_passed':'makeup_not_available')
   :originalStatus==='requested'?'booking_not_confirmed':latest.returned_at?'entitlement_returned'
   :latest.entitlement_id&&!latest.consumed_at?'entitlement_not_consumed':latest.makeup_credit_id?'entitlement_already_exchanged'
   :!currentRule.enabled?'makeup_disabled':grant===false?'makeup_not_requested'
   :grant!==true&&Date.parse(latest.starts_at)-Date.parse(reportedAt)<currentRule.cutoffHours*3600000?'cutoff_passed'
   :(monthly?.n??0)>=currentRule.monthlyCap?'monthly_cap':'makeup_not_granted';
  return {eventBooking:{id,status:'absent'},makeupCredit,reasonIfNone};
 };
 if(b.absence_reported_at)return finish();
 if(!['confirmed','requested'].includes(b.status)||Date.parse(b.starts_at)<now.getTime())throw new GapError('absence_not_available',409);
 if(!b.replacement_credit_id&&!ineligible&&grant===true&&!timely&&(!reason?.trim()||reason.length>500))throw new GapError('reason_required');
 const award=b.status==='confirmed'&&!b.replacement_credit_id&&!ineligible&&rule.enabled&&(grant===undefined?timely:grant);
 const credit=crypto.randomUUID(),expires=new Date(Date.parse(b.starts_at)+rule.validDays*86400000).toISOString();
 await cancelByTrigger(db,{triggerType:'event',friendId:friend,sourceId:id,sourceEventId:id,lineAccountId:a,startsAtIso:b.starts_at,cancelReason:`absence:${id}`,failOnSendInFlight:true});
 // Keep legacy replacement provenance before 709 clears used_event_booking_id on restoration.
 // The status/version check and award share one batch so stale approval/cancellation reads cannot grant rights.
 const statements=[db.prepare(`UPDATE event_bookings SET confirmation_revision=confirmation_revision+1,status='cancelled',absence_reported_at=?,cancelled_at=?,cancelled_by=?,
 event_snapshot_json=CASE WHEN ? IS NOT NULL THEN json_set(COALESCE(event_snapshot_json,'{}'),'$.makeupCreditId',?) ELSE event_snapshot_json END
 WHERE id=? AND status=? AND lock_version=? AND absence_reported_at IS NULL`).bind(now.toISOString(),now.toISOString(),actor==='customer'?'friend':'admin',b.replacement_credit_id,b.replacement_credit_id,id,b.status,b.lock_version),assertChanged(db)];
 if(award){
  statements.push(db.prepare(`INSERT INTO booking_makeup_credits(id,line_account_id,friend_id,source_event_booking_id,source_event_id,expires_at,reason,granted_by,created_at,rule_snapshot_json)
   SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM event_booking_entitlement_uses WHERE event_booking_id=? AND (consumed_at IS NULL OR returned_at IS NOT NULL OR makeup_credit_id IS NOT NULL))
   AND (SELECT COUNT(*) FROM booking_makeup_credits WHERE line_account_id=? AND friend_id=? AND strftime('%Y-%m',created_at,'+9 hours')=strftime('%Y-%m',?,'+9 hours'))<?`)
   .bind(credit,a,friend,id,b.event_id,expires,reason??null,actor,now.toISOString(),JSON.stringify(rule),id,a,friend,now.toISOString(),rule.monthlyCap));
  statements.push(db.prepare("UPDATE booking_makeup_credits SET entitlement_id=(SELECT entitlement_id FROM event_booking_entitlement_uses WHERE event_booking_id=?) WHERE id=?").bind(id,credit),
   db.prepare(`UPDATE event_booking_entitlement_uses SET makeup_credit_id=? WHERE event_booking_id=? AND consumed_at IS NOT NULL AND returned_at IS NULL AND makeup_credit_id IS NULL
   AND EXISTS(SELECT 1 FROM booking_makeup_credits WHERE id=?)`).bind(credit,id,credit));
 }
 statements.push(clearAssertions(db));
 try{await db.batch(statements);}catch(e){
  if((await readBooking())?.absence_reported_at)return finish();
  if(/CHECK constraint failed: ok\s*=\s*1|makeup_entitlement_conflict/.test(String(e)))throw new GapError('absence_not_available',409);
  throw e;
 }
 return finish();
}
export async function makeupOptions(db:D1Database,a:string,f:string,id:string,from?:string){
 const credit=await db.prepare("SELECT * FROM booking_makeup_credits WHERE id=? AND line_account_id=? AND friend_id=? AND status='open' AND julianday(expires_at)>julianday('now')").bind(id,a,f).first<{expires_at:string;rule_snapshot_json:string;source_event_id:string}>();if(!credit)throw new GapError('credit_unavailable',409);
 const r=makeupRule(JSON.parse(credit.rule_snapshot_json)),ids=r.target==='same_kind'?[credit.source_event_id]:r.targetIds;
 const options=(await db.prepare(`SELECT s.id,s.event_id,s.starts_at,s.ends_at,s.capacity,e.name,e.requires_approval,e.entry_cutoff_hours_before,
  (SELECT COALESCE(SUM(party_size),0) FROM event_bookings WHERE slot_id=s.id AND status IN('confirmed','requested'))+(SELECT COALESCE(SUM(party_size),0) FROM event_waitlist WHERE slot_id=s.id AND status IN('offered','accepted')) occupied
 FROM event_slots s JOIN events e ON e.id=s.event_id WHERE s.event_id IN(SELECT value FROM json_each(?)) AND e.line_account_id=? AND e.is_published=1 AND e.deleted_at IS NULL AND (e.lifecycle_status IS NULL OR e.lifecycle_status='published') AND (e.visible_tag_id IS NULL OR EXISTS(SELECT 1 FROM friend_tags WHERE friend_id=? AND tag_id=e.visible_tag_id)) AND NOT EXISTS(SELECT 1 FROM json_each(e.questions_json) WHERE json_extract(value,'$.required')=1) AND s.is_active=1 AND s.deleted_at IS NULL AND julianday(s.starts_at)>julianday('now')+COALESCE(e.entry_cutoff_hours_before,0)/24.0 AND julianday(s.starts_at)<=julianday(?) AND (? IS NULL OR date(s.starts_at,'+9 hours')>=?) ORDER BY s.starts_at,s.id LIMIT 200`).bind(JSON.stringify(ids),a,f,credit.expires_at,from??null,from??null).all<{id:string;capacity:number|null;occupied:number}>()).results.filter(s=>s.capacity===null||s.capacity>s.occupied);
 return options;
}
export async function useMakeup(db:D1Database,a:string,f:string,id:string,slot:string,key:string){
 const c=await db.prepare('SELECT * FROM booking_makeup_credits WHERE id=? AND line_account_id=? AND friend_id=?').bind(id,a,f).first<{status:string;use_idempotency_key:string|null;use_request_json:string|null;used_event_booking_id:string|null;version:number}>();if(!c)throw new GapError('not_found',404);
 if(c.use_idempotency_key===key){if(c.use_request_json!==slot)throw new GapError('idempotency_conflict',409);return {bookingId:c.used_event_booking_id,replayed:true};}
 if(!(await makeupOptions(db,a,f,id)).some(x=>x.id===slot))throw new GapError('makeup_slot_unavailable',409);
 const friend=await db.prepare('SELECT id,user_id,picture_url FROM friends WHERE id=? AND line_account_id=? AND is_following=1').bind(f,a).first<{id:string;user_id:string|null;picture_url:string|null}>();if(!friend)throw new GapError('not_found',404);const identity=computeIdentityKey(friend),booking=crypto.randomUUID(),now=new Date().toISOString();
 const insert=db.prepare(`INSERT INTO event_bookings(id,line_account_id,event_id,slot_id,friend_id,status,requested_at,identity_key,event_version_id,event_snapshot_json,approval_expires_at)
 SELECT ?,?,e.id,s.id,?,CASE WHEN e.requires_approval=1 THEN 'requested' ELSE 'confirmed' END,?,?,e.current_published_version_id,json_object('eventName',e.name,'slotStartsAt',s.starts_at,'slotEndsAt',s.ends_at,'makeupCreditId',?),CASE WHEN e.requires_approval=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ',?,'+'||e.approval_deadline_hours||' hours') ELSE NULL END
 FROM event_slots s JOIN events e ON e.id=s.event_id WHERE s.id=? AND e.line_account_id=? AND e.is_published=1 AND e.deleted_at IS NULL AND (e.lifecycle_status IS NULL OR e.lifecycle_status='published') AND (e.visible_tag_id IS NULL OR EXISTS(SELECT 1 FROM friend_tags WHERE friend_id=? AND tag_id=e.visible_tag_id)) AND NOT EXISTS(SELECT 1 FROM json_each(e.questions_json) WHERE json_extract(value,'$.required')=1) AND s.is_active=1 AND s.deleted_at IS NULL AND julianday(s.starts_at)>julianday(?)+COALESCE(e.entry_cutoff_hours_before,0)/24.0
 AND (s.capacity IS NULL OR s.capacity>(SELECT COALESCE(SUM(party_size),0) FROM event_bookings WHERE slot_id=s.id AND status IN('confirmed','requested'))+(SELECT COALESCE(SUM(party_size),0) FROM event_waitlist WHERE slot_id=s.id AND status IN('offered','accepted')))
 AND (s.classroom_capacity IS NULL OR s.classroom_capacity>(SELECT COALESCE(SUM(party_size),0) FROM event_bookings WHERE slot_id=s.id AND participation_mode='classroom' AND status IN('confirmed','requested'))+(SELECT COALESCE(SUM(party_size),0) FROM event_waitlist WHERE slot_id=s.id AND participation_mode='classroom' AND status IN('offered','accepted')))
 AND NOT EXISTS(SELECT 1 FROM event_bookings WHERE slot_id=s.id AND identity_key=? AND status IN('confirmed','requested'))
 AND NOT EXISTS(SELECT 1 FROM event_waitlist WHERE slot_id=s.id AND identity_key=? AND status IN('waiting','offered','accepted'))
 AND (e.max_bookings_per_friend IS NULL OR e.max_bookings_per_friend>(SELECT COUNT(*) FROM event_bookings WHERE event_id=e.id AND identity_key=? AND status IN('confirmed','requested')))
 AND EXISTS(SELECT 1 FROM booking_makeup_credits cr WHERE cr.id=? AND cr.status='open' AND cr.version=? AND julianday(cr.expires_at)>=julianday(s.starts_at))`).bind(booking,a,f,now,identity,id,now,slot,a,f,now,identity,identity,identity,id,c.version);
 try{await db.batch([insert,assertChanged(db),db.prepare("UPDATE booking_makeup_credits SET status='used',used_event_booking_id=?,use_idempotency_key=?,use_request_json=?,version=version+1 WHERE id=? AND version=? AND status='open'").bind(booking,key,slot,id,c.version),assertChanged(db),clearAssertions(db)]);}catch(e){const replay=await db.prepare('SELECT used_event_booking_id,use_idempotency_key FROM booking_makeup_credits WHERE id=?').bind(id).first<{used_event_booking_id:string;use_idempotency_key:string}>();if(replay?.use_idempotency_key===key)return {bookingId:replay.used_event_booking_id,replayed:true};if(/CHECK constraint|UNIQUE constraint/.test(String(e)))throw new GapError('makeup_slot_unavailable',409);throw e;}
 const event=await db.prepare('SELECT s.starts_at,e.reminder_day_before_enabled,e.reminder_hours_before FROM event_slots s JOIN events e ON e.id=s.event_id WHERE s.id=?').bind(slot).first<{starts_at:string;reminder_day_before_enabled:number;reminder_hours_before:number|null}>();
 if(event)await insertRemindersForBooking(db,booking,computeRemindersForBooking({starts_at_utc:event.starts_at,reminder_day_before_enabled:event.reminder_day_before_enabled===1,reminder_hours_before:event.reminder_hours_before}));
 return {bookingId:booking,replayed:false};
}
