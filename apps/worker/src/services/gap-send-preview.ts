import { effectiveBroadcastSender } from './broadcast-sender.js';
import type { Broadcast } from '@line-crm/db';
import { broadcastAudienceCounts } from './broadcast-audience-counts.js';
export { broadcastAudienceCounts, sendAudienceCounts } from './broadcast-audience-counts.js';


import { getBroadcastApprovalThreshold } from '../features/broadcasts/broadcast-approval/index.js';

export async function broadcastSendPreview(db: D1Database, broadcast: Broadcast) {
  const counts = await broadcastAudienceCounts(db, broadcast);
  return {...counts,purpose:'marketing' as const,scheduledAt:broadcast.scheduled_at??null,quietHoursShiftTo:await broadcastQuietHoursShift(db,broadcast.line_account_id!,broadcast.scheduled_at??new Date().toISOString()),
    needsApproval:(counts.deliveryLimit?.candidateCount??counts.recipients)>=await getBroadcastApprovalThreshold(db,broadcast),
    firstText:broadcast.message_content.slice(0,200),sender:await effectiveBroadcastSender(db,broadcast),expectedVersion:broadcast.lock_version??1,
    stoppable:!!counts.deliveryLimit||broadcast.target_type!=='all'};
}

/** 最初の版の一斉配信は宣伝。21〜8時は店舗の次の8時へ送る。 */
export async function broadcastQuietHoursShift(db:D1Database,accountId:string,at=new Date().toISOString()):Promise<string|null> {
 const row=await db.prepare('SELECT timezone FROM booking_settings WHERE line_account_id=?').bind(accountId).first<{timezone:string}>();
 const tz=row?.timezone??'Asia/Tokyo',ms=Date.parse(at);
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(ms).map(p=>[p.type,p.value]));
 if(+p.hour>=8&&+p.hour<21)return null;
 const desired=Date.UTC(+p.year,+p.month-1,+p.day+(+p.hour>=21?1:0),8);let guess=desired;
 for(let i=0;i<4;i++){const v=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(guess).map(p=>[p.type,p.value]));guess+=desired-Date.UTC(+v.year,+v.month-1,+v.day,+v.hour,+v.minute,+v.second);}
 return new Date(guess).toISOString();
}
