import type { Env } from '../worker-env.js';
import { activeTenantLineAccountSql, isOperationCapabilityStopped } from '@line-crm/db';
import { dbFor } from './db-router.js';
import { featureJobCanRun } from './feature-enforcement.js';
import { sendOperationEmail } from './operation-notifications.js';
import { sendRecordedNotification, NotificationDeliveryBlocked } from './recorded-notification-send.js';
import { createBroadcastRetryKey } from '../features/broadcasts/broadcast-retry-key/index.js';
import { isMailNotSent } from './mail-not-sent.js';

/** The task remains in the admin screen even when email is unavailable. Never use the shop LINE. */
export async function sendRestaurantStaffNotice(env: Env['Bindings'], input: {
  accountId: string; storeId: string; membershipId: string; text: string; retryKey: string; previousLeaseToken?: string | null; noticeId: string;
}): Promise<boolean> {
  const db = dbFor(env, input.accountId);
  const member = await db.prepare(`SELECT sm.email,sm.email_verified_at,sm.notification_preferences,sm.is_active,
    CASE WHEN COALESCE(sm.tenant_id,'default')=COALESCE(la.tenant_id,'default') AND (COALESCE(sm.account_scope,'all')='all' OR sm.assigned_line_account_id=la.id OR EXISTS(SELECT 1 FROM staff_account_scopes sc WHERE sc.staff_id=sm.id AND sc.line_account_id=la.id)) THEN 1 ELSE 0 END AS in_scope
    FROM rt_memberships m JOIN rt_stores s ON s.organization_id=m.organization_id
    LEFT JOIN staff_members sm ON sm.id=m.staff_id JOIN line_accounts la ON la.id=s.line_account_id
    WHERE m.id=? AND s.line_account_id=? AND s.id=? AND m.status='active' AND s.status='active'
    AND (m.store_id IS NULL OR m.store_id=s.id)
    AND ${activeTenantLineAccountSql('la.id')}`).bind(input.membershipId,input.accountId,input.storeId)
    .first<{email:string|null;email_verified_at:string|null;notification_preferences:string;is_active:number;in_scope:number}>();
  if (!member || !await featureJobCanRun(db,{accountId:input.accountId,featureId:'restaurant_test',job:'予約サイトのスタッフへのお知らせ'})) return false;
  await db.prepare(`INSERT OR IGNORE INTO notifications
    (id,event_type,title,body,channel,status,line_account_id,category,created_at)
    VALUES (?,'restaurant_staff_notice','予約サイトのお知らせ',?,'dashboard','sent',?,'info',datetime('now'))`)
    .bind(input.noticeId,input.text,input.accountId).run();
  if(await isOperationCapabilityStopped(db,input.accountId,'broadcast_dispatch'))return false;
  const frozen=await db.prepare('SELECT body FROM notifications WHERE id=?').bind(input.noticeId).first<{body:string}>();
  const text=frozen?.body ?? input.text;
  let preferences: {operator?:{email?:boolean}} = {};
  try { preferences=JSON.parse(member.notification_preferences); } catch { /* legacy default */ }
  if (member.is_active!==1 || member.in_scope!==1 || !member.email?.trim() || !member.email_verified_at || preferences?.operator?.email===false) return false;
  // A former LINE request may already have been accepted. Keep the task visible for review.
  const legacy=await db.prepare("SELECT idempotency_key FROM outbound_send_requests WHERE idempotency_key=? AND channel='line'")
    .bind(input.retryKey).first();
  if (legacy) return false;
  const emailKey=await createBroadcastRetryKey('notification',`restaurant-staff:${input.noticeId}:${input.membershipId}`,'email',input.membershipId);
  const previous=await db.prepare('SELECT attempt_count,status FROM outbound_send_requests WHERE idempotency_key=?').bind(emailKey).first<{attempt_count:number;status:string}>();
  if(input.previousLeaseToken && !input.previousLeaseToken.startsWith('mail:') && !previous) return false;
  if(previous && previous.status!=='succeeded' && previous.attempt_count>=4)return false;
  await sendRecordedNotification(db,{sourceId:`restaurant-staff:${input.noticeId}:${input.membershipId}`,channel:'email',
    recipient:input.membershipId,lineAccountId:input.accountId,payload:text,send:async()=>{
      try { await sendOperationEmail(env,{to:member.email!,subject:'【musubo】予約サイトのお知らせ',body:text}); }
      catch(error) { if(isMailNotSent(error))throw new NotificationDeliveryBlocked('メールが送信を受け付けませんでした'); throw error; }
    }});
  return true;
}
