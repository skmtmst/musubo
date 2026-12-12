import { cancelByTrigger } from '../../services/reminder-trigger.js';

export interface ClosingBooking {
  id: string;
  accountId: string;
  status: string;
  startsAt: string;
  friendId: string | null;
  decidedAt: string | null;
  revision: number;
}
type RunSnapshot = { id: string; status: string; completed_at: string | null };
type EnrollmentSnapshot = { id: string; cancel_reason: string | null; runs: RunSnapshot[] };

/** 完了・無断も予約起点の汎用リマインダを停止する。送信中なら既存の柵で拒否。 */
export async function closeBookingTriggeredReminders(db: D1Database, booking: ClosingBooking, next: string) {
  const enrollments = await db.prepare(`SELECT fr.id,fr.cancel_reason FROM friend_reminders fr
    JOIN friends f ON f.id=fr.friend_id
    WHERE fr.status='active' AND f.line_account_id=? AND (
      (fr.source_kind='booking' AND (fr.source_id=? OR fr.source_event_id=?))
      OR (fr.friend_id=? AND EXISTS (SELECT 1 FROM reminders r WHERE r.id=fr.reminder_id AND r.trigger_type='booking'))
    )`).bind(booking.accountId,booking.id,booking.id,booking.friendId)
    .all<{id:string;cancel_reason:string|null}>();
  const snapshots: EnrollmentSnapshot[] = [];
  for (const row of enrollments.results) {
    const runs = await db.prepare(`SELECT id,status,completed_at FROM reminder_delivery_runs
      WHERE friend_reminder_id=? AND status IN ('queued','retry_wait','claimed')`).bind(row.id).all<RunSnapshot>();
    snapshots.push({...row,runs:runs.results});
  }
  await cancelByTrigger(db,{
    triggerType:'booking',sourceId:booking.id,sourceEventId:booking.id,
    friendId:booking.friendId,startsAtIso:booking.startsAt,lineAccountId:booking.accountId,
    // 実際に止める行の判定は既存処理へ任せる。旧形式は候補が一意なときだけ止まる。
    failOnSendInFlight:true,
    cancelReason:JSON.stringify({closedBy:'booking_visit',bookingId:booking.id,closedRevision:booking.revision+1,startsAt:booking.startsAt,enrollments:snapshots}),
    writeGuard:{sql:'EXISTS (SELECT 1 FROM bookings WHERE id=? AND line_account_id=? AND status=? AND confirmation_revision=?)',
      binds:[booking.id,booking.accountId,next,booking.revision+1]},
  });
}

