import { logger } from '@line-crm/shared/server';
import { restaurantSeatCapacity } from './restaurant-seat-capacity.js';
import { readInventorySchedule, inventoryWindowOccupancy } from './restaurant-inventory-schedule.js';
import { tzDateStr } from './availability.js';
import { sendAutomaticBookingLine } from '../features/booking/booking-automatic-line/index.js';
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
type Members = (db:D1Database,storeId:string,date:string)=>Promise<Member[]>;
/** 保存枠には一切書かない。営業時間の区間と既存の未終了区間だけを回収する。 */
export async function reconcileInventoryWindowNotices(db:D1Database,storeId:string,timezone:string,threshold:number,notify:boolean,channels:string[],members:Members,generation:number|null) {
 await db.prepare("UPDATE rt_inventory_window_tasks SET status='withdrawn',generation=generation+1 WHERE store_id=? AND status<>'withdrawn' AND julianday(ends_at)<=julianday('now')").bind(storeId).run();
 if(!notify||!channels.length){await db.prepare("UPDATE rt_inventory_window_tasks SET status='withdrawn',generation=generation+1 WHERE store_id=? AND status<>'withdrawn'").bind(storeId).run();return true;}
 const fence=generation;
 const dates=new Set<string>();
 const ranges=(await db.prepare(`SELECT starts_at,ends_at FROM rt_reservations WHERE store_id=? AND julianday(ends_at)>julianday('now') AND status NOT IN('cancelled','no_show','rejected')
 UNION ALL SELECT starts_at,ends_at FROM rt_inventory_window_tasks WHERE store_id=? AND julianday(ends_at)>julianday('now')
 UNION ALL SELECT json_extract(p.value,'$.startsAt'),json_extract(p.value,'$.endsAt') FROM rt_closures c,json_each(c.periods_json) p WHERE c.store_id=? AND archived_at IS NULL AND julianday(json_extract(p.value,'$.endsAt'))>julianday('now')`).bind(storeId,storeId,storeId).all<{starts_at:string;ends_at:string}>()).results;
 const today=tzDateStr(timezone,new Date());
 for(const r of ranges){const first=tzDateStr(timezone,new Date(r.starts_at)),last=tzDateStr(timezone,new Date(Date.parse(r.ends_at)-1));for(let d=Date.parse(first);d<=Date.parse(last);d+=86400000){const date=new Date(d).toISOString().slice(0,10);if(date>=today)dates.add(date);}}
 for(const date of dates){
  
  const from=new Date(Date.parse(date)-2*86400000).toISOString(),to=new Date(Date.parse(date)+3*86400000).toISOString();
  const capacity=await restaurantSeatCapacity(db,storeId,from,to);
  const scheduleSnapshot=(await db.prepare(scheduleSnapshotSql).bind(storeId).first<{snapshot:string}>())!.snapshot;
  if(JSON.parse(scheduleSnapshot).timezone!==timezone || capacity.state.inventoryRule?.threshold!==threshold)throw new Error('RESTAURANT_CAPACITY_CHANGED');
  const scheduleGuard=db.prepare(`SELECT json(CASE WHEN (${scheduleSnapshotSql})=? THEN '{}' ELSE 'RESTAURANT_CAPACITY_CHANGED' END)`).bind(storeId,scheduleSnapshot);
  const schedule=await readInventorySchedule(db,storeId,timezone,date);
  const saved=(await db.prepare('SELECT id,starts_at,slot_minutes FROM rt_inventory_slots WHERE store_id=?').bind(storeId).all<{id:string;starts_at:string;slot_minutes:number}>()).results;
  const previous=(await db.prepare('SELECT window_key,starts_at,ends_at FROM rt_inventory_window_tasks WHERE store_id=?').bind(storeId).all<{window_key:string;starts_at:string;ends_at:string}>()).results;
  const windows=schedule.windows.flatMap(w=>{
   // 実枠に覆われる部分を除く。後から実枠ができても、既存の通知区間の所有は変えない。
   if(previous.some(p=>p.starts_at===w.startsAt&&p.ends_at===w.endsAt))return [w];
   let parts=[w];for(const s of saved){const a=Date.parse(s.starts_at),b=a+s.slot_minutes*60000;parts=parts.flatMap(p=>{const x=Date.parse(p.startsAt),y=Date.parse(p.endsAt);if(a>=y||b<=x)return[p];return [...(x<a?[{...p,endsAt:new Date(a).toISOString()}]:[]),...(b<y?[{...p,startsAt:new Date(b).toISOString()}]:[])];});}return parts;
  });
  const keys=windows.map(w=>`inventory:${Date.parse(w.startsAt)}:${Date.parse(w.endsAt)}`);
  const rows=windows.flatMap((w,i)=>channels.map(channel=>({id:'window:'+crypto.randomUUID(),key:keys[i],start:w.startsAt,end:w.endsAt,channel,remaining:inventoryWindowOccupancy(capacity.state,w.startsAt,w.endsAt).freeSeats})));
  const recipients=notify&&channels.length?await members(db,storeId,date):[];
  const close=JSON.stringify(notify?rows.filter(r=>r.remaining<=threshold):[]);
  const reopen=JSON.stringify(rows.filter(r=>r.remaining>threshold));
  const deliveries=JSON.stringify(rows.flatMap(r=>recipients.map(m=>({id:crypto.randomUUID(),key:r.key,channel:r.channel,member:m.id,retry:crypto.randomUUID()}))));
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
  statements.push(db.prepare(`UPDATE rt_inventory_window_tasks SET status='withdrawn',generation=generation+1,updated_at=datetime('now') WHERE store_id=? AND substr(starts_at,1,10) BETWEEN date(?,'-1 day') AND date(?,'+1 day')
   AND status<>'withdrawn' AND (julianday(ends_at)<=julianday('now') OR window_key NOT IN(SELECT value FROM json_each(?)) OR channel NOT IN(SELECT value FROM json_each(?)) OR ?=0)`)
   .bind(storeId,date,date,JSON.stringify([...keys,...previous.filter(p=>tzDateStr(timezone,new Date(p.starts_at))!==date).map(p=>p.window_key)]),JSON.stringify(channels),Number(notify)));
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
 const rows=(await db.prepare(`SELECT o.id,o.retry_key,o.membership_id,t.id task_id,t.generation,t.status,t.channel,t.starts_at,t.ends_at,t.store_id,s.name,s.timezone,s.line_account_id,m.line_uid
 FROM rt_inventory_window_outbox o JOIN rt_inventory_window_tasks t ON t.id=o.task_id JOIN rt_stores s ON s.id=t.store_id JOIN rt_memberships m ON m.id=o.membership_id
 JOIN rt_inventory_rules r ON r.store_id=t.store_id WHERE o.generation=t.generation AND o.sent_at IS NULL AND t.status IN('close','reopen') AND r.notify=1 AND m.status='active'
 AND NOT EXISTS(SELECT 1 FROM rt_inventory_rule_queue q WHERE q.store_id=t.store_id) AND julianday(t.ends_at)>julianday('now') AND (o.lease_until IS NULL OR julianday(o.lease_until)<=julianday('now')) AND (? IS NULL OR t.store_id=?)
 AND (t.status<>'reopen' OR COALESCE((SELECT notify_reopen FROM rt_close_notification_settings WHERE store_id=t.store_id),1)=1)
 AND NOT EXISTS(SELECT 1 FROM account_settings a WHERE a.line_account_id=s.line_account_id AND a.key='restaurant_close_opened:'||t.id AND a.value=CAST(t.generation AS TEXT) AND t.status='reopen') LIMIT 100`).bind(storeId??null,storeId??null).all<{id:string;retry_key:string;membership_id:string;task_id:string;generation:number;status:string;channel:string;starts_at:string;ends_at:string;store_id:string;name:string;timezone:string;line_account_id:string;line_uid:string|null}>()).results;
 for(const r of rows){if(!r.line_uid||!(await members(db,r.store_id,tzDateStr(r.timezone,new Date(r.starts_at)))).some(m=>m.id===r.membership_id))continue;
  const token=crypto.randomUUID();const claimed=await db.prepare(`UPDATE rt_inventory_window_outbox SET lease_token=?,lease_until=datetime('now','+5 minutes') WHERE id=? AND sent_at IS NULL AND (lease_until IS NULL OR julianday(lease_until)<=julianday('now')) AND EXISTS(SELECT 1 FROM rt_inventory_window_tasks WHERE id=? AND generation=? AND status=?)`).bind(token,r.id,r.task_id,r.generation,r.status).run();if(!claimed.meta.changes)continue;
  try{const sent=await sendAutomaticBookingLine(env,{accountId:r.line_account_id,to:r.line_uid,text:`${r.name} ${r.starts_at}〜${r.ends_at}：${r.channel}の受付を${r.status==='reopen'?'もう開けてよい状態です。':'閉じてください。'}`,retryKey:r.retry_key,featureId:'restaurant_test'});if(sent)await db.prepare("UPDATE rt_inventory_window_outbox SET sent_at=datetime('now') WHERE id=? AND lease_token=?").bind(r.id,token).run();}catch{logger.error('restaurant_inventory_window.send_failed'); /* 同じキーで回収する。顧客本文や宛先はログへ出さない。 */}
 }
}
