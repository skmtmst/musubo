import { restaurantMailLeaseToken } from './restaurant-notice-queue.js';
import { restaurantStaffMailCandidateSql } from './restaurant-notice-queue.js';
import { hasRestaurantInventoryWindowTables } from '@line-crm/db';
import { utcCalendarDate } from '@line-crm/shared';
import { validateRestaurantOpeningHours } from './restaurant-inventory.js';
import { primaryGoogleConnection } from './google-connection-primary.js';
import { connectedGoogleProfile,googleOpeningDay } from './restaurant-google-hours-source.js';
import { restaurantRequestD1 } from './restaurant-request-d1.js';
import { logger } from '@line-crm/shared/server';
import { restaurantSeatCapacity } from './restaurant-seat-capacity.js';
import { scheduledInventoryWindows, inventoryWindowOccupancy } from './restaurant-inventory-schedule.js';
import { restaurantCivilTime } from './restaurant-booking.js';
import { tzDateStr } from './availability.js';
import { sendRestaurantStaffNotice } from './restaurant-staff-notice-mail.js';
import type { Env } from '../worker-env.js';

// 営業時間・Googleの写しは在庫の読取とは別の表なので、通知保存にも同じ取引の照合を置く。
const scheduleSnapshotSql = `WITH scope AS(SELECT ? store_id) SELECT json_object(
 'hours',(SELECT hours_json FROM rt_opening_hours_settings h,scope s WHERE h.store_id=s.store_id),
 'timezone',(SELECT timezone FROM rt_stores t,scope s WHERE t.id=s.store_id),
 'primary',(SELECT a.value FROM account_settings a JOIN rt_stores t ON t.line_account_id=a.line_account_id,scope s WHERE t.id=s.store_id AND a.key='sns.google.primary_connection'),
 'google',json((SELECT json_group_array(json_array(id,status,location_name,sort_order,connected_at)) FROM (SELECT c.* FROM rt_google_connections c,scope s WHERE c.store_id=s.store_id ORDER BY c.id))),
 'profiles',json((SELECT json_group_array(json_array(connection_id,location_name,profile_json)) FROM (SELECT g.* FROM rt_google_profiles g,scope s WHERE g.store_id=s.store_id ORDER BY g.rowid)))
 ) AS snapshot`;
