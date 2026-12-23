import { readCloseNotificationSettings } from './restaurant-close-settings.js';
type Member={id:string;line_uid:string|null};
/** 日ごとに照会を増やさず、担当シフトをまとめて引く。送信直前には1日だけ読み直す。 */
export async function restaurantResponsibleMembersByDates(db:D1Database,storeId:string,dates:string[]):Promise<Map<string,Member[]>> {
 const result=new Map(dates.map(date=>[date,[] as Member[]]));if(!dates.length)return result;
 const settings=await readCloseNotificationSettings(db,storeId);
 if(settings.recipientMode==='responsible'){
 const rows=(await db.prepare(`SELECT d.value work_date,m.id,m.line_uid FROM rt_memberships m JOIN rt_stores st ON st.organization_id=m.organization_id CROSS JOIN json_each(?) d
 WHERE st.id=? AND m.status='active' AND (m.store_id IS NULL OR m.store_id=st.id)
 AND (EXISTS(SELECT 1 FROM staff s JOIN staff_shifts sh ON sh.staff_id=s.id
 WHERE s.staff_member_id=m.staff_id AND s.line_account_id=st.line_account_id AND s.is_active=1 AND s.deleted_at IS NULL AND sh.work_date=d.value AND sh.is_responsible=1)
 OR (m.role='store_manager' AND NOT EXISTS(SELECT 1 FROM rt_memberships dm JOIN staff ds ON ds.staff_member_id=dm.staff_id
 JOIN staff_shifts dsh ON dsh.staff_id=ds.id WHERE dm.organization_id=st.organization_id AND (dm.store_id IS NULL OR dm.store_id=st.id)
 AND dm.status='active' AND ds.line_account_id=st.line_account_id AND ds.is_active=1 AND ds.deleted_at IS NULL AND dsh.work_date=d.value AND dsh.is_responsible=1))) ORDER BY d.value,m.id`)
 .bind(JSON.stringify(dates),storeId).all<Member&{work_date:string}>()).results;
 for(const {work_date,...member} of rows)result.get(work_date)!.push(member);
 }else{
 const rows=(await db.prepare(`SELECT m.id,m.line_uid FROM rt_memberships m JOIN rt_stores s ON s.organization_id=m.organization_id
 WHERE s.id=? AND m.status='active' AND (m.store_id IS NULL OR m.store_id=s.id)
 AND ((?='manager' AND m.role='store_manager') OR (?='selected' AND m.id IN (SELECT value FROM json_each(?)))) ORDER BY m.id`)
 .bind(storeId,settings.recipientMode,settings.recipientMode,JSON.stringify(settings.membershipIds)).all<Member>()).results;
 for(const date of dates)result.set(date,rows);
 }
 return result;
}
export async function restaurantResponsibleMembers(db:D1Database,storeId:string,date:string){return (await restaurantResponsibleMembersByDates(db,storeId,[date])).get(date)??[];}
