import { parseRetryAfter } from '../lib/external-call/policy.js';
import { logger } from '@line-crm/shared/server';
import { processRestaurantConfirmationDeliveries } from './restaurant-confirmation-delivery.js';
import { reservationAllergyProjection } from './restaurant-reservation-allergies.js';
import { restaurantSeatCapacity, type CapacityExtraGuard } from './restaurant-seat-capacity.js';
import { getBookingAdminSettings } from '@line-crm/db';
import { classifyAllergy, diningSnapshot, normalizePhone, phoneProblem, reservationInstant, restaurantServicePeriodOfPart, snapshotAllergyOf } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import type {
  RestaurantCustomerAvailability,
  RestaurantCustomerBooking,
  RestaurantServicePeriod,
} from '@line-crm/shared';
import { closuresForRange, closureAffectsTable, openSeatTablesFromState } from './restaurant-closures.js';
import {
  restaurantCivilTime,
  validRestaurantDate,
} from './restaurant-booking.js';
import { tzDateStr } from './availability.js';
import { readServicePeriodBoundary } from './restaurant-service-period-boundary.js';
import { connectedGoogleProfile, googleOpeningDay } from './restaurant-google-hours-source.js';
import { primaryGoogleConnection } from './google-connection-primary.js';
import { sendAutomaticBookingLine } from '../features/booking/booking-automatic-line/index.js';
import { inventoryAllocationKey, parseAllocationDocument } from './restaurant-inventory-allocation.js';
import { inventoryLineCapacityCheck, scheduledInventoryWindows } from './restaurant-inventory-schedule.js';
export type CustomerReservationRow = {
  id: string;
  store_id: string;
  starts_at: string;
  ends_at: string;
  guest_count: number;
  status: string;
  customer_version: number;
  hold_expires_at: string | null;
  table_id: string | null;
  line_uid: string;
  customer_request_id: string | null;
  note: string | null;
  customer_phone: string | null;
  customer_name: string;
  allergy_note: string | null;
  allergies_json?: string | null;
  dining_snapshot_json?:string|null;
  seat_type: string | null;
  course_id?: string | null;
  course_name?: string | null;
};
export function customerBooking(r: CustomerReservationRow): RestaurantCustomerBooking {
  const projected = reservationAllergyProjection(r);
  const snapshotState = classifyAllergy(snapshotAllergyOf(diningSnapshot(r.dining_snapshot_json))).state;
  const allergyState = projected.allergyState === 'unset' && snapshotState === 'none' ? 'none' : projected.allergyState;
  return { id:r.id, storeId:r.store_id, startsAt:reservationInstant(r.starts_at), endsAt:reservationInstant(r.ends_at), guestCount:r.guest_count,
    status:r.status, version:r.customer_version, holdExpiresAt:r.hold_expires_at ? reservationInstant(r.hold_expires_at) : null,
    note:r.note, customerPhone:r.customer_phone ? normalizePhone(r.customer_phone) : null, customerName:r.customer_name,allergyNote:r.allergy_note,allergyState,allergenOverlap:projected.allergenOverlap,...(typeof r.allergies_json === 'string' ? { allergies: projected.allergies } : {}),seatType:r.seat_type, courseId:r.course_id ?? null, courseName:r.course_name ?? null };
}
type CustomerDetails = {note?: unknown; customerPhone?: unknown;customerName?:unknown;customerBirthday?:unknown;allergyNote?:unknown};
/** 任意欄はUnicodeの文字数で検査。空欄・nullは保存済みの値を消す。最初に見つけた欄と、お客さまが直せる言葉を返す。 */
export function customerDetailsProblem(b: CustomerDetails): {field: keyof CustomerDetails; message: string} | null {
  if (!(b.customerName == null || (typeof b.customerName === 'string' && Array.from(b.customerName).length <= 100 && !!b.customerName.trim())))
    return { field: 'customerName', message: 'お名前は1〜100文字で入れてください。' };
  if (!(b.customerPhone == null || typeof b.customerPhone === 'string'))
    return { field: 'customerPhone', message: '電話番号を確認してください。' };
  const phone = typeof b.customerPhone === 'string' ? phoneProblem(b.customerPhone) : '';
  if (phone) return { field: 'customerPhone', message: phone };
  if (!(b.customerBirthday == null || (typeof b.customerBirthday === 'string' && Array.from(b.customerBirthday).length <= 50)))
    return { field: 'customerBirthday', message: '生年月日を確認してください。' };
  if (!(b.allergyNote == null || (typeof b.allergyNote === 'string' && Array.from(b.allergyNote).length <= 200)))
    return { field: 'allergyNote', message: 'アレルギーは200文字以内で入れてください。' };
  if (!(b.note == null || (typeof b.note === 'string' && Array.from(b.note).length <= 200)))
    return { field: 'note', message: 'ご要望は200文字以内で入れてください。' };
  return null;
}
export function validCustomerDetails(b: CustomerDetails): boolean {
  return customerDetailsProblem(b) === null;
}
export const customerDetailValue = (v: string | null | undefined) => v?.trim() || null;
export type CustomerStore = {
  id: string;
  name: string;
  timezone: string;
  line_account_id: string;
  tenant_id: string;
};
export async function customerAvailability(
  db: D1Database,
  store: CustomerStore,
  date: string,
  count: number,
  excludeId?: string,
  courseId?: string | null,
): Promise<{
  data: RestaurantCustomerAvailability;
  hoursVersion: number;
  holdMinutes: number;
  allocationGuard: D1PreparedStatement;
  /** 受付期間・受付締切・時間刻みを、書く時に同じ取引で確かめる（読んだ後に縮めた設定で遠い日を通さない）。 */
  bookingRulesGuard: (startsAt: string) => CapacityExtraGuard | null;
  capacity: Awaited<ReturnType<typeof restaurantSeatCapacity>>;
} | null> {
  if (
    !validRestaurantDate(date) ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 100
  )
    return null;
  const course = await customerCourse(db, store.id, courseId);
  if (course === undefined) return null;
  const duration = course?.durationMinutes ?? 120;
  const from = restaurantCivilTime(date,0,store.timezone), to = restaurantCivilTime(date,1440,store.timezone);
  const [settings,hours,googleConnection,eligibleRows,closures,capacity,seatsParty,servicePeriodBoundary]=await Promise.all([
    getBookingAdminSettings(db,store.line_account_id),
    db.prepare('SELECT hours_json,version,late_cancel_after_minutes,late_arrival_message FROM rt_opening_hours_settings WHERE store_id=?').bind(store.id).first<{hours_json:string;version:number;late_cancel_after_minutes:number|null;late_arrival_message:string|null}>(),
    primaryGoogleConnection(db,store.id),
    db.prepare('SELECT id,seat_type FROM rt_tables WHERE store_id=? AND is_active=1 AND min_capacity<=? AND max_capacity>=?').bind(store.id,count,count).all<{id:string;seat_type:string}>(),
    closuresForRange(db,store.id,from,to),
    restaurantSeatCapacity(db,store.id,from,new Date(Date.parse(to)+duration*60000).toISOString(),excludeId),
    storeSeatsParty(db,store.id,count),
    readServicePeriodBoundary(db,store.id),
  ]);
  if(!settings||!hours)return null;
  const now=Date.now(),today=tzDateStr(store.timezone,new Date(now));
  if(date<today||Date.parse(date)-Date.parse(today)>settings.bookingWindowDays*86400000)return null;
  const eligible=eligibleRows.results;
  const parsed = JSON.parse(hours.hours_json) as Array<{
    weekday: number;
    periods: Array<{ opensAt: string; closesAt: string }>;
  }>;
  // 接続の有無の判定と写しの読み取りで**同じ1件**を見る（773で互換索引が外れ接続が2件入り得る）。
  const googleProfile = googleConnection ? await connectedGoogleProfile(db, store.id, googleConnection.id) : null;
  if (googleConnection && !googleProfile) return null;
  const minute = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const slots: RestaurantCustomerAvailability['slots'] = [];
  const slotOffsets = new Map<string, number>();
  let hasOperatingSlot = false;
  let cutOff = false;
  const allocation = parseAllocationDocument(capacity.state.inventoryAllocation ?? null);
  const periodsFor = (day: string) => googleProfile ? googleOpeningDay(googleProfile, day) : parsed.find(period => period.weekday === new Date(day).getUTCDay())?.periods;
  const windows = allocation.version ? scheduledInventoryWindows(date, store.timezone, periodsFor, [-1,0,1]) : [];
  const checkLineCapacity = inventoryLineCapacityCheck(allocation, windows, capacity.state);
  const allocationGuard = allocation.version ? capacity.guard : db.prepare(`SELECT json(CASE WHEN EXISTS (
    SELECT 1 FROM account_settings WHERE line_account_id=? AND key=?
  ) THEN 'RESTAURANT_CAPACITY_CHANGED' ELSE '{}' END)`).bind(store.line_account_id, inventoryAllocationKey + store.id);
  const reasonFor = (startsAt:string,endsAt:string): import('@line-crm/shared').RestaurantUnavailableReason => {
    const overlapping = closures.filter(c => (JSON.parse(c.periods_json) as Array<{startsAt:string;endsAt:string}>).some(p => Date.parse(p.startsAt)<Date.parse(endsAt) && Date.parse(p.endsAt)>Date.parse(startsAt)));
    if (overlapping.some(c=>JSON.parse(c.table_ids_json).length===0)
      || (eligible.length && eligible.every(t => overlapping.some(c=>closureAffectsTable(c,t.id))))) {
      return overlapping.some(c=>c.kind==='private_event') ? 'private_event' : 'temporary_closed';
    }
    return 'full';
  };
  // 席の標準滞在時間は既存の席待ちと同じ120分。前日の深夜営業も読む。
  for (const dayOffset of [-1, 0]) {
    const civilDate = new Date(Date.parse(date) + dayOffset * 86400000)
      .toISOString()
      .slice(0, 10);
    const dayPeriods = periodsFor(civilDate);
    if (dayPeriods === null) return null;
    for (const period of dayPeriods ?? []) {
      const start = minute(period.opensAt),
        end =
          minute(period.closesAt) +
          (minute(period.closesAt) < start ? 1440 : 0);
      for (
        let m = start;
        m + duration <= end;
        m += settings.slotGranularityMinutes
      ) {
        const startsAt = restaurantCivilTime(civilDate, m, store.timezone),
          endsAt = new Date(Date.parse(startsAt) + duration * 60000).toISOString();
        slotOffsets.set(startsAt, m - start);
        if (tzDateStr(store.timezone,new Date(startsAt)) !== date) continue;
        hasOperatingSlot = true;
        if (!seatsParty) continue;
        if (Date.parse(startsAt) <= now + settings.cutoffMinutesBefore * 60000) { cutOff = true; continue; }
        let tables = openSeatTablesFromState(capacity.state, startsAt, endsAt, count);
        if (tables.length && !checkLineCapacity(startsAt, endsAt, count)) tables = [];
        if (tables.length && !capacity.select({ startsAt, endsAt, guestCount: count })) tables = [];
        slots.push({
          startsAt,
          endsAt,
          available: tables.length > 0,
          remainingTables: tables.length,
          seatTypes: [...new Set(tables.map(t=>t.seatType!).filter(Boolean))],
          servicePeriod: restaurantServicePeriodOfPart(dayPeriods ?? [], period, servicePeriodBoundary, m),
          ...(tables.length ? {} : {unavailableReason:reasonFor(startsAt,endsAt)}),
        });
      }
    }
  }
  if (!seatsParty) {
    const day = reasonFor(from, to);
    return {
      data: { storeId: store.id, date, guestCount: count, slots: [],
        unavailableReason: day !== 'full' ? day : hasOperatingSlot ? 'party_too_large' : 'regular_closed',
        cancelDeadlineMinutesBefore: settings.cancelDeadlineMinutesBefore, cutoffMinutesBefore: settings.cutoffMinutesBefore },
      hoursVersion: hours.version, holdMinutes: settings.holdMinutes, allocationGuard, capacity,
      // 選べる枠が無いので、照合する受付の決まりも無い。
      bookingRulesGuard: () => null,
    };
  }
  return {
    data: {
      storeId: store.id,
      date,
      guestCount: count,
      ...(slots.length === 0 ? {unavailableReason:reasonFor(from,to)==='full' ? (hasOperatingSlot ? cutOff ? 'cutoff' as const : 'full' as const : 'regular_closed' as const) : reasonFor(from,to)}
        : slots.every(s=>!s.available) ? {unavailableReason: slots.every(s=>s.unavailableReason===slots[0]!.unavailableReason) ? slots[0]!.unavailableReason : 'full' as const} : {}),
      ...(hours.late_cancel_after_minutes != null && hours.late_arrival_message ? {lateArrivalPolicy:{cancelAfterMinutes:hours.late_cancel_after_minutes,message:hours.late_arrival_message}} : {}),
      slots: slots.sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
      cancelDeadlineMinutesBefore: settings.cancelDeadlineMinutesBefore,
      cutoffMinutesBefore: settings.cutoffMinutesBefore,
    },
    hoursVersion: hours.version,
    holdMinutes: settings.holdMinutes,
    allocationGuard,
    bookingRulesGuard: (startsAt: string) => {
      const offset = slotOffsets.get(startsAt);
      if (offset === undefined) return null;
      const days = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
      // 行が無い時の値は getBookingAdminSettings の既定（受付期間60日・締切1440分・刻み15分）と同じにする。
      const sql = `SELECT CASE WHEN COALESCE(b.booking_window_days,60)>=? AND julianday(?)>julianday('now','+'||COALESCE(b.cutoff_minutes_before,1440)||' minutes')
        AND ? % COALESCE(b.slot_granularity_minutes,15)=0 THEN '{}' ELSE 'RESTAURANT_BOOKING_RULES_CHANGED' END AS verdict
        FROM (SELECT ? account_id) x LEFT JOIN booking_settings b ON b.line_account_id=x.account_id`;
      const binds = [days, startsAt, offset, store.line_account_id];
      return {
        statement: db.prepare(`SELECT json(verdict) FROM (${sql})`).bind(...binds),
        isCurrent: async () => (await db.prepare(sql).bind(...binds).first<{ verdict: string }>())?.verdict === '{}',
        code: 'RESTAURANT_BOOKING_RULES_CHANGED',
      };
    },
    capacity,
  };
}
export async function processRestaurantCustomerNotices(
  env: Env['Bindings'],
  storeId?: string,
  target?: {reservationId:string; action:'confirm'|'reschedule'|'cancel'},
  recoverInterrupted = false,
): Promise<number> {
  if (target?.action === 'confirm') {
    const sent = await processRestaurantConfirmationDeliveries(env, storeId, target.reservationId);
    if (sent === 0) await processSelectedRestaurantConfirmation(env, storeId, target.reservationId);
    return sent;
  }
  if (target) return processRestaurantChangeNotices(env, storeId, target.reservationId);
  // 変更・取消の回収を、確定の滞留や障害で止めない。
  const [confirmations, changes] = await Promise.allSettled([
    processRestaurantConfirmationDeliveries(env, storeId, undefined, recoverInterrupted),
    processRestaurantChangeNotices(env, storeId, undefined, recoverInterrupted),
  ]);
  if (confirmations.status === 'rejected') logger.error('restaurant_confirmation.recovery_failed');
  if (changes.status === 'rejected') logger.error('restaurant_booking.customer_notice_recovery_failed');
  return (confirmations.status === 'fulfilled' ? confirmations.value : 0) +
    (changes.status === 'fulfilled' ? changes.value : 0);
}