type Member = {id:string;line_uid:string|null};
type MembersByDates=(db:D1Database,storeId:string,dates:string[])=>Promise<Map<string,Member[]>>;
type Members = (db:D1Database,storeId:string,date:string)=>Promise<Member[]>;
/** 保存枠には一切書かない。営業時間の区間と既存の未終了区間だけを回収する。 */
export async function reconcileInventoryWindowNotices(db:D1Database,storeId:string,timezone:string,threshold:number,notify:boolean,channels:string[],members:MembersByDates,generation:number|null,reservationId:string|null=null,narrow=false) {
 await db.prepare("UPDATE rt_inventory_window_tasks SET status='withdrawn',generation=generation+1 WHERE store_id=? AND status IN('close','done','reopen') AND julianday(ends_at)<=julianday('now')").bind(storeId).run();
 if(!notify||!channels.length){
  // 読取後に再び有効になった設定を、遅れた処理から失効させない。
  await db.prepare(`UPDATE rt_inventory_window_tasks AS t SET status='withdrawn',generation=generation+1 WHERE store_id=? AND status<>'withdrawn'
   AND (NOT EXISTS(SELECT 1 FROM rt_inventory_rules r WHERE r.store_id=t.store_id AND r.notify=1)
    OR NOT EXISTS(SELECT 1 FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id WHERE l.store_id=t.store_id AND m.code=t.channel AND l.close_on_booking=1 AND m.accepts_reservations=1))`).bind(storeId).run();return true;
 }
 const fence=generation;
 const today=tzDateStr(timezone,new Date()),dates=new Set<string>();
 const addRange=(start:string,end:string)=>{for(let d=Date.parse(tzDateStr(timezone,new Date(start))),last=Date.parse(tzDateStr(timezone,new Date(Date.parse(end)-1)));d<=last;d+=86400000){const day=utcCalendarDate(new Date(d));if(day>=today)dates.add(day);}};
 if(reservationId){
  const ranges=(await db.prepare(`SELECT starts_at,ends_at FROM rt_reservations WHERE id=? AND store_id=?
   UNION ALL SELECT json_extract(payload_json,'$.startsAt'),json_extract(payload_json,'$.endsAt') FROM (SELECT payload_json FROM rt_reservation_events WHERE reservation_id=? AND store_id=? ORDER BY reservation_version DESC LIMIT 2)`)
   .bind(reservationId,storeId,reservationId,storeId).all<{starts_at:string;ends_at:string}>()).results;
  for(const r of ranges)if(r.starts_at&&r.ends_at)addRange(r.starts_at,r.ends_at);
 }
 if(!narrow){
  // 設定変更は近い7日・予約のある90日・すでに出した未終了作業だけを対象にする。
  for(let i=0;i<7;i++)dates.add(utcCalendarDate(new Date(Date.parse(today)+i*86400000)));
  const pending=(await db.prepare(`SELECT starts_at,ends_at FROM rt_inventory_window_tasks WHERE store_id=? AND status IN('close','done','reopen') AND starts_at>=?`).bind(storeId,new Date(Date.parse(today)-86400000).toISOString()).all<{starts_at:string;ends_at:string}>()).results;
  for(const r of pending)addRange(r.starts_at,r.ends_at);
  // 未処理の古い設定キューも、遠い日の予約1件を落とさない。
  const booked=(await db.prepare(`SELECT starts_at,ends_at FROM rt_reservations WHERE store_id=? AND julianday(starts_at)>=julianday(?) AND julianday(starts_at)<julianday(?) AND status NOT IN('cancelled','no_show','rejected')`).bind(storeId,new Date(Date.parse(today)-86400000).toISOString(),new Date(Date.parse(today)+91*86400000).toISOString()).all<{starts_at:string;ends_at:string}>()).results;
  for(const r of booked)addRange(r.starts_at,r.ends_at);
 }
 const scheduleSnapshot=(await db.prepare(scheduleSnapshotSql).bind(storeId).first<{snapshot:string}>())!.snapshot;
 if(JSON.parse(scheduleSnapshot).timezone!==timezone)return false;
 const sorted=[...dates].sort();if(!sorted.length)return true;
 const capacity=await restaurantSeatCapacity(db,storeId,restaurantCivilTime(sorted[0],0,timezone),restaurantCivilTime(sorted.at(-1)!,1440,timezone));
 const scheduleDb=restaurantRequestD1(db);
 const [opening,connection]=await Promise.all([scheduleDb.prepare('SELECT hours_json FROM rt_opening_hours_settings WHERE store_id=?').bind(storeId).first<{hours_json:string}>(),primaryGoogleConnection(scheduleDb,storeId)]);
 const week=opening?validateRestaurantOpeningHours(JSON.parse(opening.hours_json)):null;
 const profile=connection?await connectedGoogleProfile(scheduleDb,storeId,connection.id):null;
 const periodsFor=(day:string)=>profile?googleOpeningDay(profile,day):week?.find(d=>d.weekday===new Date(day).getUTCDay())?.periods;
 const low=utcCalendarDate(new Date(Date.parse(restaurantCivilTime(sorted[0],0,timezone))-86400000)),high=utcCalendarDate(new Date(Date.parse(restaurantCivilTime(sorted.at(-1)!,1440,timezone))+86400000));
 const savedAll=(await db.prepare('SELECT id,starts_at,slot_minutes FROM rt_inventory_slots WHERE store_id=? AND starts_at>=? AND starts_at<?').bind(storeId,low,high).all<{id:string;starts_at:string;slot_minutes:number}>()).results;
 const previousAll=(await db.prepare(`SELECT window_key,starts_at,ends_at,channel,status,reason,remaining_seats,generation,id FROM rt_inventory_window_tasks WHERE store_id=? AND status IN('close','done','reopen','withdrawn') AND starts_at>=? AND starts_at<?`).bind(storeId,low,high).all<{id:string;window_key:string;starts_at:string;ends_at:string;channel:string;status:string;reason:string;remaining_seats:number;generation:number}>()).results;
 const outboxAll=previousAll.length?(await db.prepare(`SELECT o.task_id,o.generation,o.membership_id FROM rt_inventory_window_outbox o JOIN rt_inventory_window_tasks t ON t.id=o.task_id WHERE t.store_id=? AND t.starts_at>=? AND t.starts_at<? AND o.generation=t.generation AND t.status IN('close','reopen')`).bind(storeId,low,high).all<{task_id:string;generation:number;membership_id:string}>()).results:[];

 const previousByDate=new Map<string,typeof previousAll>();
 for(const row of previousAll){const date=tzDateStr(timezone,new Date(row.starts_at));const group=previousByDate.get(date)??[];group.push(row);previousByDate.set(date,group);}
 const recipientsByDate=await members(scheduleDb,storeId,[...dates]);
 for(const date of dates){
  const from=restaurantCivilTime(date,0,timezone),to=restaurantCivilTime(date,1440,timezone);
  if(capacity.state.inventoryRule?.threshold!==threshold)return false;
  const scheduleGuard=db.prepare(`SELECT json(CASE WHEN (${scheduleSnapshotSql})=? THEN '{}' ELSE 'RESTAURANT_CAPACITY_CHANGED' END)`).bind(storeId,scheduleSnapshot);
  const schedule={windows:week&&(!connection||profile)&&periodsFor(date)!==null?scheduledInventoryWindows(date,timezone,periodsFor).filter(w=>w.date===date&&!capacity.state.closures.some(c=>!c.tableIds.length&&c.periods.some(p=>Date.parse(p.startsAt)<=Date.parse(w.startsAt)&&Date.parse(p.endsAt)>=Date.parse(w.endsAt)))):[]};
  const saved=savedAll.filter(r=>Date.parse(r.starts_at)<Date.parse(to)&&Date.parse(r.starts_at)+r.slot_minutes*60000>Date.parse(from));
  const previous=previousByDate.get(date)??[];
  const windows=schedule.windows.filter(w=>Date.parse(w.endsAt)>Date.now()).flatMap(w=>{
   // 実枠に覆われる部分を除く。後から実枠ができても、既存の通知区間の所有は変えない。
   if(previous.some(p=>p.starts_at===w.startsAt&&p.ends_at===w.endsAt))return [w];
   let parts=[w];for(const s of saved){const a=Date.parse(s.starts_at),b=a+s.slot_minutes*60000;parts=parts.flatMap(p=>{const x=Date.parse(p.startsAt),y=Date.parse(p.endsAt);if(a>=y||b<=x)return[p];return [...(x<a?[{...p,endsAt:new Date(a).toISOString()}]:[]),...(b<y?[{...p,startsAt:new Date(b).toISOString()}]:[])];});}return parts;
  }).filter(w=>Date.parse(w.endsAt)>Date.now());
  const keys=windows.map(w=>`inventory:${Date.parse(w.startsAt)}:${Date.parse(w.endsAt)}`);
  const rows=windows.flatMap((w,i)=>channels.map(channel=>({id:'window:'+crypto.randomUUID(),key:keys[i],start:w.startsAt,end:w.endsAt,channel,remaining:inventoryWindowOccupancy(capacity.state,w.startsAt,w.endsAt).freeSeats})));
  const recipients=recipientsByDate.get(date)??[];
  const existing=new Map(previous.map(p=>[p.window_key+'|'+p.channel,p]));
  const close=JSON.stringify(rows.filter(r=>{const p=existing.get(r.key+'|'+r.channel);return r.remaining<=threshold&&(!p||!['close','done'].includes(p.status)||p.reason!==(r.remaining===0?'full':'limited')||p.remaining_seats!==r.remaining);}));
  const reopen=JSON.stringify(rows.filter(r=>r.remaining>threshold&&['close','done'].includes(existing.get(r.key+'|'+r.channel)?.status??'')));
  const sent=outboxAll;
  const deliveries=JSON.stringify(rows.flatMap(r=>{const p=existing.get(r.key+'|'+r.channel);const closing=r.remaining<=threshold;const state=closing?(!p||p.status==='reopen'||p.status==='withdrawn'||p.reason!==(r.remaining===0?'full':'limited')?'close':p.status):(p&&['close','done','reopen'].includes(p.status)?'reopen':'none');if(!['close','reopen'].includes(state))return[];const gen=p?p.generation+Number((closing&&(p.status==='reopen'||p.status==='withdrawn'||p.reason!==(r.remaining===0?'full':'limited')))||(!closing&&p.status!=='reopen')):1;return recipients.filter(m=>!p||!sent.some(o=>o.task_id===p.id&&o.generation===gen&&o.membership_id===m.id)).map(m=>({id:crypto.randomUUID(),key:r.key,channel:r.channel,member:m.id,retry:crypto.randomUUID()}));}));
  const retired=previous.filter(p=>p.status!=='withdrawn'&&(!keys.includes(p.window_key)||!channels.includes(p.channel)||Date.parse(p.ends_at)<=Date.now())).map(p=>p.id);
  if(close==='[]'&&reopen==='[]'&&deliveries==='[]'&&!retired.length)continue;
  // 時間帯×媒体の数によらず、日ごとにまとめて保存する。
  const statements:D1PreparedStatement[]=[
   db.prepare(`INSERT INTO rt_inventory_window_tasks(id,store_id,window_key,starts_at,ends_at,channel,status,reason,remaining_seats)
    SELECT json_extract(value,'$.id'),?,json_extract(value,'$.key'),json_extract(value,'$.start'),json_extract(value,'$.end'),json_extract(value,'$.channel'),'close',
     CASE WHEN json_extract(value,'$.remaining')<=0 THEN 'full' ELSE 'limited' END,json_extract(value,'$.remaining') FROM json_each(?) WHERE 1
    ON CONFLICT(store_id,channel,window_key) DO UPDATE SET generation=generation+CASE WHEN status IN('reopen','withdrawn') OR reason<>excluded.reason THEN 1 ELSE 0 END,
     status=CASE WHEN status IN('reopen','withdrawn') OR reason<>excluded.reason THEN 'close' ELSE status END,reason=excluded.reason,remaining_seats=excluded.remaining_seats,updated_at=datetime('now')`).bind(storeId,close),
   db.prepare(`UPDATE rt_inventory_window_tasks AS t SET status='reopen',generation=generation+1,updated_at=datetime('now'),
     remaining_seats=json_extract(j.value,'$.remaining') FROM json_each(?) j WHERE t.store_id=? AND t.window_key=json_extract(j.value,'$.key') AND t.channel=json_extract(j.value,'$.channel') AND t.status IN('close','done')`).bind(reopen,storeId),
   db.prepare(`INSERT OR IGNORE INTO rt_inventory_window_outbox(id,task_id,generation,membership_id,retry_key)
    SELECT json_extract(j.value,'$.id'),t.id,t.generation,json_extract(j.value,'$.member'),json_extract(j.value,'$.retry') FROM json_each(?) j JOIN rt_inventory_window_tasks t
    ON t.store_id=? AND t.window_key=json_extract(j.value,'$.key') AND t.channel=json_extract(j.value,'$.channel') WHERE t.status IN('close','reopen')`).bind(deliveries,storeId),
  ];
  if(retired.length)statements.push(db.prepare(`UPDATE rt_inventory_window_tasks SET status='withdrawn',generation=generation+1,updated_at=datetime('now') WHERE id IN(SELECT value FROM json_each(?)) AND status<>'withdrawn'`).bind(JSON.stringify(retired)));
  // 書き始める前に最新状態を検査し、その区間の全作業とoutboxを原子的に保存する。
  try{await capacity.commit([scheduleGuard,db.prepare("SELECT json(CASE WHEN (SELECT generation FROM rt_inventory_rule_queue WHERE store_id=?) IS ? THEN '{}' ELSE 'RESTAURANT_CAPACITY_CHANGED' END)").bind(storeId,fence),...statements]);}catch(error){
   const latest=(await db.prepare('SELECT generation FROM rt_inventory_rule_queue WHERE store_id=?').bind(storeId).first<{generation:number}>())?.generation??null;
   const hours=(await db.prepare(scheduleSnapshotSql).bind(storeId).first<{snapshot:string}>())?.snapshot;
   if(latest!==fence||hours!==scheduleSnapshot)return false;
   throw error;
  }
 }
 return true;
}