/** 自分が止めた実行だけを同じIDで戻す。送信済み・過去の予定は通常の取消では戻さない。 */
export async function restoreBookingTriggeredReminders(db: D1Database, id:string, accountId:string, all=false) {
  const rows = await db.prepare(`SELECT fr.id,fr.cancel_reason FROM friend_reminders fr
    JOIN friends f ON f.id=fr.friend_id
    WHERE fr.status='cancelled' AND f.line_account_id=?
      AND fr.friend_id=(SELECT friend_id FROM bookings WHERE id=? AND line_account_id=?)`).bind(accountId,id,accountId).all<{id:string;cancel_reason:string|null}>();
  for (const row of rows.results) {
    let saved:{closedBy?:string;bookingId?:string;closedRevision?:number;startsAt?:string;enrollments?:EnrollmentSnapshot[]};
    try { saved=JSON.parse(row.cancel_reason??'null'); } catch { continue; }
    if(saved?.closedBy!=='booking_visit'||saved.bookingId!==id||!Array.isArray(saved.enrollments))continue;
    if(!Number.isSafeInteger(saved.closedRevision)||typeof saved.startsAt!=='string')continue;
    const restoredRevision=saved.closedRevision!+1;
    const original=saved.enrollments.find(e=>e.id===row.id);
    if(!original||!Array.isArray(original.runs))continue;
    const now=new Date().toISOString();
    const future=original.runs.filter(r=>typeof r.id==='string'&&['queued','retry_wait','claimed'].includes(r.status));
    if(!future.length) {
      // まだ実行行を作っていない未来の登録も、元の状態へ戻す。
      if(original.runs.length===0)await db.prepare(`UPDATE friend_reminders SET status='active',cancel_reason=?,lock_version=lock_version+1
        WHERE id=? AND status='cancelled' AND cancel_reason=?
          AND EXISTS (SELECT 1 FROM bookings WHERE id=? AND line_account_id=? AND status='confirmed' AND confirmation_revision=? AND starts_at=?
            AND (?=1 OR julianday(starts_at)>julianday(?)))`)
        .bind(original.cancel_reason,row.id,row.cancel_reason,id,accountId,restoredRevision,saved.startsAt,all?1:0,now).run();
      continue;
    }
    const ids=JSON.stringify(future.map(r=>r.id));
    const guard="EXISTS (SELECT 1 FROM bookings WHERE id=? AND line_account_id=? AND status='confirmed' AND confirmation_revision=? AND starts_at=?)";
    const statements: D1PreparedStatement[]=[db.prepare(`UPDATE friend_reminders SET status='active',cancel_reason=?,lock_version=lock_version+1
      WHERE id=? AND status='cancelled' AND cancel_reason=? AND ${guard}
        AND EXISTS (SELECT 1 FROM reminder_delivery_runs WHERE friend_reminder_id=? AND status='cancelled'
          AND id IN (SELECT value FROM json_each(?)) AND (?=1 OR julianday(scheduled_at)>julianday(?)))`)
      .bind(original.cancel_reason,row.id,row.cancel_reason,id,accountId,restoredRevision,saved.startsAt,row.id,ids,all?1:0,now)];
    for(const run of future)statements.push(db.prepare(`UPDATE reminder_delivery_runs SET status=?,completed_at=?,lease_expires_at=NULL,updated_at=?
      WHERE id=? AND friend_reminder_id=? AND status='cancelled' AND (?=1 OR julianday(scheduled_at)>julianday(?))
        AND EXISTS (SELECT 1 FROM friend_reminders WHERE id=? AND status='active') AND ${guard}`)
      .bind(run.status==='claimed'?'queued':run.status,run.completed_at,now,run.id,row.id,all?1:0,now,row.id,id,accountId,restoredRevision,saved.startsAt));
    await db.batch(statements);
  }
}

/** 柵に拒否されたら状態・自分が止めた旧予定・新しい来店印を戻し、完了を確定させない。 */
export async function rollbackBookingClose(db:D1Database, b:ClosingBooking, next:string, markId?:string|null) {
  const [updated] = await db.batch([
    db.prepare(`UPDATE bookings SET status=?,decided_at=?,confirmation_revision=confirmation_revision+1,lock_version=lock_version+1,
      updated_at=strftime('%Y-%m-%dT%H:%M:%f','now','+9 hours')
      WHERE id=? AND line_account_id=? AND status=? AND confirmation_revision=?`)
      .bind(b.status,b.decidedAt,b.id,b.accountId,next,b.revision+1),
    db.prepare(`UPDATE booking_reminders SET status=json_extract(last_error,'$.previousStatus'),last_error=json_extract(last_error,'$.previousError')
      WHERE booking_id=? AND status='cancelled'
        AND CASE WHEN json_valid(last_error) THEN json_extract(last_error,'$.closedBy') END='visit'
        AND json_extract(last_error,'$.closedRevision')=?
        AND EXISTS (SELECT 1 FROM bookings WHERE id=? AND line_account_id=? AND status=? AND confirmation_revision=?)`)
      .bind(b.id,b.revision+1,b.id,b.accountId,b.status,b.revision+2),
    db.prepare(`DELETE FROM booking_visit_marks WHERE id=? AND booking_id=?
      AND EXISTS (SELECT 1 FROM bookings WHERE id=? AND line_account_id=? AND status=? AND confirmation_revision=?)`)
      .bind(markId??null,b.id,b.id,b.accountId,b.status,b.revision+2),
    db.prepare(`DELETE FROM booking_audit_logs
      WHERE booking_id=? AND line_account_id=? AND action='visit_marked'
        AND json_extract(after_json,'$.visit_mark_id')=?
        AND EXISTS(SELECT 1 FROM bookings WHERE id=? AND line_account_id=? AND status=? AND confirmation_revision=?)`)
      .bind(b.id,b.accountId,markId??null,b.id,b.accountId,b.status,b.revision+2),
  ]);
  if(updated.meta.changes)await restoreBookingTriggeredReminders(db,b.id,b.accountId,true);
}