async function processRestaurantChangeNotices(env: Env['Bindings'], storeId?: string, reservationId?: string, recoverInterrupted = false): Promise<number> {
  const db = env.DB;
  let count = 0;
  const now = Date.now();
  // 削除処理が参照する5分の保護は維持し、cronだけは30秒経過した同一キーを回収できる。
  const eligibleLease = () => new Date(Date.now() + (recoverInterrupted ? 270_000 : 0)).toISOString();
  const cutoff = new Date(now - 86_400_000).toISOString();
  const rows = (
    await db
      .prepare(
        `SELECT o.*,s.line_account_id FROM rt_customer_notice_outbox o JOIN rt_stores s ON s.id=o.store_id JOIN rt_reservations r ON r.id=o.reservation_id WHERE o.sent_at IS NULL AND o.valid=1 AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=o.reservation_id AND newer.customer_version>o.customer_version AND newer.valid=1) AND s.status='active' AND (? IS NULL OR s.id=?) AND (? IS NULL OR o.reservation_id=?) AND julianday(o.created_at)>julianday(?) AND (o.lease_until IS NULL OR julianday(o.lease_until)<=julianday(?)) ORDER BY o.created_at LIMIT 50`,
      )
      .bind(storeId ?? null, storeId ?? null,reservationId??null,reservationId??null, cutoff, eligibleLease())
      .all<{
        id: string;
        line_account_id: string;
        line_uid: string;
        message: string;
        retry_key: string;
      }>()
  ).results;
  for (const r of rows) {
    const lease = crypto.randomUUID();
    const claim = await db
      .prepare(
        "UPDATE rt_customer_notice_outbox SET lease_token=?,lease_until=? WHERE id=? AND sent_at IS NULL AND valid=1 AND (lease_until IS NULL OR julianday(lease_until)<=julianday(?)) AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=rt_customer_notice_outbox.reservation_id AND newer.customer_version>rt_customer_notice_outbox.customer_version AND newer.valid=1)",
      )
      .bind(lease, new Date(Date.now()+300_000).toISOString(), r.id, eligibleLease())
      .run();
    if (!claim.meta.changes) continue;
    try {
      if (
        await sendAutomaticBookingLine(env, {
          accountId: r.line_account_id,
          to: r.line_uid,
          text: r.message,
          retryKey: r.retry_key,
          featureId: 'restaurant_test',
        }, async () => Boolean(await db.prepare(`SELECT 1 FROM rt_customer_notice_outbox o
          JOIN rt_reservations reservation ON reservation.id=o.reservation_id
          JOIN rt_stores store ON store.id=o.store_id AND store.status='active'
          JOIN friends f ON f.line_account_id=store.line_account_id AND f.line_platform_user_id=o.line_uid
          WHERE o.id=? AND o.lease_token=? AND o.valid=1 AND o.sent_at IS NULL
            AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=o.reservation_id AND newer.customer_version>o.customer_version AND newer.valid=1)
            AND store.line_account_id=? AND f.is_following=1 AND f.is_hidden=0`)
          .bind(r.id,lease,r.line_account_id).first()))
      ) {
        await db
          .prepare(
            "UPDATE rt_customer_notice_outbox SET sent_at=datetime('now') WHERE id=? AND lease_token=?",
          )
          .bind(r.id, lease)
          .run();
        count++;
      }
    } catch (error) {
      // 予約は保存済み。同じretry keyで次の見回りが回収する。
      const response = error as {status?: unknown;retryAfter?:unknown} | null;
      logger.error('restaurant_booking.customer_notice_delivery_failed', typeof response?.status==='number' ? {status:response.status} : {});
      const retryAt = typeof response?.retryAfter==='string' ? parseRetryAfter(response.retryAfter,Date.now()) : undefined;
      if(retryAt !== undefined) {
        await db.prepare('UPDATE rt_customer_notice_outbox SET lease_until=? WHERE id=? AND lease_token=? AND sent_at IS NULL')
          .bind(new Date(Math.max(Date.now()+300_000,Math.min(retryAt,now+86_400_000)+270_000)).toISOString(),r.id,lease).run();
      }
    }
  }
  return count;
}

