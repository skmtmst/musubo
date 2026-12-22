import { processRestaurantConfirmationDeliveries } from './restaurant-confirmation-delivery.js';
import { reservationAllergyProjection } from './restaurant-reservation-allergies.js';
import { restaurantSeatCapacity } from './restaurant-seat-capacity.js';
import { getBookingAdminSettings } from '@line-crm/db';
import { normalizePhone, phoneProblem, restaurantServicePeriodOfPart } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import type {
  RestaurantCustomerAvailability,
  RestaurantCustomerBooking,
  RestaurantServicePeriod,
} from '@line-crm/shared';
import { closuresForRange, closureAffectsTable, openSeatTables } from './restaurant-closures.js';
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
  return { id:r.id, storeId:r.store_id, startsAt:r.starts_at, endsAt:r.ends_at, guestCount:r.guest_count,
    status:r.status, version:r.customer_version, holdExpiresAt:r.hold_expires_at,
    note:r.note, customerPhone:r.customer_phone ? normalizePhone(r.customer_phone) : null, customerName:r.customer_name,allergyNote:r.allergy_note,allergyState:reservationAllergyProjection(r).allergyState,allergenOverlap:reservationAllergyProjection(r).allergenOverlap,...(typeof r.allergies_json === 'string' ? { allergies: reservationAllergyProjection(r).allergies } : {}),seatType:r.seat_type, courseId:r.course_id ?? null, courseName:r.course_name ?? null };
}
/** 任意欄はUnicodeの文字数で検査。空欄・nullは保存済みの値を消す。 */
export function validCustomerDetails(b: {note?: unknown; customerPhone?: unknown;customerName?:unknown;customerBirthday?:unknown;allergyNote?:unknown}): boolean {
  return (b.note == null || (typeof b.note === 'string' && Array.from(b.note).length <= 200))
    && (b.customerName == null || (typeof b.customerName === 'string' && Array.from(b.customerName).length <= 100 && !!b.customerName.trim()))
    && (b.customerBirthday == null || (typeof b.customerBirthday === 'string' && Array.from(b.customerBirthday).length <= 50))
    && (b.allergyNote == null || (typeof b.allergyNote === 'string' && Array.from(b.allergyNote).length <= 200))
    && (b.customerPhone == null || (typeof b.customerPhone === 'string' && !phoneProblem(b.customerPhone)));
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
  const settings = await getBookingAdminSettings(db, store.line_account_id);
  if (!settings) return null;
  const now = Date.now(),
    today = tzDateStr(store.timezone, new Date(now));
  if (
    date < today ||
    Date.parse(date) - Date.parse(today) > settings.bookingWindowDays * 86400000
  )
    return null;
  const hours = await db
    .prepare(
      'SELECT hours_json,version,late_cancel_after_minutes,late_arrival_message FROM rt_opening_hours_settings WHERE store_id=?',
    )
    .bind(store.id)
    .first<{ hours_json: string; version: number; late_cancel_after_minutes: number | null; late_arrival_message: string | null }>();
  if (!hours) return null;
  // どの卓にも座れない人数は時刻を並べない（満席・キャンセル待ちにすると決して空かない待ちになる）。
  // ただし休業・貸切・定休・営業時間の取得失敗は、その日の理由を先に返す（下で判定してから人数の理由にする）。
  const seatsParty = await storeSeatsParty(db, store.id, count);
  const servicePeriodBoundary = await readServicePeriodBoundary(db, store.id);
  const parsed = JSON.parse(hours.hours_json) as Array<{
    weekday: number;
    periods: Array<{ opensAt: string; closesAt: string }>;
  }>;
  // 接続の有無の判定と写しの読み取りで**同じ1件**を見る（773で互換索引が外れ接続が2件入り得る）。
  const googleConnection = await primaryGoogleConnection(db, store.id);
  const googleProfile = googleConnection ? await connectedGoogleProfile(db, store.id, googleConnection.id) : null;
  if (googleConnection && !googleProfile) return null;
  const minute = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const slots: RestaurantCustomerAvailability['slots'] = [];
  let hasOperatingSlot = false;
  let cutOff = false;
  const eligible = (await db.prepare('SELECT id,seat_type FROM rt_tables WHERE store_id=? AND is_active=1 AND min_capacity<=? AND max_capacity>=?').bind(store.id,count,count).all<{id:string;seat_type:string}>()).results;
  const from = restaurantCivilTime(date,0,store.timezone), to = restaurantCivilTime(date,1440,store.timezone);
  const closures = await closuresForRange(db,store.id,from,to);
  const capacity = await restaurantSeatCapacity(db, store.id, from, new Date(Date.parse(to) + duration * 60000).toISOString(), excludeId);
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
        if (tzDateStr(store.timezone,new Date(startsAt)) !== date) continue;
        hasOperatingSlot = true;
        if (!seatsParty) continue;
        if (Date.parse(startsAt) <= now + settings.cutoffMinutesBefore * 60000) { cutOff = true; continue; }
        let tables = await openSeatTables(
          db,
          store.id,
          startsAt,
          endsAt,
          count,
          !!excludeId,
        );
        if (excludeId) {
          const occupied = (
            await db
              .prepare(
                `SELECT l.table_id FROM rt_reservations JOIN rt_reservation_table_links l ON l.reservation_id=rt_reservations.id WHERE store_id=? AND id<>? AND departed_at IS NULL AND status NOT IN ('cancelled','no_show') AND (status<>'pending' OR hold_expires_at IS NULL OR julianday(hold_expires_at)>julianday('now')) AND julianday(starts_at)<julianday(?) AND julianday(ends_at)>julianday(?) UNION SELECT l.table_id FROM rt_seat_waitlist JOIN rt_seat_waitlist_table_links l ON l.waitlist_id=rt_seat_waitlist.id WHERE store_id=? AND status='invited' AND julianday(hold_expires_at)>julianday('now') AND julianday(starts_at)<julianday(?) AND julianday(ends_at)>julianday(?)`,
              )
              .bind(
                store.id,
                excludeId,
                endsAt,
                startsAt,
                store.id,
                endsAt,
                startsAt,
              )
              .all<{ table_id: string | null }>()
          ).results;
          tables = tables.filter(
            (t) => !(t.tableIds??[t.id]).some(id=>occupied.some((r)=>r.table_id===id)),
          );
        }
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
      hoursVersion: hours.version, holdMinutes: settings.holdMinutes, allocationGuard,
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
  };
}
export async function processRestaurantCustomerNotices(
  env: Env['Bindings'],
  storeId?: string,
): Promise<number> {
  const db = env.DB;
  let count = await processRestaurantConfirmationDeliveries(env, storeId);
  const rows = (
    await db
      .prepare(
        `SELECT o.*,s.line_account_id FROM rt_customer_notice_outbox o JOIN rt_stores s ON s.id=o.store_id JOIN rt_reservations r ON r.id=o.reservation_id WHERE o.sent_at IS NULL AND o.valid=1 AND s.status='active' AND (? IS NULL OR s.id=?) AND (o.lease_until IS NULL OR julianday(o.lease_until)<=julianday('now')) LIMIT 50`,
      )
      .bind(storeId ?? null, storeId ?? null)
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
        "UPDATE rt_customer_notice_outbox SET lease_token=?,lease_until=datetime('now','+5 minutes') WHERE id=? AND sent_at IS NULL AND valid=1 AND (lease_until IS NULL OR julianday(lease_until)<=julianday('now'))",
      )
      .bind(lease, r.id)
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
        })
      ) {
        await db
          .prepare(
            "UPDATE rt_customer_notice_outbox SET sent_at=datetime('now') WHERE id=? AND lease_token=?",
          )
          .bind(r.id, lease)
          .run();
        count++;
      }
    } catch {
      /* 予約を戻さず、同じretry keyで回収 */
    }
  }
  return count;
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
  const row = await db.prepare("SELECT id,name,duration_minutes,price,allergens_json,service_periods_json FROM rt_menu_items WHERE id=? AND store_id=? AND kind='course' AND status='active'").bind(courseId,storeId).first<{id:string;name:string;duration_minutes:number|null;price:number;allergens_json:string;service_periods_json:string|null}>();
  if (!row || !Number.isSafeInteger(row.duration_minutes) || row.duration_minutes! < 1 || row.duration_minutes! > 1440) return undefined;
  return {id:row.id,name:row.name,durationMinutes:row.duration_minutes!,price:row.price,allergens:JSON.parse(row.allergens_json),servicePeriods:coursePeriods(row.service_periods_json)};
}
