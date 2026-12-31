import {verifyRoutingToken} from '../forms/form-routing/index.js';
import {depositEstimate,cancellationCardRequired} from './booking-deposit.js';
import type {Context} from 'hono';
import type { Env } from '../../worker-env.js';
import type {SeriesInput,BookingRecurrence} from '@line-crm/shared';
import {getBookingAdminSettings,resolveBookingPaymentConfig,readHotelOmakaseSetting} from '@line-crm/db';
import {GapError,gapKey} from '../../services/gap-common.js';
import {getAvailability,getAccountTimeZone,tzDateStr,addDays} from '../../services/availability.js';
import {assignBookingStaff} from './booking-assignment.js';
import {bookingAddons,type BookingAddon} from './booking-addons.js';
import {menuAudience} from './booking-audience.js';
import {recurrenceDates,seriesInsert,clearAssertions} from './booking-series.js';
import {cancellationPolicy} from './booking-cancellation.js';
import {assertPassRequirement} from './booking-pass-plans.js';
import {entitlementUseStatement,validateEntitlementSelection} from './booking-entitlements.js';
export interface PartyInput {menuId:string;staffId?:string|null;addonIds?:string[];label?:string}
type PreparedMember=PartyInput&{addons:BookingAddon[];duration:number;buffer:number;version:number;price:number;meetingMode:string};
export async function partyInput(db:D1Database,a:string,f:string,value:unknown):Promise<PreparedMember[]>{
 if(!Array.isArray(value)||value.length<2||value.length>6)throw new GapError('invalid_members');
 const out:PreparedMember[]=[];
 for(const x of value){
 if(!x||typeof x!=='object'||typeof x.menuId!=='string'||x.staffId!=null&&typeof x.staffId!=='string'||x.label!==undefined&&(typeof x.label!=='string'||x.label.length>100))throw new GapError('invalid_members');
 const m=await db.prepare('SELECT duration_minutes,buffer_after_minutes,base_price,max_party_size,version,meeting_mode FROM menus WHERE id=? AND line_account_id=? AND is_active=1 AND deleted_at IS NULL AND addon_only=0').bind(x.menuId,a).first<{duration_minutes:number;buffer_after_minutes:number;base_price:number;max_party_size:number;version:number;meeting_mode:string}>();
 if(!m||m.max_party_size<value.length)throw new GapError('party_size_not_allowed');
 if(!(await menuAudience(db,a,x.menuId,f)).visible)throw new GapError('menu_not_available',403);
 const addons=await bookingAddons(db,a,x.menuId,x.addonIds,f);
 out.push({...x,addons,duration:m.duration_minutes+addons.reduce((n,r)=>n+r.duration_minutes,0),buffer:m.buffer_after_minutes,version:m.version,price:m.base_price+addons.reduce((n,r)=>n+r.base_price,0),meetingMode:m.meeting_mode});
 }
 return out;
}
/** 同じ枠を重複割当しないよう、公開前に各人の担当者と時間区間を確保する。 */
export async function previewParty(db:D1Database,a:string,members:PreparedMember[],startMode:unknown,from:string,to:string,env:Record<string,unknown>,options?:{nearestTo:number;maxTime:number;limit:number}){
 if(!['parallel','sequential'].includes(String(startMode))||![from,to].every(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x)))||from>to||Date.parse(to)-Date.parse(from)>31*86400000)throw new GapError('invalid_party_range');
 const tz=await getAccountTimeZone(db,a);
 const durationRows=options||startMode==='sequential'?(await db.prepare(`SELECT sm.staff_id,sm.menu_id,sm.override_duration_minutes FROM staff_menus sm JOIN staff s ON s.id=sm.staff_id WHERE s.line_account_id=? AND sm.is_offered=1 AND sm.menu_id IN (SELECT value FROM json_each(?))`).bind(a,JSON.stringify(members.map(m=>m.menuId))).all<{staff_id:string;menu_id:string;override_duration_minutes:number|null}>()).results:[];
 const durationMap=new Map(durationRows.map(row=>[JSON.stringify([row.staff_id,row.menu_id]),row.override_duration_minutes]));
 // 60 is the LCM of supported slot intervals (5, 10, 15, 30, 60).
 const offsets:number[][]=[[0]];
 if(startMode==='sequential')for(let i=1;i<members.length;i++){
  const previous=members[i-1],addons=previous.addons.reduce((n,r)=>n+r.duration_minutes,0),base=previous.duration-addons;
  const durations=[base,...durationRows.filter(r=>r.menu_id===previous.menuId).map(r=>r.override_duration_minutes??base)];
  offsets.push([...new Set(offsets[i-1].flatMap(offset=>durations.map(duration=>(offset+duration+addons+previous.buffer)%60)))]);
 }
 const availability=await Promise.all(members.map((m,i)=>getAvailability(db,{lineAccountId:a,menuId:m.menuId,staffId:m.staffId??undefined,from,to,minLeadTimeMinutes:60,now:new Date(),applyStoreRules:true,additionalDurationMinutes:m.addons.reduce((n,r)=>n+r.duration_minutes,0),...(startMode==='sequential'&&i>0?{internalSlotOffsetsMinutes:offsets[i]}:{}),forceCalendarRefresh:true,googleCredentials:{email:env.GOOGLE_SERVICE_ACCOUNT_EMAIL as string,privateKey:env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY as string}})));
 const hotelSetting=await readHotelOmakaseSetting(db,a);
 if(hotelSetting)for(const [i,result] of availability.entries())if(!members[i].staffId)result.by_staff=result.by_staff.filter(s=>s.staff_id!==hotelSetting.omakaseStaffId);
 const availableTimes=availability.map(result=>new Map(result.by_staff.map(staff=>[staff.staff_id,new Set(staff.slots.map(slot=>Date.parse(slot.startUtc!)))])));
 const hasSlot=(index:number,staffId:string,at:number)=>availableTimes[index].get(staffId)?.has(at)??false;
 const starts=[...new Set(availability[0].by_staff.flatMap(s=>s.slots.map(t=>t.startUtc!)))];
 if(options)starts.sort((x,y)=>Math.abs(Date.parse(x)-options.nearestTo)-Math.abs(Date.parse(y)-options.nearestTo)||Date.parse(x)-Date.parse(y));
 else starts.sort();
 const slots:Array<{startsAt:string;members:Array<{staffId:string;startsAt:string;endsAt:string}>}>=[];
 const assignments=new Map<string,Promise<string|null>>();
 const assign=async(at:string,candidates:string[])=>{
  if(!options)return assignBookingStaff(db,a,at,tz,candidates);
  const key=JSON.stringify([tzDateStr(tz,new Date(at)),candidates]);
  let selected=assignments.get(key);if(!selected){selected=assignBookingStaff(db,a,at,tz,candidates);assignments.set(key,selected);}return selected;
 };
 for(const start of starts){if(options&&(Date.parse(start)===options.nearestTo||Date.parse(start)>options.maxTime))continue;
 let eligibleFirst:Set<string>|undefined;let eligibleParallel:string[][]|undefined;
 if(startMode==='sequential'){
  const first=availability[0].by_staff.filter(s=>(!members[0].staffId||s.staff_id===members[0].staffId)&&hasSlot(0,s.staff_id,Date.parse(start)));
  eligibleFirst=new Set(first.filter(candidate=>{
   let cursor=Date.parse(start);
   return members.every((member,i)=>{
    const staff=member.staffId??candidate.staff_id;
    const slot=hasSlot(i,staff,cursor);
    if(!slot)return false;
    const addons=member.addons.reduce((n,r)=>n+r.duration_minutes,0);
    const duration=durationMap.get(JSON.stringify([staff,member.menuId]))??member.duration-addons;
    cursor+=(duration+addons+member.buffer)*60000;
    return true;
   });
  }).map(candidate=>candidate.staff_id));
  if(!eligibleFirst.size)continue;
 }
 if(startMode==='parallel'){
  const eligible=members.map((m,i)=>availability[i].by_staff.filter(s=>(!m.staffId||m.staffId===s.staff_id)&&hasSlot(i,s.staff_id,Date.parse(start))).map(s=>s.staff_id));
  const fits=(index:number,used:Set<string>):boolean=>index===eligible.length||eligible[index].some(id=>!used.has(id)&&fits(index+1,new Set([...used,id])));
  if(!fits(0,new Set()))continue;eligibleParallel=eligible;
 }
 const chosen:Array<{staffId:string;startsAt:string;endsAt:string}>=[];let cursor=start;
 for(const [i,m]of members.entries()){
 const at=startMode==='sequential'?cursor:start;
 let candidates=availability[i].by_staff.filter(s=>(i!==0||!eligibleFirst||eligibleFirst.has(s.staff_id))&&hasSlot(i,s.staff_id,Date.parse(at))&&(!chosen.some(x=>x.staffId===s.staff_id&&Date.parse(x.startsAt)<Date.parse(at)+(m.duration+m.buffer)*60000&&Date.parse(x.endsAt)>Date.parse(at)))) .map(s=>s.staff_id);
 if(eligibleParallel){const available=eligibleParallel;const fitsRest=(index:number,used:Set<string>):boolean=>index===available.length||available[index].some(id=>!used.has(id)&&fitsRest(index+1,new Set([...used,id])));candidates=candidates.filter(id=>fitsRest(i+1,new Set([...chosen.map(x=>x.staffId),id])));}
 const forced=m.staffId??(startMode==='sequential'?chosen[0]?.staffId:undefined);
 const staff=forced?(candidates.includes(forced)?forced:null):await assign(at,candidates);
 if(!staff)break;
 const specific=options?{duration:durationMap.get(JSON.stringify([staff,m.menuId]))??m.duration-m.addons.reduce((n,r)=>n+r.duration_minutes,0)}:await db.prepare('SELECT COALESCE(override_duration_minutes,?) duration FROM staff_menus WHERE staff_id=? AND menu_id=? AND is_offered=1').bind(m.duration-m.addons.reduce((n,r)=>n+r.duration_minutes,0),staff,m.menuId).first<{duration:number}>();
 const duration=(specific?.duration??(m.duration-m.addons.reduce((n,r)=>n+r.duration_minutes,0)))+m.addons.reduce((n,r)=>n+r.duration_minutes,0);
 const end=new Date(Date.parse(at)+(duration+m.buffer)*60000).toISOString();chosen.push({staffId:staff,startsAt:at,endsAt:end});cursor=end;
 }
 if(chosen.length===members.length){slots.push({startsAt:start,members:chosen});if(options&&slots.length>=options.limit)break;}
 }
 return {slots,timeZone:tz};
}
export async function createBulkBooking(c:Context<Env>,a:string,f:string,b:Record<string,unknown>,admin=false){
 const db=c.env.DB,key=gapKey(c),party=b.members!==undefined;
 if(party&&b.recurrence!==undefined)throw new GapError('cannot_combine_party_and_recurrence');
 if(b.party_size!==undefined&&b.party_size!==1)throw new GapError('unsupported_party_size');
 if(typeof b.starts_at!=='string'||!Number.isFinite(Date.parse(b.starts_at))||Date.parse(b.starts_at)<Date.now())throw new GapError('invalid_starts_at');
 if(!await db.prepare('SELECT id FROM friends WHERE id=? AND line_account_id=? AND is_following=1').bind(f,a).first())throw new GapError('cannot_book',403);
 if(b.payment_method!==undefined&&b.entitlement_id)throw new GapError('choose_entitlement_or_payment');
 if(b.waitlist_id!==undefined)throw new GapError('bulk_waitlist_not_available',409);
 const routingToken=b.routingToken??b.routing_token;
 if(routingToken!==undefined){
  const targets=party?(Array.isArray(b.members)?b.members:[]):[{menuId:b.menu_id,staffId:b.staff_id}];
  for(const member of targets){if(!member||typeof member.menuId!=='string')throw new GapError('invalid_members');
   const claim=await verifyRoutingToken(db,a,f,routingToken,member.menuId,member.staffId||undefined);
   if(claim.target.staffId){if(party)member.staffId=claim.target.staffId;else b.staff_id=claim.target.staffId;}
  }
 }
 const actor=admin?c.get('staff').id:`customer:${f}`,request=JSON.stringify(b),table=party?'booking_groups':'booking_series';
 const lookup=()=>party?db.prepare('SELECT id,request_json FROM booking_groups WHERE line_account_id=? AND friend_id=? AND idempotency_key=?').bind(a,f,key).first<{id:string;request_json:string}>():db.prepare('SELECT id,request_json FROM booking_series WHERE line_account_id=? AND created_by=? AND idempotency_key=?').bind(a,actor,key).first<{id:string;request_json:string}>();
 const response=async(id:string,replayed=false)=>{const rows=(await db.prepare(`SELECT id,menu_id,staff_id,starts_at,ends_at,status,price_at_booking FROM bookings WHERE ${party?'group_id':'series_id'}=? AND line_account_id=? ORDER BY ${party?'group_index':'series_index'}`).bind(id,a).all<Record<string,unknown>>()).results;return c.json({success:true,data:{...(party?{groupId:id}:{seriesId:id}),bookings:rows,total:rows.reduce((n,r)=>n+Number(r.price_at_booking),0),replayed,notificationsAvailable:false}},201);};
 const old=await lookup();if(old){if(old.request_json!==request)throw new GapError('idempotency_conflict',409);return response(old.id,true);}
 const tz=await getAccountTimeZone(db,a),policy=await cancellationPolicy(db,a),settings=await getBookingAdminSettings(db,a),id=crypto.randomUUID();
 let members:PreparedMember[],planned:Array<{member:PreparedMember;staffId:string;startsAt:string;index:number}>;
 const partyConflict=async()=>{
  const requested=Date.parse(String(b.starts_at)),end=requested+14*86400000;
  const from=tzDateStr(tz,new Date(requested));let to=tzDateStr(tz,new Date(end));
  const window=await db.prepare(`SELECT MIN(COALESCE(m.booking_window_days,s.booking_window_days)) days
   FROM menus m LEFT JOIN booking_settings s ON s.line_account_id=m.line_account_id
   WHERE m.line_account_id=? AND m.id IN (SELECT value FROM json_each(?))`).bind(a,JSON.stringify(members.map(m=>m.menuId))).first<{days:number|null}>();
  if(window?.days!=null){to=[to,addDays(tzDateStr(tz,new Date()),window.days)].sort()[0];}
  const slots=to<from?[]:(await previewParty(db,a,members,b.startMode??'parallel',from,to,c.env,{nearestTo:requested,maxTime:end,limit:3})).slots;
  const alternatives=slots.map(slot=>slot.startsAt).filter(time=>Date.parse(time)!==requested&&Date.parse(time)<=end)
   .sort((x,y)=>Math.abs(Date.parse(x)-requested)-Math.abs(Date.parse(y)-requested)||Date.parse(x)-Date.parse(y)).slice(0,3);
  const payload={success:false,error:'group_conflict',alternatives};
  return c.json(payload,409);
 };
 if(party){
 members=await partyInput(db,a,f,b.members);const preview=await previewParty(db,a,members,b.startMode??'parallel',tzDateStr(tz,new Date(b.starts_at)),tzDateStr(tz,new Date(b.starts_at)),c.env);
 const slot=preview.slots.find(s=>Date.parse(s.startsAt)===Date.parse(String(b.starts_at)));if(!slot)return partyConflict();
 planned=slot.members.map((s,i)=>({...s,member:members[i],index:i}));
 }else{
 if(typeof b.menu_id!=='string')throw new GapError('menu_required');
 const menu=await db.prepare('SELECT * FROM menus WHERE id=? AND line_account_id=? AND is_active=1 AND deleted_at IS NULL').bind(b.menu_id,a).first<{customer_recurring_enabled:number;recurring_freqs_json:string;recurring_max_count:number;duration_minutes:number;buffer_after_minutes:number;base_price:number;version:number;meeting_mode:string}>();
 const rule=b.recurrence as BookingRecurrence;if(!menu||!rule||!menu.customer_recurring_enabled||!JSON.parse(menu.recurring_freqs_json).includes(rule.freq))throw new GapError('recurring_not_allowed');
 const dates=recurrenceDates(b.starts_at,rule,tz);if(dates.length>Math.min(12,menu.recurring_max_count))throw new GapError('invalid_count');
 if(!(await menuAudience(db,a,b.menu_id,f)).visible)throw new GapError('menu_not_available',403);
 const addons=await bookingAddons(db,a,b.menu_id,b.addonIds,f);
 const member:PreparedMember={menuId:b.menu_id,staffId:typeof b.staff_id==='string'?b.staff_id:null,addons,duration:menu.duration_minutes+addons.reduce((n,r)=>n+r.duration_minutes,0),buffer:menu.buffer_after_minutes,price:menu.base_price,version:menu.version,meetingMode:menu.meeting_mode};members=[member];
 const av=await getAvailability(db,{lineAccountId:a,menuId:member.menuId,staffId:member.staffId??undefined,from:tzDateStr(tz,new Date(dates[0])),to:tzDateStr(tz,new Date(dates.at(-1)!)),minLeadTimeMinutes:60,now:new Date(),applyStoreRules:true,additionalDurationMinutes:addons.reduce((n,r)=>n+r.duration_minutes,0),forceCalendarRefresh:true,googleCredentials:{email:c.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,privateKey:c.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY}});
 planned=[];for(const [index,start]of dates.entries()){
 const choice=Array.isArray(b.choices)?b.choices.find((x:{index:number})=>x.index===index):null;if(choice?.action==='skip')continue;
 const at=choice?.alternativeStartsAt??start;if(typeof at!=='string'||!Number.isFinite(Date.parse(at)))throw new GapError('invalid_choices');
 const candidates=av.by_staff.filter(s=>s.slots.some(t=>Date.parse(t.startUtc!)===Date.parse(at))).map(s=>s.staff_id),staff=member.staffId?(candidates.includes(member.staffId)?member.staffId:null):await assignBookingStaff(db,a,at,tz,candidates);
 if(!staff)throw new GapError('series_conflict',409);planned.push({member,staffId:staff,startsAt:at,index});
 }
 }
 if(!planned.length)throw new GapError('no_occurrences');
 // 決済や同伴者の取消料を黙って省略しないよう、対応する事業者アダプターがない処理は進めない。
 for(const [i,p]of planned.entries()){
 if(routingToken!==undefined){const claim=await verifyRoutingToken(db,a,f,routingToken,p.member.menuId,p.staffId);if(claim.target.meetingMode&&claim.target.meetingMode!==p.member.meetingMode)throw new GapError('routing_token_invalid');}
 const deposit=await depositEstimate(db,a,p.member.menuId,p.member.price,p.startsAt,party?members.length:1,tz);
 if(deposit.amount>0&&!(i===0&&b.entitlement_id))throw new GapError('deposit_collection_not_available',409);
 await assertPassRequirement(db,a,p.member.menuId,i===0?b.entitlement_id:undefined);
 const pay=await resolveBookingPaymentConfig(db,a,p.member.menuId);if(pay.mode==='online'&&!(i===0&&b.entitlement_id))throw new GapError('bulk_online_payment_not_available',409);
 if(policy.enabled&&!(i===0&&b.entitlement_id)){if(b.policyAccepted!==true||b.policyVersion!==policy.version)throw new GapError('policy_acceptance_required');if(await cancellationCardRequired(db,a,f))throw new GapError('bulk_cancellation_card_not_available',409);}
 if(p.member.meetingMode!=='in_person')throw new GapError('bulk_online_meeting_not_available',409);
 }
 const status=admin||settings?.approvalMode==='automatic'?'confirmed':'requested';
 const ops:D1PreparedStatement[]=[party?db.prepare('INSERT INTO booking_groups(id,line_account_id,friend_id,start_mode,created_at,idempotency_key,request_json) VALUES(?,?,?,?,?,?,?)').bind(id,a,f,b.startMode??'parallel',new Date().toISOString(),key,request):db.prepare("INSERT INTO booking_series(id,line_account_id,friend_id,menu_id,staff_policy,rule_json,created_by,created_at,idempotency_key,request_json) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(id,a,f,b.menu_id,b.staff_id?'same':'auto',JSON.stringify(b.recurrence),actor,new Date().toISOString(),key,request)];
 for(const [i,p]of planned.entries()){
 const bookingId=crypto.randomUUID(),extra=p.member.addons.reduce((n,r)=>n+r.base_price,0);
 ops.push(...await seriesInsert(db,a,f,p.member.menuId,p.staffId,p.startsAt,bookingId,party?null:id,p.index,actor,{status,groupId:party?id:undefined,label:p.member.label,addonDuration:p.member.addons.reduce((n,r)=>n+r.duration_minutes,0),extraPrice:extra,policy}));
 for(const addon of p.member.addons)ops.push(db.prepare('INSERT INTO booking_addons(booking_id,addon_menu_id,duration_min,price_at_booking) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM menus WHERE id=? AND version=? AND is_active=1 AND deleted_at IS NULL)').bind(bookingId,addon.id,addon.duration_minutes,addon.base_price,addon.id,addon.version));
 if(i===0&&typeof b.entitlement_id==='string'){await validateEntitlementSelection(db,a,f,p.member.menuId,b.entitlement_id,p.startsAt);ops.push(entitlementUseStatement(db,bookingId,b.entitlement_id,p.startsAt,tz));}
 }
 ops.push(clearAssertions(db));try{await db.batch(ops);}catch(e){const saved=await lookup();if(saved){if(saved.request_json!==request)throw new GapError('idempotency_conflict',409);return response(saved.id,true);}if(/entitlement_/.test(String(e)))throw new GapError('entitlement_unavailable',409);if(/constraint|conflict/.test(String(e))){if(party)return partyConflict();throw new GapError('series_conflict',409);}throw e;}
 return response(id);
}