/** 承認済みフォローを選んだ予約は、その予約の確認に必要な出来事だけ先に回す。 */
async function processSelectedRestaurantConfirmation(env: Env['Bindings'], storeId?: string, reservationId?: string): Promise<void> {
  const waiting = await env.DB.prepare(`SELECT DISTINCT r.store_id,r.id FROM workflow_steps w
    JOIN rt_reservations r ON r.id=json_extract(w.input_json,'$.snapshot.reservationId')
    WHERE w.process_kind='booking_line_delivery' AND w.step_key='send'
      AND r.status='confirmed' AND r.customer_version>=json_extract(w.input_json,'$.snapshot.version')
      AND julianday(r.starts_at)=julianday(json_extract(w.input_json,'$.snapshot.startsAt'))
      AND r.guest_count=json_extract(w.input_json,'$.snapshot.guestCount')
      AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=r.id
        AND newer.customer_version>json_extract(w.input_json,'$.snapshot.version') AND newer.valid=1)
      AND ((w.status='canceled' AND w.attempt_count=0) OR w.status='unknown')
      AND json_extract(w.input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND json_extract(w.input_json,'$.snapshot.route')='followup' AND w.created_at>?
      AND (? IS NULL OR r.store_id=?) AND (? IS NULL OR r.id=?)
      AND (EXISTS(SELECT 1 FROM rt_reservation_events e JOIN rt_reservation_event_receipts receipt ON receipt.event_id=e.id
        WHERE e.reservation_id=r.id AND e.event_type='restaurant.reservation.created' AND e.reservation_version=json_extract(w.input_json,'$.snapshot.version')
          AND receipt.consumer_key IN('followup','event_bus') AND receipt.status<>'succeeded' AND receipt.attempt_count<50)
        OR EXISTS(SELECT 1 FROM scenario_source_jobs j WHERE j.source_kind='restaurant_reservation' AND j.source_id=r.id
          AND j.source_version=json_extract(w.input_json,'$.snapshot.version') AND j.status IN('pending','running','failed') AND j.attempt_count<50 AND julianday(j.scheduled_at)<=julianday(?)))
    ORDER BY w.created_at LIMIT 50`)
    .bind(Date.now()-86_400_000,storeId??null,storeId??null,reservationId??null,reservationId??null,new Date().toISOString())
    .all<{store_id:string;id:string}>();
  if (!waiting.results.length) return;
  const { processRestaurantEvents } = await import('./restaurant-events.js');
  const { processScenarioSourceJobs } = await import('../features/scenarios/scenario-source-jobs/index.js');
  for (const row of waiting.results) {
    try {
      await processRestaurantEvents(env, row.store_id, true, row.id);
      await processScenarioSourceJobs(env, undefined, row.id);
    } catch {
      logger.error('restaurant_booking.confirmation_followup_recovery_failed');
    }
    // 選んだ送り手が停止・取消になった時は既存のガードで標準文へ戻す。
    await processRestaurantConfirmationDeliveries(env, row.store_id, row.id);
  }
}

