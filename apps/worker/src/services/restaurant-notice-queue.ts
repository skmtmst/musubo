export const restaurantMailLeaseToken=(previous:string|null|undefined)=>(previous && !previous.startsWith('mail:')?'legacy-line:':'mail:')+crypto.randomUUID();
/** Unavailable mail recipients keep their admin notice without monopolizing the bounded sweep. */
export function restaurantStaffMailCandidateSql(kind: 'inventory'|'direct'|'closure'|'window'='inventory') {
 return `(o.lease_token IS NULL OR o.lease_token NOT LIKE 'legacy-line:%' OR NOT EXISTS(SELECT 1 FROM notifications n WHERE n.id='restaurant-notice:${kind}:'||o.task_id||':'||o.generation)) AND NOT EXISTS(SELECT 1 FROM outbound_send_requests terminal WHERE terminal.channel='email' AND terminal.line_account_id=s.line_account_id AND terminal.status='unknown' AND terminal.resource_id='restaurant-staff:restaurant-notice:${kind}:'||o.task_id||':'||o.generation||':'||o.membership_id) AND NOT EXISTS(SELECT 1 FROM outbound_send_requests terminal WHERE terminal.channel='email' AND terminal.line_account_id=s.line_account_id AND terminal.status='in_progress' AND terminal.resource_id='restaurant-staff:restaurant-notice:${kind}:'||o.task_id||':'||o.generation||':'||o.membership_id) AND NOT EXISTS(SELECT 1 FROM outbound_send_requests terminal WHERE terminal.channel='email' AND terminal.line_account_id=s.line_account_id AND terminal.status='failed' AND terminal.resource_id='restaurant-staff:restaurant-notice:${kind}:'||o.task_id||':'||o.generation||':'||o.membership_id AND terminal.attempt_count>=4) AND (NOT EXISTS(SELECT 1 FROM notifications n WHERE n.id='restaurant-notice:${kind}:'||o.task_id||':'||o.generation)
 OR EXISTS(SELECT 1 FROM staff_members sm JOIN line_accounts la ON la.id=s.line_account_id
 WHERE sm.id=m.staff_id AND sm.is_active=1 AND la.is_active=1
 AND COALESCE(sm.tenant_id,'default')=COALESCE(la.tenant_id,'default')
 AND (COALESCE(sm.account_scope,'all')='all' OR sm.assigned_line_account_id=la.id OR EXISTS(SELECT 1 FROM staff_account_scopes scopes WHERE scopes.staff_id=sm.id AND scopes.line_account_id=la.id))
 AND sm.email IS NOT NULL AND trim(sm.email)<>'' AND sm.email_verified_at IS NOT NULL
 AND COALESCE(json_extract(CASE WHEN json_valid(sm.notification_preferences) THEN sm.notification_preferences ELSE '{}' END,'$.operator.email'),1)<>0))`;
}
import {logger} from '@line-crm/shared/server';
import {noticeQueueOrderSql} from './notice-queue-cursor.js';
/** 日付・担当の最終確認は送信直前にも行う。未連携と所属違いは候補上限の前で除く。 */
export function restaurantNoticeReadySql(ruleAlias:string,kind:'inventory'|'direct'|'closure'='inventory'){
 return `o.sent_at IS NULL AND o.generation=t.generation AND t.status IN('close','reopen')
 AND ${restaurantStaffMailCandidateSql(kind)} AND m.status='active' AND s.status='active' AND s.line_account_id IS NOT NULL
 AND m.organization_id=s.organization_id AND (m.store_id IS NULL OR m.store_id=s.id)
 AND COALESCE(${ruleAlias}.notify,1)=1
 AND (t.status<>'reopen' OR COALESCE((SELECT notify_reopen FROM rt_close_notification_settings WHERE store_id=t.store_id),1)=1)
 AND NOT EXISTS(SELECT 1 FROM account_settings ack WHERE ack.line_account_id=s.line_account_id AND ack.key='restaurant_close_opened:'||t.id AND ack.value=CAST(t.generation AS TEXT) AND t.status='reopen')
 AND (o.lease_until IS NULL OR datetime(o.lease_until)<=datetime('now'))`;
}
/** 予約単位の案内と、同じ時間・媒体の満席案内を重複させない。店候補と送信候補で共用する。 */
export function restaurantDirectNoticeUncoveredSql(windowsAvailable:boolean){
 // SQLiteが送信済みの履歴まで区間の照合をしないよう、未送信のoutboxを確認してから実行する。
 return `CASE WHEN o.sent_at IS NULL AND o.generation=t.generation THEN (${windowsAvailable?`NOT EXISTS(SELECT 1 FROM rt_inventory_window_tasks w WHERE w.store_id=t.store_id AND w.channel=t.channel AND w.reason='full' AND w.status IN('close','done') AND julianday(w.starts_at)<=julianday(t.starts_at) AND julianday(w.ends_at)>julianday(t.starts_at)) AND `:''}
 NOT EXISTS(SELECT 1 FROM rt_channel_close_tasks ct JOIN rt_inventory_slots ci ON ci.id=ct.slot_id WHERE ct.store_id=t.store_id AND ct.channel=t.channel AND ct.reason='full' AND ct.status IN('close','done') AND julianday(ci.starts_at)<=julianday(t.starts_at) AND julianday(ci.starts_at,'+'||ci.slot_minutes||' minutes')>julianday(t.starts_at))) ELSE 0 END`;
}
export function restaurantNoticeOrderSql(scoped:boolean){return scoped?'ORDER BY o.lease_until,o.id':noticeQueueOrderSql('t.store_id','o.lease_until','o.id');}
/** 送信済みにはしない。担当の変更は理由をログへ残し、既存の借りの期限後にもう一度確認する。 */
export async function deferRestaurantNotices(db:D1Database,kind:'inventory'|'direct'|'closure',ids:string[]){
 if(!ids.length)return;
 const table={inventory:'rt_inventory_notification_outbox',direct:'rt_reservation_close_outbox',closure:'rt_closure_close_outbox'}[kind];
 const result=await db.prepare(`UPDATE ${table} SET lease_until=datetime('now','+5 minutes'),lease_token=(CASE WHEN lease_token IS NOT NULL AND lease_token NOT LIKE 'mail:%' THEN 'legacy-line:' ELSE 'mail:' END)||?
 WHERE id IN(SELECT value FROM json_each(?)) AND sent_at IS NULL AND (lease_until IS NULL OR datetime(lease_until)<=datetime('now'))`).bind(crypto.randomUUID(),JSON.stringify(ids)).run();
 if(result.meta.changes)logger.warn(kind==='inventory'?'restaurant_notice.inventory.recipient_unavailable_deferred':kind==='direct'?'restaurant_notice.direct.recipient_unavailable_deferred':'restaurant_notice.closure.recipient_unavailable_deferred',{count:result.meta.changes});
}