export async function dispatchInventoryWindowNotices(env:Env['Bindings'],db:D1Database,members:Members,storeId?:string){
 if(!await hasRestaurantInventoryWindowTables(db))return;
 // 未連携は記録を保持したまま候補から除く。連携後は同じキーで期限内だけ回収する。
 await db.batch([db.prepare(`UPDATE rt_inventory_window_outbox SET failure_reason='email_unavailable'
  WHERE sent_at IS NULL AND expired_at IS NULL AND COALESCE(failure_reason,'')<>'email_unavailable'
  AND membership_id IN(SELECT id FROM rt_memberships WHERE staff_id IS NULL OR NOT EXISTS(SELECT 1 FROM staff_members sm WHERE sm.id=rt_memberships.staff_id AND sm.email IS NOT NULL AND sm.email_verified_at IS NOT NULL))`),
 db.prepare(`UPDATE rt_inventory_window_outbox SET expired_at=datetime('now'),failure_reason='window_expired'
  WHERE sent_at IS NULL AND expired_at IS NULL AND task_id IN(SELECT id FROM rt_inventory_window_tasks WHERE julianday(ends_at)<=julianday('now'))`)]);
 const rows=(await db.prepare(`SELECT o.id,o.retry_key,o.lease_token AS previous_lease_token,o.membership_id,t.id task_id,t.generation,t.status,t.channel,t.starts_at,t.ends_at,t.store_id,s.name,s.timezone,s.line_account_id,m.line_uid
 FROM rt_inventory_window_outbox o JOIN rt_inventory_window_tasks t ON t.id=o.task_id JOIN rt_stores s ON s.id=t.store_id JOIN rt_memberships m ON m.id=o.membership_id
 JOIN rt_inventory_rules r ON r.store_id=t.store_id WHERE o.generation=t.generation AND o.sent_at IS NULL AND o.expired_at IS NULL AND ${restaurantStaffMailCandidateSql('window')} AND t.status IN('close','reopen') AND r.notify=1 AND m.status='active' AND s.status='active' AND s.line_account_id IS NOT NULL AND EXISTS(SELECT 1 FROM rt_store_media_links l JOIN rt_media med ON med.id=l.media_id WHERE l.store_id=t.store_id AND med.code=t.channel AND l.close_on_booking=1 AND med.accepts_reservations=1)
 AND NOT EXISTS(SELECT 1 FROM rt_inventory_rule_queue q WHERE q.store_id=t.store_id) AND julianday(t.ends_at)>julianday('now') AND (o.lease_until IS NULL OR julianday(o.lease_until)<=julianday('now')) AND (? IS NULL OR t.store_id=?)
 AND (t.status<>'reopen' OR COALESCE((SELECT notify_reopen FROM rt_close_notification_settings WHERE store_id=t.store_id),1)=1)
 AND NOT EXISTS(SELECT 1 FROM account_settings a WHERE a.line_account_id=s.line_account_id AND a.key='restaurant_close_opened:'||t.id AND a.value=CAST(t.generation AS TEXT) AND t.status='reopen') ORDER BY ROW_NUMBER() OVER(PARTITION BY t.store_id ORDER BY COALESCE(o.last_attempt_at,o.created_at),o.id),COALESCE(o.last_attempt_at,o.created_at),t.store_id,o.id LIMIT 100`).bind(storeId??null,storeId??null).all<{id:string;retry_key:string;previous_lease_token:string|null;membership_id:string;task_id:string;generation:number;status:string;channel:string;starts_at:string;ends_at:string;store_id:string;name:string;timezone:string;line_account_id:string;line_uid:string|null}>()).results;
 for(const r of rows){
  if(!(await members(db,r.store_id,tzDateStr(r.timezone,new Date(r.starts_at)))).some(m=>m.id===r.membership_id)){
   await db.prepare("UPDATE rt_inventory_window_outbox SET expired_at=datetime('now'),failure_reason='recipient_changed' WHERE id=? AND sent_at IS NULL AND expired_at IS NULL").bind(r.id).run();continue;
  }
  const token=restaurantMailLeaseToken(r.previous_lease_token);const claimed=await db.prepare(`UPDATE rt_inventory_window_outbox SET lease_token=?,lease_until=datetime('now','+5 minutes'),last_attempt_at=datetime('now'),attempts=attempts+1,failure_reason=NULL WHERE id=? AND sent_at IS NULL AND expired_at IS NULL AND (lease_until IS NULL OR julianday(lease_until)<=julianday('now')) AND EXISTS(SELECT 1 FROM rt_inventory_window_tasks t JOIN rt_inventory_rules r ON r.store_id=t.store_id JOIN rt_stores s ON s.id=t.store_id JOIN rt_memberships m ON m.id=rt_inventory_window_outbox.membership_id
 WHERE t.id=? AND t.generation=? AND t.status=? AND r.notify=1 AND s.status='active' AND s.line_account_id=? AND m.status='active' AND m.id=? AND julianday(t.ends_at)>julianday('now')
 AND NOT EXISTS(SELECT 1 FROM rt_inventory_rule_queue q WHERE q.store_id=t.store_id)
 AND EXISTS(SELECT 1 FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id WHERE l.store_id=t.store_id AND m.code=t.channel AND l.close_on_booking=1 AND m.accepts_reservations=1))`).bind(token,r.id,r.task_id,r.generation,r.status,r.line_account_id,r.membership_id).run();if(!claimed.meta.changes)continue;
  try{const sent=await sendRestaurantStaffNotice(env,{accountId:r.line_account_id,storeId:r.store_id,membershipId:r.membership_id,noticeId:`restaurant-notice:window:${r.task_id}:${r.generation}`,text:`${r.name} ${new Intl.DateTimeFormat('ja-JP',{timeZone:r.timezone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(r.starts_at))}〜${new Intl.DateTimeFormat('ja-JP',{timeZone:r.timezone,hour:'2-digit',minute:'2-digit'}).format(new Date(r.ends_at))}：${r.channel}の受付を${r.status==='reopen'?'もう開けてよい状態です。':'閉じてください。'}`,retryKey:r.retry_key,previousLeaseToken:r.previous_lease_token});if(sent)await db.prepare("UPDATE rt_inventory_window_outbox SET sent_at=datetime('now'),failure_reason=NULL WHERE id=? AND lease_token=?").bind(r.id,token).run();else await db.prepare("UPDATE rt_inventory_window_outbox SET failure_reason=CASE WHEN EXISTS(SELECT 1 FROM rt_memberships em JOIN staff_members sm ON sm.id=em.staff_id WHERE em.id=rt_inventory_window_outbox.membership_id AND sm.email IS NOT NULL AND sm.email_verified_at IS NOT NULL) THEN 'delivery_unavailable' ELSE 'email_unavailable' END WHERE id=? AND lease_token=?").bind(r.id,token).run();}catch{await db.prepare("UPDATE rt_inventory_window_outbox SET failure_reason='delivery_error' WHERE id=? AND lease_token=?").bind(r.id,token).run();logger.error('restaurant_inventory_window.send_failed'); /* 同じキーで回収する。顧客本文や宛先はログへ出さない。 */}
 }
}

/** 終了から90日たった作業を有限件だけ片付け、子の送信記録も同じ取引で消す。 */
export async function purgeExpiredInventoryWindowNotices(db:D1Database,now=new Date()):Promise<number>{
 if(!await hasRestaurantInventoryWindowTables(db))return 0;
 if(!Number.isFinite(now.getTime()))throw new Error('invalid_retention_clock');
 const cutoff=new Date(now.getTime()-90*86400000).toISOString();
 const expired=`SELECT t.id FROM rt_inventory_window_tasks t WHERE t.ends_at<?
  AND NOT EXISTS(SELECT 1 FROM rt_inventory_window_outbox o WHERE o.task_id=t.id AND julianday(o.lease_until)>julianday(?))
  ORDER BY t.ends_at,t.id LIMIT 100`;
 const results=await db.batch([
  db.prepare(`DELETE FROM rt_inventory_window_outbox WHERE task_id IN(${expired})`).bind(cutoff,now.toISOString()),
  db.prepare(`DELETE FROM rt_inventory_window_tasks WHERE id IN(${expired})`).bind(cutoff,now.toISOString()),
 ]);
 return results[1].meta.changes;
}