// 予約確定時に選択された行別フォローの実行だけに絞る。
// 同じアカウントやイベントを持つ他の自動処理を検証cronから動かさない。
const confirmationAutomationEventSql = `e.reservation_id=r.id AND e.store_id=r.store_id
    AND e.event_type='restaurant.reservation.created' AND e.reservation_version=json_extract(w.input_json,'$.snapshot.version')
    AND w.scope_id='line:'||e.line_account_id AND w.subject_id='restaurant-confirmation:'||e.reservation_id||':'||e.reservation_version`;
const confirmationAutomationJoins = `JOIN rt_store_followup_targets ft ON ft.store_id=e.store_id AND ft.trigger='reservation_created' AND ft.engine='automation'
  JOIN automation_runs run ON run.source_event_id=e.id AND run.automation_id=ft.automation_id
    AND run.line_account_id=e.line_account_id AND run.friend_id=e.friend_id AND run.is_test=0`;

async function recoverRestaurantConfirmationAutomations(env: Env['Bindings'], now: number): Promise<void> {
  const at = new Date(now).toISOString();
  const rows = await env.DB.prepare(`SELECT DISTINCT run.id FROM workflow_steps w
    JOIN rt_reservations r ON r.id=json_extract(w.input_json,'$.snapshot.reservationId')
    JOIN rt_reservation_events e ON ${confirmationAutomationEventSql}
    ${confirmationAutomationJoins}
    WHERE w.process_kind='booking_line_delivery' AND w.step_key='send'
      AND json_extract(w.input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND json_extract(w.input_json,'$.snapshot.route')='followup'
      AND ((w.status='canceled' AND w.attempt_count=0)
        OR (w.status IN('unknown','succeeded') AND json_extract(w.input_json,'$.snapshot.followupOwner')='automation:'||run.id))
      AND w.customer_redaction_requested_at IS NULL
      AND r.status='confirmed' AND r.customer_version>=json_extract(w.input_json,'$.snapshot.version')
      AND julianday(r.starts_at)=julianday(json_extract(w.input_json,'$.snapshot.startsAt'))
      AND r.guest_count=json_extract(w.input_json,'$.snapshot.guestCount')
      AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=r.id
        AND newer.customer_version>json_extract(w.input_json,'$.snapshot.version') AND newer.valid=1)
      AND (w.created_at>? OR EXISTS(SELECT 1 FROM automation_run_steps step WHERE step.automation_run_id=run.id
        AND step.action_type='wait' AND julianday(json_extract(step.output_json,'$.resumeAt'))>julianday(?)))
      AND NOT EXISTS(SELECT 1 FROM automation_run_steps step WHERE step.automation_run_id=run.id
        AND step.action_type='send_message' AND step.status IN('running','waiting') AND julianday(step.started_at)<=julianday(?))
      AND (run.status='queued' OR (run.status='waiting' AND run.resume_at<=?)
        OR (run.status='running' AND run.lease_expires_at<=?))
    ORDER BY w.created_at LIMIT 50`)
    .bind(now-86_400_000,new Date(now-86_400_000).toISOString(),new Date(now-86_400_000).toISOString(),at,at).all<{id:string}>();
  if (!rows.results.length) return;
  const { processAutomationRun } = await import('../features/automations/automation-engine/index.js');
  const { createAutomationActionExecutors } = await import('../features/automations/automation-action-executors/index.js');
  const executors = createAutomationActionExecutors({credentialEncryptionKey:env.LINE_CREDENTIAL_ENCRYPTION_KEY,operatorMailEnv:env});
  for (const row of rows.results) {
    try { await processAutomationRun(env.DB,row.id,{now:at,executors}); }
    catch { logger.error('restaurant_booking.confirmation_automation_recovery_failed'); }
  }
}

/** 検証の2分tickと本番の5分tickで、顧客通知の回収・監視を行う。 */
export async function recoverRestaurantCustomerNotices(env: Env['Bindings']): Promise<void> {
  try {
    await processRestaurantCustomerNotices(env, undefined, undefined, true);
  } catch {
    logger.error('restaurant_booking.customer_notice_recovery_failed');
  }
  try { await processSelectedRestaurantConfirmation(env); }
  catch { logger.error('restaurant_booking.confirmation_followup_recovery_failed'); }
  const db = env.DB;
  const now = Date.now();
  try { await recoverRestaurantConfirmationAutomations(env, now); }
  catch { logger.error('restaurant_booking.confirmation_automation_recovery_failed'); }
  // 承認された「待つ」時間があるときはその予定時刻から4分を測る。
  // LINEの失敗による再試行待ちは通知遅延なので、予定時刻を繰り下げない。
  const overdue = await db.prepare(`WITH confirmation_due AS (
    SELECT MAX(julianday(w.created_at/1000.0,'unixepoch'),
      COALESCE((SELECT MAX(julianday(json_extract(step.output_json,'$.resumeAt')))
        FROM rt_reservation_events e ${confirmationAutomationJoins}
        JOIN automation_run_steps step ON step.automation_run_id=run.id AND step.action_type='wait' AND step.status IN('waiting','success')
        WHERE ${confirmationAutomationEventSql} AND json_extract(w.input_json,'$.snapshot.route')='followup'),0),
      COALESCE((SELECT MIN(julianday(j.scheduled_at)) FROM rt_reservation_events e JOIN scenario_source_jobs j ON j.source_event_id=e.id
        JOIN scenario_versions v ON v.id=j.scenario_version_id
        JOIN rt_store_followup_step_bindings b ON b.store_id=e.store_id AND b.trigger='reservation_created'
        WHERE ${confirmationAutomationEventSql} AND json_extract(w.input_json,'$.snapshot.route')='followup'
          AND j.status IN('pending','running','failed') AND j.attempt_count<50
          AND EXISTS(SELECT 1 FROM json_each(v.steps_snapshot) step WHERE json_extract(step.value,'$.version_step_id')=j.step_id
            AND json_extract(step.value,'$.live_step_id')=b.step_id)),0)) AS due_at
    FROM workflow_steps w JOIN rt_reservations r ON r.id=json_extract(w.input_json,'$.snapshot.reservationId')
    WHERE w.process_kind='booking_line_delivery' AND w.step_key='send'
      AND json_extract(w.input_json,'$.snapshot.kind')='restaurant_confirmation'
      AND ((json_extract(w.input_json,'$.snapshot.route')='standard' AND w.status IN ('pending','unknown','exhausted'))
        OR (json_extract(w.input_json,'$.snapshot.route')='followup' AND (w.status='unknown' OR (w.status='canceled' AND w.attempt_count=0))))
      AND r.status='confirmed' AND r.customer_version>=json_extract(w.input_json,'$.snapshot.version')
      AND julianday(r.starts_at)=julianday(json_extract(w.input_json,'$.snapshot.startsAt'))
      AND r.guest_count=json_extract(w.input_json,'$.snapshot.guestCount')
      AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=r.id
        AND newer.customer_version>json_extract(w.input_json,'$.snapshot.version') AND newer.valid=1)
      AND w.customer_redaction_requested_at IS NULL
    ) SELECT (
      SELECT COUNT(*) FROM confirmation_due WHERE due_at BETWEEN julianday(?) AND julianday(?)
    )+(
      SELECT COUNT(*) FROM rt_customer_notice_outbox o JOIN rt_stores s ON s.id=o.store_id JOIN rt_reservations r ON r.id=o.reservation_id
      WHERE o.sent_at IS NULL AND o.valid=1 AND NOT EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=o.reservation_id AND newer.customer_version>o.customer_version AND newer.valid=1) AND s.status='active' AND julianday(o.created_at) BETWEEN julianday(?) AND julianday(?)
    ) AS count`).bind(new Date(now-86_400_000).toISOString(),new Date(now-240_000).toISOString(),new Date(now-86_400_000).toISOString(),new Date(now-240_000).toISOString()).first<{count:number}>();
  const reportKey = 'restaurant.customer_notice_overdue_report_after';
  if (overdue?.count) {
    logger.error('restaurant_booking.customer_notice_overdue', {failedCount:overdue.count});
    // 同じ滞留を毎tickでSlackに投稿しない。顧客の値を持たない共有の時刻だけを保存する。
    if (env.SLACK_BOT_TOKEN && env.SLACK_ERROR_CHANNEL_ID) {
      const claimed = await db.prepare(`INSERT INTO platform_settings(key,value) VALUES(?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(platform_settings.value AS INTEGER)<=?`)
        .bind(reportKey,String(now+300_000),now).run();
      if (claimed.meta.changes) {
        const {reportHarnessErrorToSlack} = await import('./codex-slack-relay.js');
        const sent = await reportHarnessErrorToSlack(env,{source:'worker',message:'restaurant_booking.customer_notice_overdue',path:'/api/restaurant-test'})
          .catch(()=>{logger.error('restaurant_booking.customer_notice_report_failed');return false;});
        if(sent)await db.prepare('UPDATE platform_settings SET value=? WHERE key=? AND value=?')
          .bind(String(now+3_600_000),reportKey,String(now+300_000)).run();
      }
    }
  } else {
    await db.prepare('DELETE FROM platform_settings WHERE key=?').bind(reportKey).run();
  }
}

function coursePeriods(json: string | null): RestaurantServicePeriod[] {
  try {
    const list: unknown = JSON.parse(json ?? '[]');
    return Array.isArray(list) ? [...new Set(list.filter((p): p is RestaurantServicePeriod => p === 'lunch' || p === 'dinner'))] : [];
  } catch {
    return [];
  }
}
/** その人数が座れる卓（動いている卓1つ、または全部動いている結合グループ）が店にあるか。臨時休業・予約は見ない。動いている卓が無い店は true（満席の扱いのまま）。 */
async function storeSeatsParty(db: D1Database, storeId: string, count: number): Promise<boolean> {
  const tables = (await db.prepare('SELECT min_capacity,max_capacity,join_group,is_active FROM rt_tables WHERE store_id=?').bind(storeId)
    .all<{ min_capacity: number; max_capacity: number; join_group: string | null; is_active: number }>()).results;
  // 動いている卓が1つも無い店（全部止めた）は人数の問題ではない。今までどおり満席として扱う。
  if (!tables.some((t) => t.is_active === 1)) return true;
  if (tables.some((t) => t.is_active === 1 && t.min_capacity <= count && t.max_capacity >= count)) return true;
  for (const group of new Set(tables.map((t) => t.join_group).filter(Boolean))) {
    const members = tables.filter((t) => t.join_group === group);
    if (members.length < 2 || members.some((t) => t.is_active !== 1)) continue;
    const min = members.reduce((n, t) => n + t.min_capacity, 0), max = members.reduce((n, t) => n + t.max_capacity, 0);
    if (min <= count && max >= count) return true;
  }
  return false;
}
/** コースは同じ店の公開済みの物だけ。未指定は従来の120分。 */
export async function customerCourse(db: D1Database, storeId: string, courseId?: string | null): Promise<import('@line-crm/shared').RestaurantCustomerCourse | null | undefined> {
  if (courseId == null || courseId === '') return null;
  if (typeof courseId !== 'string') return undefined;
  const row = await db.prepare("SELECT id,name,duration_minutes,price,description,allergens_json,service_periods_json FROM rt_menu_items WHERE id=? AND store_id=? AND kind='course' AND status='active'").bind(courseId,storeId).first<{id:string;name:string;duration_minutes:number|null;price:number;description:string|null;allergens_json:string;service_periods_json:string|null}>();
  if (!row || !Number.isSafeInteger(row.duration_minutes) || row.duration_minutes! < 1 || row.duration_minutes! > 1440) return undefined;
  return {id:row.id,name:row.name,durationMinutes:row.duration_minutes!,price:row.price,description:row.description,allergens:JSON.parse(row.allergens_json),servicePeriods:coursePeriods(row.service_periods_json)};
}
