import { formatRestaurantCancellationNotice, prepareRestaurantConfirmation, readRestaurantConfirmationContext } from '../services/restaurant-confirmation-delivery.js';
import { restaurantFormBookingAllergies, restaurantFormBookingContact, restaurantFormBookingContactMismatch } from '../services/restaurant-form-booking-contact.js';
import { timingSpan } from '../lib/server-timing.js';
import { jstDateOffset, reservationInstant } from '@line-crm/shared';
import { customerAvailabilityDays } from '../services/restaurant-customer-week.js';
import { restaurantWriteFollowups } from '../services/restaurant-write-followups.js';
import { restaurantRequestD1 } from '../services/restaurant-request-d1.js';
import { refreshedDiningSnapshot } from '../services/restaurant-dining-snapshot.js';
import {accountCustomerLook} from '../services/customer-look.js';
import { ALLERGY_TEXT_MAX, classifyAllergy, sameAllergen, mergeRestaurantReservationAllergies, restaurantReservationAllergiesFromNote, restaurantReservationAllergyLabels, sameRestaurantReservationAllergyAnswer, restaurantReservationAllergiesNoneWithOthers, restaurantReservationAllergyShapeOk, validateRestaurantReservationAllergies, RESTAURANT_RESERVATION_ALLERGY_CODES, type RestaurantReservationAllergy, type RestaurantReservationAllergyRejection } from '@line-crm/shared';
import { reservationAllergyProjection, validateReservationAllergies } from '../services/restaurant-reservation-allergies.js';
import { accountAllergyOptions } from '../services/allergy-options.js';
import { readRestaurantCustomerReservationForm,RestaurantReservationFormError } from '../services/restaurant-reservation-form.js';
import { ageFromBirthday, restaurantReservationAnswerError } from '@line-crm/shared';
import { liffBookingJson, liffBookingInputError } from './liff-booking-response.js';
import { UnexpectedRouteError } from '../lib/unhandled-error.js';
import { normalizePhone, restaurantCourseServesIn } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { identity } from './restaurant-customer-identity.js';
import { restaurantCoursePhoto } from '../services/restaurant-customer-menu.js';
import { registerRestaurantCustomerMenuRoutes } from './restaurant-customer-menu.js';
import { restaurantSeatCapacity, type CapacityExtraGuard } from '../services/restaurant-seat-capacity.js';
import { customerBookingById, withListHoldStates } from '../services/restaurant-customer-hold-state.js';
import { RESTAURANT_CHANGE_RETRY, retryOnceOnRestaurantChange } from '../services/restaurant-change-retry.js';
import { referralCandidates } from '../services/restaurant-referrals.js';
import { collectInputs, parseLayout, normalizeBookingValue } from '@line-crm/shared';
import { respondToRestaurantConfirmation, type RestaurantConfirmationResponse } from '../services/restaurant-confirmations.js';
import { inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono';
import type { Env } from '../worker-env.js';
import {
  DEFAULT_TENANT_ID,
  activeTenantLineAccountSql,
  getBookingAdminSettings,
  getFixedFriendField,
  jstNow,
  validateFriendFieldValue,
} from '@line-crm/db';
import type { RestaurantCustomerHoldInput, RestaurantCustomerConfirmInput } from '@line-crm/shared';
import { restaurantTestEnabled } from '../lib/environment-features.js';
import { dbFor } from '../services/db-router.js';
import { tzDateStr } from '../services/availability.js';
import {
  customerAvailability,
  customerCourse,
  customerBooking,
  validCustomerDetails,
  customerDetailsProblem,
  customerDetailValue,
  processRestaurantCustomerNotices,
  type CustomerStore,
  type CustomerReservationRow,
} from '../services/restaurant-customer-booking.js';
import { isAccountFeatureEnabled } from '@line-crm/db';
import { restaurantOpenForCustomers } from '../services/tenant-features.js';
export const restaurantCustomerBooking = new Hono<Env>();
const CONDITIONS_CHANGED_MESSAGE = 'お店の受付の内容が変わりました。もう一度お選びください。';
function conditionsChanged(c: Context<Env>) {
  return liffBookingJson(c, { success: false, error: 'slot_conflict', reason: 'conditions_changed', message: CONDITIONS_CHANGED_MESSAGE }, 409);
}
/** 選んだ時刻が受けられないとき。理由が満席と分かる時だけ「埋まりました」の slot_conflict、ほかは断定しない。 */
function slotUnavailable(c: Context<Env>, slot: { unavailableReason?: string } | undefined) {
  return slot?.unavailableReason === 'full' ? liffBookingJson(c, { success: false, error: 'slot_conflict' }, 409) : conditionsChanged(c);
}

/** お店の記録とお客さまの「なし」がぶつかった：お店の入力は消さずに断り、記録に残す（お客さまの情報は書かない）。 */
function allergyConflict(c: Context<Env>, result: RestaurantReservationAllergyRejection) {
  if (result.reason === 'none_with_others') logger.warn('restaurant_reservation.allergy_none_conflicts_store_record');
  return allergyRejection(c, result);
}

/** アレルギーを断った理由ごとに code を分ける（候補の変更と、書き方の直し・「なし」の矛盾を取り違えない）。 */
function allergyRejection(c: Context<Env>, result: { reason: keyof typeof RESTAURANT_RESERVATION_ALLERGY_CODES; message: string }) {
  return liffBookingInputError(c, { success:false, error:RESTAURANT_RESERVATION_ALLERGY_CODES[result.reason], message:result.message }, 400, ['allergies']);
}
/**
 * 確定済みの予約へアレルギーをもう一度送った時の確かめ（席の予約・フォームからの予約で同じ）。形は呼ぶ前に確かめる。
 * 送った側の「なし」と品目の混在は 400。保存済みと違えば 409 で、上書きせず保存済みの内容を返す。同じなら null（受付済みとして通す）。
 */
function confirmedAllergyResend(c: Context<Env>, row: CustomerReservationRow, requested: RestaurantReservationAllergy[]): Response | Promise<Response> | null {
  const mixed = restaurantReservationAllergiesNoneWithOthers(requested);
  if (mixed) return allergyRejection(c, mixed);
  const existing = reservationAllergyProjection(row).allergies;
  // 1つずつ種類（なし／品目）→整えた後の文字の順に比べる。保存済みの「なし」＋品目は品目で比べる（初回と同じ送り直しは通す）。
  if (!sameRestaurantReservationAllergyAnswer(requested, existing ?? row.allergy_note)) return liffBookingJson(c, { success:false, error:'request_conflict', savedAllergies: existing ?? null, savedAllergyNote: row.allergy_note ?? null }, 409);
  return null;
}

restaurantCustomerBooking.onError((e, c) => {
  if(String(e).includes('RESTAURANT_FORM_CHANGED'))return liffBookingJson(c,{success:false,error:'reservation_form_changed'},409);
  if(e instanceof RestaurantReservationFormError)return liffBookingJson(c,{success:false,error:'reservation_form_unavailable'},503);
  // 1回読み直しても受付の内容の変更で止まったとき。満席と分からないので断定しない。
  if (RESTAURANT_CHANGE_RETRY.test(String(e))) return conditionsChanged(c);
  if (/customer_table_conflict|customer_duplicate_booking|customer_line_capacity|restaurant_table_conflict|closure_conflict|UNIQUE constraint/.test(String(e))) {
    return liffBookingJson(c, { success: false, error: 'slot_conflict' }, 409);
  }
  throw new UnexpectedRouteError(c, { success: false, error: 'booking_failed' });
});
restaurantCustomerBooking.use('/api/liff/restaurant/*', async (c, next) => {
  if (!restaurantTestEnabled(c.env))
    return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
  c.set('restaurantBaseDb',c.env.DB);
  c.env={...c.env,DB:restaurantRequestD1(c.env.DB)};
  c.header('Cache-Control', 'no-store');
  await timingSpan(c,'restaurant',next);
});
registerRestaurantCustomerMenuRoutes(restaurantCustomerBooking);
async function storeFor(
  c: Context<Env>,
  accountId: string,
  storeId: unknown,
  registeredOnly = false,
): Promise<CustomerStore | null> {
  if (typeof storeId !== 'string') return null;
  if (!registeredOnly && !(await restaurantOpenForCustomers(c.env, accountId))) return null;
  return dbFor(c.env, storeId)
    .prepare(
      `SELECT s.id,s.name,s.timezone,s.line_account_id,COALESCE(a.tenant_id,?) tenant_id FROM rt_stores s JOIN line_accounts a ON a.id=s.line_account_id WHERE s.id=? AND s.line_account_id=? AND s.status='active'`,
    )
    .bind(DEFAULT_TENANT_ID, storeId, accountId)
    .first<CustomerStore>();
}
type CustomerNoticeTarget = {reservationId:string; action:'confirm'|'reschedule'|'cancel'};
async function runCustomerNotices(env: Env['Bindings'], store: CustomerStore, target?: CustomerNoticeTarget) {
  try {
    const started = performance.now();
    await processRestaurantCustomerNotices(env, store.id, target);
    logger.info('restaurant_booking.line_customer_notices_finished', { durationMs: Math.round(performance.now() - started) });
  } catch {
    logger.error('restaurant_booking.send_customer_notice_failed');
  }
}
async function runFollowups(env: Env['Bindings'], store: CustomerStore) {
  try {
    const started = performance.now();
    await restaurantWriteFollowups(env, store.id);
    logger.info('restaurant_booking.workflow_inventory_waitlist_finished', { durationMs: Math.round(performance.now() - started) });
  } catch {
    logger.error('restaurant_booking.workflow_inventory_waitlist_failed');
  }
}
async function finish(c:Context<Env>,store:CustomerStore,target?: CustomerNoticeTarget):Promise<void> {
  const baseDb = c.get('restaurantBaseDb') ?? c.env.DB;
  const noticeEnv = {...c.env, DB:baseDb};
  const followupEnv = {...c.env, DB:restaurantRequestD1(baseDb)};
  let ctx:ExecutionContext|undefined;
  try{ctx=c.executionCtx;}catch{/* Direct in-process callers have no Worker lifetime. */}
  if(!ctx){
    await runCustomerNotices(noticeEnv,store,target);
    await runFollowups(followupEnv,store);
    return;
  }
  // 保存済みの通知を先に登録し、連携とは別のwaitUntilで開始する。
  const afterResponse = new Promise<void>(resolve=>setTimeout(resolve,0));
  ctx.waitUntil(afterResponse.then(()=>runCustomerNotices(noticeEnv,store,target)));
  ctx.waitUntil(afterResponse.then(()=>runFollowups(followupEnv,store)));
}
restaurantCustomerBooking.get('/api/liff/restaurant/link/:token', async (c) => {
  c.header('Cache-Control','private, no-store');
  const self = await identity(c);
  if (self instanceof Response) return self;
  const store = await dbFor(c.env)
    .prepare(
      `SELECT s.id,s.name,s.timezone,s.line_account_id,(SELECT tenant_id FROM line_accounts WHERE id=s.line_account_id) tenant_id FROM rt_reservation_links l JOIN rt_stores s ON s.id=l.store_id WHERE l.token=? AND s.line_account_id=? AND s.status='active'`,
    )
    .bind(c.req.param('token'), self.accountId)
    .first<CustomerStore>();
  if(!store)return liffBookingJson(c,{success:false,error:'not_found'},404);
  const db=dbFor(c.env,store.id);
  const formReady=readRestaurantCustomerReservationForm(db,store.id,self.accountId);
  // アレルギーの候補は管理画面・友だち情報と同じアカウントの一覧。店の情報と同じ往復で返す。
  // 読めない時は候補を返さず（画面は選んだ物を「そのほか」として送り直せる）、予約の画面は開く。
  const allergyReady=accountAllergyOptions(dbFor(c.env),store.line_account_id).then(result=>result.options,()=>{logger.warn('restaurant_booking.allergy_options_unavailable');return undefined;});
  if(c.req.query('initial')==='1'){
    // 予約一覧は空きの計算を待たない。予約変更・新規予約に進んだ時に週の空きを読む。
    if(c.req.query('mine')==='1' && c.req.query('mineOnly')==='1') {
      const [{form:reservationForm},courses,bookings,settings,allergyOptions]=await Promise.all([formReady,customerCourses(c,store),customerBookings(db,store.id,self.uid),getBookingAdminSettings(db,store.line_account_id),allergyReady]);
      if(!settings)return liffBookingJson(c,{success:false,error:'not_found'},404);
      return liffBookingJson(c,{success:true,data:{id:store.id,name:store.name,timezone:store.timezone,reservationForm,allergyOptions,initial:{dates:[],courses,availability:[],bookings,mineOnly:true,cancelDeadlineMinutesBefore:settings.cancelDeadlineMinutesBefore}}});
    }
    const today=tzDateStr(store.timezone,new Date()),requested=c.req.query('date');
    const selected=requested&&/^\d{4}-\d{2}-\d{2}$/.test(requested)&&requested>=today&&Number.isFinite(Date.parse(requested))?requested:today;
    const start=selected>jstDateOffset(6,new Date(today+'T03:00:00Z'))?jstDateOffset(-6,new Date(selected+'T03:00:00Z')):today;
    const dates=Array.from({length:7},(_,i)=>jstDateOffset(i,new Date(start+'T03:00:00Z')));
    const [{form:reservationForm},courses,availability,bookings,allergyOptions]=await Promise.all([formReady,customerCourses(c,store),customerAvailabilityDays(db,store,dates,Number(c.req.query('guestCount')??2)),c.req.query('mine')==='1'?customerBookings(db,store.id,self.uid):Promise.resolve(undefined),allergyReady]);
    return liffBookingJson(c,{success:true,data:{id:store.id,name:store.name,timezone:store.timezone,reservationForm,allergyOptions,initial:{dates,courses,availability,bookings}}});
  }
  const [{form:reservationForm},allergyOptions]=await Promise.all([formReady,allergyReady]);
  return liffBookingJson(c,{success:true,data:{id:store.id,name:store.name,timezone:store.timezone,reservationForm,allergyOptions}});
});
restaurantCustomerBooking.get('/api/liff/restaurant/availability/week',async c=>{
  const dates=(c.req.query('dates')??'').split(',');
  if(dates.length<1||dates.length>8||new Set(dates).size!==dates.length||dates.some(d=>!/^\d{4}-\d{2}-\d{2}$/.test(d)))return liffBookingJson(c,{success:false,error:'invalid_dates'},400);
  const self=await identity(c);if(self instanceof Response)return self;
  const store=await storeFor(c,self.accountId,c.req.query('storeId'));
  if(!store)return liffBookingJson(c,{success:false,error:'not_found'},404);
  const data=await customerAvailabilityDays(dbFor(c.env,store.id),store,dates,Number(c.req.query('guestCount')),c.req.query('courseId'));
  return liffBookingJson(c,{success:true,data});
});
restaurantCustomerBooking.get(
  '/api/liff/restaurant/availability',
  async (c) => {
    const self = await identity(c);
    if (self instanceof Response) return self;
    const store = await storeFor(c, self.accountId, c.req.query('storeId'));
    if (!store) return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
    const result = await customerAvailability(
      dbFor(c.env, store.id),
      store,
      c.req.query('date') ?? '',
      Number(c.req.query('guestCount')),
      undefined,
      c.req.query('courseId'),
    );
    const {look}=await accountCustomerLook(c.env.DB,self.accountId);
    if(result && look.showFullSlots===false){result.data.slots=result.data.slots.filter(slot=>slot.available || slot.unavailableReason && slot.unavailableReason!=='full');if(result.data.unavailableReason==='full')delete result.data.unavailableReason;}
    return result
      ? liffBookingJson(c, { success: true, data: result.data })
      : liffBookingJson(c,
          { success: false, error: 'invalid_date_or_unconfigured_hours' },
          400,
        );
  },
);
restaurantCustomerBooking.post('/api/liff/restaurant/holds', inputJsonBoundary(), retryOnceOnRestaurantChange(async (c: Context<Env>) => {
  const self = await identity(c);
  if (self instanceof Response) return self;
  const body = await c.req
    .json<RestaurantCustomerHoldInput>()
    .catch(() => null);
  if (
    !body ||
    !validCustomerDetails(body) ||
    typeof body.startsAt !== 'string' ||
    !Number.isFinite(Date.parse(body.startsAt)) ||
    !Number.isInteger(body.guestCount) ||
    body.guestCount < 1 ||
    body.guestCount > 100 ||
    typeof body.requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{8,128}$/.test(body.requestId) ||
    (typeof body.customerBirthday === 'string' && body.customerBirthday.trim() !== '' && ageFromBirthday(body.customerBirthday.trim()) === null)
  )
    return liffBookingInputError(c, { success: false, error: 'invalid_hold' }, 400, ["note","customerPhone","customerBirthday","startsAt","guestCount","requestId"]);
  const store = await storeFor(c, self.accountId, body.storeId);
  if (!store) return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
  if (body.allergies !== undefined && body.allergyNote !== undefined) return liffBookingInputError(c, {success:false,error:'invalid_customer_details'}, 400, ['allergies']);
  const holdAllergies = body.allergies === undefined ? null : await validateReservationAllergies(dbFor(c.env), store.id, body.allergies);
  if (holdAllergies && !holdAllergies.ok) return allergyRejection(c, holdAllergies);
  const db = dbFor(c.env, store.id),
    startsAt = new Date(body.startsAt).toISOString();
  const [course,old] = await Promise.all([customerCourse(db,store.id,body.courseId),db
    .prepare(
      'SELECT *, (SELECT seat_type FROM rt_tables t WHERE t.id=rt_reservations.table_id AND t.store_id=rt_reservations.store_id) AS seat_type, (SELECT name FROM rt_menu_items m WHERE m.id=rt_reservations.course_id AND m.store_id=rt_reservations.store_id) AS course_name FROM rt_reservations WHERE store_id=? AND line_uid=? AND customer_request_id=?',
    )
    .bind(store.id, self.uid, body.requestId)
    .first<CustomerReservationRow>()]);
  if (course === undefined) return liffBookingInputError(c,{success:false,error:'invalid_course'},400,['courseId']);
  if (old) {
    if (
      old.note !== customerDetailValue(body.note) ||
      (body.customerName!==undefined&&old.customer_name!==customerDetailValue(body.customerName)) ||
      (body.allergyNote!==undefined&&old.allergy_note!==customerDetailValue(body.allergyNote)) ||
      (holdAllergies?.ok && JSON.stringify(holdAllergies.values) !== old.allergies_json) ||
      (normalizePhone(old.customer_phone ?? '') || null) !== (normalizePhone(body.customerPhone ?? '') || null) ||
      old.starts_at !== startsAt ||
      old.guest_count !== body.guestCount ||
      (old.course_id ?? null) !== (body.courseId || null) ||
      old.status === 'cancelled' ||
      (old.status === 'pending' && !old.hold_expires_at)
    )
      return liffBookingJson(c, { success: false, error: 'request_conflict' }, 409);
    if(old.status!=='pending'||Date.parse(reservationInstant(old.hold_expires_at!))>Date.now())return liffBookingJson(c, { success: true, data: customerBooking(old) });
  }
  const result = await customerAvailability(
      db,
      store,
      tzDateStr(store.timezone, new Date(startsAt)),
      body.guestCount,
      undefined,
      body.courseId,
    ),
    offered = result?.data.slots.find((s) => s.startsAt === startsAt),
    slot = offered?.available ? offered : undefined;
  if (!result || !slot)
    return slotUnavailable(c, offered);
  // 店の営業時間の区切りで決めた枠の時間帯に、そのコースを出せるか（区切りの無い店は止めない）。
  if (!restaurantCourseServesIn(course, slot.servicePeriod)) return liffBookingJson(c,{success:false,error:'course_period_unavailable'},409);
  const rulesGuard = result.bookingRulesGuard(startsAt);
  if (!rulesGuard) return conditionsChanged(c);
  const capacity = result.capacity;
  const assignedTable = capacity.select({ startsAt, endsAt: slot.endsAt, guestCount: body.guestCount });
  if (!assignedTable) return liffBookingJson(c, { success: false, error: 'slot_conflict' }, 409);
  const id = crypto.randomUUID(), tableId = capacity.settings.enabled ? assignedTable.id : null;
  const expires = new Date(
    Math.min(Date.now() + result.holdMinutes * 60000, Date.parse(startsAt)),
  ).toISOString();
  if(old){
    const [,,refreshed]=await capacity.commit([result.allocationGuard,db.prepare(`UPDATE rt_reservations SET confirmation_revision=confirmation_revision+1, starts_at=?,ends_at=?,table_id=?,hold_expires_at=?,customer_version=customer_version+1,updated_at=datetime('now') WHERE id=? AND customer_version=? AND status='pending' AND julianday(hold_expires_at)<=julianday('now') AND EXISTS(SELECT 1 FROM rt_opening_hours_settings WHERE store_id=? AND version=?) AND (? IS NULL OR EXISTS(SELECT 1 FROM rt_menu_items WHERE id=? AND store_id=? AND status='active' AND kind='course' AND duration_minutes=?)) AND EXISTS(SELECT 1 FROM rt_tables WHERE id=? AND store_id=? AND is_active=1)`).bind(startsAt,slot.endsAt,tableId,expires,old.id,old.customer_version,store.id,result.hoursVersion,body.courseId||null,body.courseId||null,store.id,course?.durationMinutes??null,assignedTable.id,store.id)],[rulesGuard]);
    if(!refreshed.meta.changes)return liffBookingJson(c, {success:false,error:'version_conflict'},409);
    const row=await db.prepare('SELECT *,NULL seat_type FROM rt_reservations WHERE id=?').bind(old.id).first<CustomerReservationRow>();
    return liffBookingJson(c, {success:true,data:customerBooking(row!)});
  }
  // 営業時間を読んだ版と同じときだけ作る。席・本人・残枠はDBトリガーでも守る。
  await capacity.commit([result.allocationGuard,db
    .prepare(
      `INSERT INTO rt_reservations(id,store_id,source,external_id,customer_name,line_uid,guest_count,starts_at,ends_at,table_id,status,hold_expires_at,customer_request_id,note,customer_phone,course_id,allergy_note${holdAllergies?.ok ? ',allergies_json' : ''}) SELECT ?,?,'line',?,?,?,?,?,?,?,'pending',?,?,?,?,?,?${holdAllergies?.ok ? ',?' : ''} WHERE EXISTS(SELECT 1 FROM rt_opening_hours_settings WHERE store_id=? AND version=?) AND (? IS NULL OR EXISTS(SELECT 1 FROM rt_menu_items WHERE id=? AND store_id=? AND status='active' AND kind='course' AND duration_minutes=?)) AND EXISTS(SELECT 1 FROM rt_tables WHERE id=? AND store_id=? AND is_active=1)`,
    )
    .bind(
      id,
      store.id,
      `customer:${id}`,
      customerDetailValue(body.customerName)??self.friendName,
      self.uid,
      body.guestCount,
      startsAt,
      slot.endsAt,
      tableId,
      expires,
      body.requestId,
      customerDetailValue(body.note),
      (normalizePhone(body.customerPhone ?? '') || null),
      body.courseId || null,
      holdAllergies?.ok ? restaurantReservationAllergyLabels(holdAllergies.values).join('、') || null : customerDetailValue(body.allergyNote),
      ...(holdAllergies?.ok ? [JSON.stringify(holdAllergies.values)] : []),
      store.id,
      result.hoursVersion,
      body.courseId || null, body.courseId || null, store.id, course?.durationMinutes ?? null,
      assignedTable.id, store.id,
    )],[rulesGuard]);
  const saved = await db
    .prepare('SELECT *, (SELECT seat_type FROM rt_tables t WHERE t.id=rt_reservations.table_id AND t.store_id=rt_reservations.store_id) AS seat_type, (SELECT name FROM rt_menu_items m WHERE m.id=rt_reservations.course_id AND m.store_id=rt_reservations.store_id) AS course_name FROM rt_reservations WHERE id=?')
    .bind(id)
    .first<CustomerReservationRow>();
  // 営業時間の版・コース・卓の条件で入らなかった＝読んだ後に変わった。1回だけ読み直す。
  if (!saved) throw new Error('RESTAURANT_HOURS_CHANGED');
  return liffBookingJson(c, { success: true, data: customerBooking(saved) }, 201);
}));
async function customerBookings(db:D1Database,storeId:string,uid:string){
  const rows = (
      await db
        .prepare(
          'SELECT *, (SELECT seat_type FROM rt_tables t WHERE t.id=rt_reservations.table_id AND t.store_id=rt_reservations.store_id) AS seat_type, (SELECT name FROM rt_menu_items m WHERE m.id=rt_reservations.course_id AND m.store_id=rt_reservations.store_id) AS course_name FROM rt_reservations WHERE store_id=? AND line_uid=? ORDER BY julianday(starts_at) DESC LIMIT 100',
        )
        .bind(storeId,uid)
        .all<CustomerReservationRow>()
    ).results;
  return rows.map(customerBooking);
}
restaurantCustomerBooking.get(
  '/api/liff/restaurant/reservations',
  async (c) => {
    const self = await identity(c);
    if (self instanceof Response) return self;
    const store = await storeFor(c, self.accountId, c.req.query('storeId'), true);
    if (!store) return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
    // id を付けた時は本人のその店の1件だけ（一覧の100件に載らない仮押さえも確かめられる）。
    const id = c.req.query('id'), db = dbFor(c.env, store.id);
    const rows = id === undefined ? await withListHoldStates(db, store.id, self.uid, await customerBookings(db, store.id, self.uid)) : await customerBookingById(db, store.id, self.uid, id);
    return liffBookingJson(c, { success: true, data: rows });
  },
);
function acceptReferral(db:D1Database,referralId:string,storeId:string,reservationId:string,uid:string,version:number) {
  return db.prepare(`UPDATE rt_reservation_referrals SET accepted_at=COALESCE(accepted_at,datetime('now')) WHERE id=? AND target_store_id=?
    AND EXISTS(SELECT 1 FROM rt_reservations WHERE id=? AND store_id=? AND line_uid=? AND customer_version=? AND status='confirmed')
    AND EXISTS(SELECT 1 FROM rt_store_group_members m JOIN rt_store_group_members n ON n.group_id=m.group_id JOIN rt_stores s ON s.id=m.store_id JOIN rt_stores t ON t.id=n.store_id JOIN rt_store_groups g ON g.id=m.group_id WHERE m.store_id=source_store_id AND n.store_id=target_store_id AND m.referral_enabled=1 AND n.referral_enabled=1 AND s.organization_id=t.organization_id AND s.organization_id=g.organization_id)`)
    .bind(referralId,storeId,reservationId,storeId,uid,version);
}
for (const action of ['confirm', 'cancel', 'reschedule'] as const) {
  restaurantCustomerBooking.post(
    `/api/liff/restaurant/reservations/:id/${action}`,
    retryOnceOnRestaurantChange(async (c: Context<Env>) => {
      const self = await identity(c);
      if (self instanceof Response) return self;
      const b = await c.req
        .json<RestaurantCustomerConfirmInput & {startsAt?: string; guestCount?: number; courseId?: string | null}>()
        .catch(() => null);
      if (
        !b ||
        !Number.isSafeInteger(b.expectedVersion) ||
        b.expectedVersion < 1
      )
        return liffBookingInputError(c, { success: false, error: 'expected_version_required' }, 400, ["expectedVersion"]);
      const detailsProblem = action === 'confirm' ? customerDetailsProblem(b) : null;
      if (detailsProblem) return liffBookingInputError(c, {success:false,error:'invalid_customer_details',message:detailsProblem.message}, 400, [detailsProblem.field]);
      if (action !== 'confirm' && (b.allergies !== undefined || b.customerBirthday !== undefined)) return liffBookingInputError(c, {success:false,error:'invalid_customer_details'}, 400, [b.allergies !== undefined ? 'allergies' : 'customerBirthday']);
      const db = dbFor(c.env);
      const [row,settings]=await Promise.all([db
          .prepare(
            `SELECT r.*,s.name customer_store_name,s.timezone customer_store_timezone,(SELECT tenant_id FROM line_accounts WHERE id=s.line_account_id) customer_store_tenant_id, (SELECT seat_type FROM rt_tables t WHERE t.id=r.table_id AND t.store_id=r.store_id) AS seat_type, (SELECT name FROM rt_menu_items m WHERE m.id=r.course_id AND m.store_id=r.store_id) AS course_name FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id WHERE r.id=? AND r.line_uid=? AND s.line_account_id=? AND s.status='active' AND r.customer_request_id IS NOT NULL`,
          )
          .bind(c.req.param('id'), self.uid, self.accountId)
          .first<CustomerReservationRow & {customer_store_name:string;customer_store_timezone:string;customer_store_tenant_id:string}>(),getBookingAdminSettings(db,self.accountId)]);
      if (!row) return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
      const store:CustomerStore={id:row.store_id,name:row.customer_store_name,timezone:row.customer_store_timezone,tenant_id:row.customer_store_tenant_id??DEFAULT_TENANT_ID,line_account_id:self.accountId};
      const existingAllergies = reservationAllergyProjection(row).allergies;
      const legacyNote = !existingAllergies ? row.allergy_note?.trim() || null : null;
      const legacyPreserved = action === 'confirm' && !!legacyNote && b.allergies === undefined;
      if (action === 'confirm' && b.allergies !== undefined && b.allergyNote !== undefined) return liffBookingInputError(c, {success:false,error:'invalid_customer_details'}, 400, ['allergies']);
      // 入力の形は、確定済みかどうかより先に確かめる（形が違えば保存せずに 400）。
      if (action === 'confirm' && b.allergies !== undefined && !restaurantReservationAllergyShapeOk(b.allergies)) return allergyRejection(c, { reason:'invalid', message:'アレルギーを確認してください' });
      // 確定済みの予約へもう一度送った時は、追加する時点で「お店に入っている答え」と「今送った答え」を比べる。
      // 少ない・多い・全部なし（空の配列）のどれでも、違えば上書きせずに受付済みと保存済みの内容を返す。
      if (action === 'confirm' && row.status === 'confirmed' && b.allergies !== undefined) {
        // 形は上で確かめ済み。混在は 400、保存済みと違えば 409（フォームからの予約と同じ関数）。
        const resend = confirmedAllergyResend(c, row, b.allergies as RestaurantReservationAllergy[]);
        if (resend) return resend;
      }
      const requestedAllergies = action === 'confirm' && row.status !== 'confirmed' && b.allergies !== undefined ? await validateReservationAllergies(dbFor(c.env), row.store_id, b.allergies, existingAllergies?.filter(item => item.kind === 'option').map(item => item.value) ?? [], row.allergies_json == null ? row.allergy_note?.trim() : undefined, existingAllergies?.filter(item => item.kind === 'other').map(item => item.value) ?? []) : null;
      if (requestedAllergies && !requestedAllergies.ok) return allergyRejection(c, requestedAllergies);
      let mergedAllergies: RestaurantReservationAllergy[] | null = existingAllergies;
      if (requestedAllergies?.ok) {
        // お店が先に記録した品目を守る。「なし」と品目の矛盾は止める（安全側）。
        const merged = mergeRestaurantReservationAllergies(existingAllergies ?? restaurantReservationAllergiesFromNote(row.allergy_note), requestedAllergies.values);
        if (!merged.ok) return allergyConflict(c, merged);
        mergedAllergies = merged.values;
      }
      // 前の画面の文字（allergyNote）も、すでに入っている答えがある時は同じ整え方・同じ足し合わせ（排他と重複）を通す。
      if (action === 'confirm' && b.allergyNote !== undefined && (existingAllergies || legacyPreserved)) {
        const text = customerDetailValue(b.allergyNote);
        if (text) {
          const base = existingAllergies ?? restaurantReservationAllergiesFromNote(legacyNote);
          // 前の画面の自由記述は今までどおり200文字まで。読み取れるか・排他・重複は選択式と同じ関数で見る。
          const checked = validateRestaurantReservationAllergies(restaurantReservationAllergiesFromNote(text), [], undefined, [], { otherMax: 200 });
          if (!checked.ok) return allergyRejection(c, checked);
          const merged = mergeRestaurantReservationAllergies(base, checked.values);
          if (!merged.ok) return allergyConflict(c, merged);
          if (JSON.stringify(merged.values) !== JSON.stringify(base)) mergedAllergies = merged.values;
        }
      }
      const mergedAllergyNote = mergedAllergies ? restaurantReservationAllergyLabels(mergedAllergies).join('、') || null : null;
      if (action === 'confirm' && row.status === 'confirmed' && (requestedAllergies || mergedAllergies) && !existingAllergies) return liffBookingJson(c, { success:false, error:'request_conflict' }, 409);
      if (action === 'confirm' && row.status === 'confirmed' && existingAllergies && JSON.stringify(mergedAllergies) !== JSON.stringify(existingAllergies)) return liffBookingJson(c, { success:false, error:'request_conflict' }, 409);

      if (action === 'confirm' && typeof b.customerBirthday === 'string' && b.customerBirthday.trim() && ageFromBirthday(b.customerBirthday.trim()) === null) {
        return liffBookingInputError(c, { success: false, error: 'invalid_reservation_answers', message: '生年月日は過去の存在する日付で入力してください' }, 400, ['customerBirthday']);
      }

      if (
        (action === 'confirm' && row.status === 'confirmed') ||
        (action === 'cancel' && row.status === 'cancelled')
      ) {
        if (action === 'confirm' && ((b.note !== undefined && customerDetailValue(b.note)!==row.note) || (b.customerPhone !== undefined && (normalizePhone(b.customerPhone ?? '') || null)!==(normalizePhone(row.customer_phone ?? '') || null)) || (b.customerName!==undefined&&customerDetailValue(b.customerName)!==row.customer_name) || (b.allergyNote!==undefined && !existingAllergies && !legacyPreserved && customerDetailValue(b.allergyNote)!==row.allergy_note))) return liffBookingJson(c, {success:false,error:'request_conflict'},409);
        if(action==='confirm' && typeof b.referralId==='string') await acceptReferral(db,b.referralId,store.id,row.id,self.uid,row.customer_version).run();
        await finish(c, store, {reservationId:row.id, action});
        return liffBookingJson(c, { success: true, data: customerBooking(row) });
      }
      const [formSnapshot]=await Promise.all([
        action==='confirm'?readRestaurantCustomerReservationForm(db,store.id,self.accountId):Promise.resolve(null),
        action==='confirm'?customerCourse(db,store.id,row.course_id):Promise.resolve(null),
      ]);
      const form=formSnapshot?.form;
      if(form){
        if((b.expectedFormVersion??0)!==form.version)return liffBookingJson(c,{success:false,error:'reservation_form_changed'},409);
        const problem=restaurantReservationAnswerError(form.definition,{customerName:b.customerName===undefined?row.customer_name:b.customerName,customerPhone:b.customerPhone===undefined?row.customer_phone:b.customerPhone,customerBirthday:b.customerBirthday,allergies:mergedAllergies ?? (b.allergyNote===undefined&&!row.allergy_note?.trim() ? [] : undefined),allergyNote:mergedAllergies ? undefined : legacyPreserved ? (customerDetailValue(b.allergyNote) || 'あり') : b.allergyNote===undefined?row.allergy_note:b.allergyNote,note:b.note===undefined?row.note:b.note});
        if(problem)return liffBookingInputError(c,{success:false,error:'invalid_reservation_answers',message:problem},400,['customerName','customerPhone','customerBirthday','allergyNote','note']);
      }
      if (row.customer_version !== b.expectedVersion)
        return liffBookingJson(c, { success: false, error: 'version_conflict' }, 409);
      if (
        action === 'confirm' &&
        (row.status !== 'pending' ||
          !row.hold_expires_at ||
          Date.parse(reservationInstant(row.hold_expires_at)) <= Date.now())
      )
        return liffBookingJson(c, { success: false, error: 'hold_expired' }, 409);
      if (
        action !== 'confirm' &&
        !['pending', 'confirmed'].includes(row.status)
      )
        return liffBookingJson(c, { success: false, error: 'state_conflict' }, 409);
      if (!settings) return liffBookingJson(c, { success: false, error: 'not_found' }, 404);
      if (
        action !== 'confirm' &&
        Date.now() >=
          Date.parse(reservationInstant(row.starts_at)) -
            settings.cancelDeadlineMinutesBefore * 60000
      )
        return liffBookingJson(c, { success: false, error: 'self_deadline_passed' }, 403);
      let availabilityCapacity: Awaited<ReturnType<typeof restaurantSeatCapacity>> | null = null;
      let allocationGuard: D1PreparedStatement | null = null;
      let rulesGuard: CapacityExtraGuard | null = null;
      let starts = reservationInstant(row.starts_at),
        ends = reservationInstant(row.ends_at),
        table = row.table_id,
        seatType = row.seat_type,
        count = row.guest_count,
        courseId = row.course_id ?? null,
        hoursVersion: number | null = null;
      if (action === 'reschedule') {
        if (
          row.status !== 'confirmed' ||
          typeof b.startsAt !== 'string' ||
          !Number.isFinite(Date.parse(b.startsAt)) ||
          !Number.isInteger(b.guestCount) ||
          !b.guestCount ||
          b.guestCount < 1 ||
          b.guestCount > 100
        )
          return liffBookingInputError(c, { success: false, error: 'invalid_change' }, 400, ["startsAt","guestCount"]);
        courseId = b.courseId === undefined ? courseId : b.courseId;
        starts = new Date(b.startsAt).toISOString();
        count = b.guestCount;
        const available = await customerAvailability(
            db,
            store,
            tzDateStr(store.timezone, new Date(starts)),
            count,
            row.id,
            courseId,
          ),
          offered = available?.data.slots.find((s) => s.startsAt === starts),
          slot = offered?.available ? offered : undefined;
        if (!slot || !available)
          return slotUnavailable(c, offered);
        if (!restaurantCourseServesIn(await customerCourse(db, store.id, courseId), slot.servicePeriod))
          return liffBookingJson(c, { success: false, error: 'course_period_unavailable' }, 409);
        rulesGuard = available.bookingRulesGuard(starts);
        if (!rulesGuard) return conditionsChanged(c);
        ends = slot.endsAt;
        hoursVersion = available.hoursVersion;
        allocationGuard = available.allocationGuard;
        availabilityCapacity = available.capacity;
      }
      let confirmationContext:Awaited<ReturnType<typeof readRestaurantConfirmationContext>>|undefined;
      if(action==='confirm'){
        const [available,prepared]=await Promise.all([
          customerAvailability(db,store,tzDateStr(store.timezone,new Date(starts)),count,row.id,courseId),
          readRestaurantConfirmationContext(db,{accountId:self.accountId,storeId:store.id}),
        ]);
        confirmationContext=prepared;
        const confirmSlot=available?.data.slots.find(s=>s.startsAt===starts && s.available && s.endsAt===ends);
        if(!available||!confirmSlot)return liffBookingJson(c, {success:false,error:'slot_conflict'},409);
        // 仮押さえのあとにコースの出す時間帯が変わっても、確定で確かめ直す。
        if(!restaurantCourseServesIn(await customerCourse(db,store.id,courseId),confirmSlot.servicePeriod))return liffBookingJson(c, {success:false,error:'course_period_unavailable'},409);
        hoursVersion=available.hoursVersion;
        allocationGuard=available.allocationGuard;
        availabilityCapacity=available.capacity;
      }
      const capacity = action === 'cancel' ? null : availabilityCapacity!;
      if (capacity) {
        const free = capacity.select({ startsAt: starts, endsAt: ends, guestCount: count, tableId: action === 'confirm' ? table : null });
        if (!free) return liffBookingJson(c, { success: false, error: 'slot_conflict' }, 409);
        if (action === 'reschedule') { table = capacity.settings.enabled ? free.id : null; seatType = table ? free.seatType ?? null : null; }
      }
      const next = {
        ...row,
        note: action === 'confirm' && b.note !== undefined ? customerDetailValue(b.note) : row.note,
        customer_name:action==='confirm'&&b.customerName!==undefined?customerDetailValue(b.customerName)!:row.customer_name,
        allergy_note: action==='confirm' && mergedAllergies ? mergedAllergyNote : legacyPreserved ? row.allergy_note : action==='confirm'&&b.allergyNote!==undefined?customerDetailValue(b.allergyNote):row.allergy_note,
        allergies_json: action === 'confirm' && mergedAllergies ? JSON.stringify(mergedAllergies) : row.allergies_json,
        customer_phone: action === 'confirm' && b.customerPhone !== undefined ? (normalizePhone(b.customerPhone ?? '') || null) : row.customer_phone,
        status: action === 'cancel' ? 'cancelled' : 'confirmed',
        starts_at: starts,
        ends_at: ends,
        table_id: table,
        seat_type: seatType,
        guest_count: count,
        course_id: courseId,
        customer_version: row.customer_version + 1,
        hold_expires_at: null,
      };
      // だれの答えかは、値が変わったかではなく、お客さまが答えを送ったかで決める（お店が足した物と同じ答えもお客さまの答え）。
      const saidAllergies = requestedAllergies?.ok ? requestedAllergies.values.map(item => item.value) : typeof b.allergyNote === 'string' ? customerDetailValue(b.allergyNote) : null;
      const answeredAllergies = action === 'confirm' && (classifyAllergy(saidAllergies).state !== 'unset' || next.allergy_note !== row.allergy_note)
        ? { by: 'customer' as const, row, next, said: saidAllergies } : null;
      const birthdayEnabled = action === 'confirm' && form?.definition.fields.find((field) => field.id === 'birthday')?.enabled !== false;
      const rawBirthday = birthdayEnabled && typeof b.customerBirthday === 'string' ? b.customerBirthday.trim() : '';
      let birthdayWrite: { fieldId: string; value: string } | null = null;
      if (rawBirthday) {
        const birthdayField = await getFixedFriendField(db, 'birthday');
        if (!birthdayField) throw new Error('fixed_birthday_field_missing');
        const checkedBirthday = validateFriendFieldValue(birthdayField, rawBirthday);
        if (!checkedBirthday.ok) {
          return liffBookingInputError(c, { success: false, error: 'invalid_reservation_answers', message: checkedBirthday.error }, 400, ['customerBirthday']);
        }
        if (checkedBirthday.value && self.friendId) {
          birthdayWrite = { fieldId: birthdayField.id, value: checkedBirthday.value };
        }
      }
      // リンクの補完・送信用SQLの組み立ては、空き・コース・席・入力の検査後だけ。
      const confirmation=action==='confirm'?await prepareRestaurantConfirmation(db,{
        accountId:self.accountId,storeId:store.id,storeName:store.name,timezone:store.timezone,
        reservationId:row.id,version:next.customer_version,startsAt:starts,guestCount:count,to:self.uid,courseName:row.course_name,
      },confirmationContext):null;
      const commit = capacity ? (statements: D1PreparedStatement[]) => capacity.commit(statements, rulesGuard ? [rulesGuard] : []) : db.batch.bind(db);
      const results = await commit([
        ...(formSnapshot?[formSnapshot.guard]:[]),
        ...(allocationGuard?[allocationGuard]:[]),
        db
          .prepare(
            `UPDATE rt_reservations SET confirmation_revision = confirmation_revision + 1, status=?,starts_at=?,ends_at=?,table_id=?,guest_count=?,note=?,customer_phone=?,customer_name=?,allergy_note=?${mergedAllergies && action === 'confirm' ? ',allergies_json=?' : ''},course_id=?${action==='cancel'?'':",dining_snapshot_json=json_set(?, '$.courseAllergens',json(COALESCE((SELECT allergens_json FROM rt_menu_items WHERE id=? AND store_id=?),'[]')))"},customer_version=customer_version+1,hold_expires_at=NULL,updated_at=datetime('now') WHERE id=? AND line_uid=? AND customer_version=? AND status=? AND (? IS NULL OR EXISTS(SELECT 1 FROM rt_opening_hours_settings WHERE store_id=? AND version=?)) AND (?<>'confirm' OR julianday(hold_expires_at)>julianday('now')) AND (?='cancel' OR ? IS NULL OR EXISTS(SELECT 1 FROM rt_menu_items WHERE id=? AND store_id=? AND status='active' AND kind='course' AND duration_minutes=?))`,
          )
          .bind(
            next.status,
            starts,
            ends,
            table,
            count,
            next.note,
            next.customer_phone,
            next.customer_name,next.allergy_note,
            ...(mergedAllergies && action === 'confirm' ? [JSON.stringify(mergedAllergies)] : []),
            courseId, ...(action==='cancel'?[]:[refreshedDiningSnapshot(row.dining_snapshot_json,{allergy_note:next.allergy_note,guest_count:count,course_id:courseId},answeredAllergies),courseId,store.id]),
            row.id,
            self.uid,
            b.expectedVersion,
            row.status,
            hoursVersion,
            store.id,
            hoursVersion,
            action,
            action, courseId, courseId, store.id, Math.round((Date.parse(reservationInstant(ends))-Date.parse(reservationInstant(starts)))/60000),
          ),
        // UPDATEが0件なら別の版への通知は作らない。
        confirmation ?? db
          .prepare(
            `INSERT OR IGNORE INTO rt_customer_notice_outbox(id,store_id,reservation_id,customer_version,line_uid,message,retry_key) SELECT ?,?,?,?,?,?,? WHERE changes()=1`,
          )
          .bind(
            `restaurant-customer:${row.id}:${next.customer_version}`,
            store.id,
            row.id,
            next.customer_version,
            self.uid,
            action === 'cancel'
              ? formatRestaurantCancellationNotice({
                  storeName: store.name,
                  timezone: store.timezone,
                  startsAt: starts,
                  guestCount: count,
                })
              : `${store.name}の予約を${action === 'confirm' ? '確定' : '変更'}しました。\n${new Intl.DateTimeFormat('ja-JP', { timeZone: store.timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(starts))}\n${count}名\n変更・取り消しはLINEの予約ページから行えます。`,
            crypto.randomUUID(),
          ),
        ...(action!=='confirm'?[db.prepare(`UPDATE rt_customer_notice_outbox SET valid=0
          WHERE reservation_id=? AND customer_version<? AND sent_at IS NULL AND valid=1
            AND EXISTS(SELECT 1 FROM rt_customer_notice_outbox newer WHERE newer.reservation_id=? AND newer.customer_version=? AND newer.valid=1)`)
          .bind(row.id,next.customer_version,row.id,next.customer_version)]:[]),
        ...(action==='confirm' && typeof b.referralId==='string' ? [acceptReferral(db,b.referralId,store.id,row.id,self.uid,next.customer_version)] : []),
        ...(birthdayWrite ? [
          db.prepare(
            `INSERT INTO friend_field_values(friend_id,field_id,value,updated_by,updated_at,source_type,source_id)
             SELECT ?,?,?,'booking',?,NULL,NULL
             WHERE EXISTS(SELECT 1 FROM rt_reservations WHERE id=? AND store_id=? AND line_uid=? AND customer_version=? AND status='confirmed')
               AND EXISTS(SELECT 1 FROM friends WHERE id=? AND line_account_id=?)
               AND NOT EXISTS(SELECT 1 FROM friend_field_values WHERE friend_id=? AND field_id=? AND TRIM(COALESCE(value,''))<>'')
             ON CONFLICT(friend_id,field_id) DO UPDATE SET
               value=excluded.value,updated_by=excluded.updated_by,updated_at=excluded.updated_at,source_type=NULL,source_id=NULL
             WHERE TRIM(COALESCE(friend_field_values.value,''))=''`,
          ).bind(
            self.friendId,
            birthdayWrite.fieldId,
            birthdayWrite.value,
            jstNow(),
            row.id,
            store.id,
            self.uid,
            next.customer_version,
            self.friendId,
            self.accountId,
            self.friendId,
            birthdayWrite.fieldId,
          ),
        ] : []),
      ]).catch(async error=>{
        if(formSnapshot&&!await formSnapshot.isCurrent())throw new Error('RESTAURANT_FORM_CHANGED');
        throw error;
      });
      if (!results[(form?1:0)+(capacity?1:0)+(allocationGuard?1:0)]!.meta.changes)
        return liffBookingJson(c, { success: false, error: 'version_conflict' }, 409);
      const saved=await db.prepare('SELECT *,NULL seat_type,(SELECT name FROM rt_menu_items WHERE id=rt_reservations.course_id) course_name FROM rt_reservations WHERE id=?').bind(next.id).first<CustomerReservationRow>();
      await finish(c,store,{reservationId:next.id,action});
      return liffBookingJson(c, { success: true, data: customerBooking({...saved!,seat_type:seatType}) });
    }),
  );
}

restaurantCustomerBooking.post('/api/liff/restaurant/confirmations/:requestId/respond',inputJsonBoundary(),async c=>{
 const self=await identity(c);if(self instanceof Response)return self;
 const b=await c.req.json<{expectedVersion?:number;response?:RestaurantConfirmationResponse}>().catch(()=>null);
 if(!b||!Number.isSafeInteger(b.expectedVersion)||Number(b.expectedVersion)<1||!['going','change_requested','cancel'].includes(b.response??''))return liffBookingInputError(c,{success:false,error:'invalid_confirmation_response'},400,['expectedVersion','response']);
 const db=dbFor(c.env);const f=await db.prepare('SELECT id FROM friends WHERE line_account_id=? AND line_platform_user_id=? AND is_following=1').bind(self.accountId,self.uid).first<{id:string}>();
 if(!f)return liffBookingJson(c, {success:false,error:'not_found'},404);
 const result=await respondToRestaurantConfirmation(db,{requestId:c.req.param('requestId'),friendId:f.id,accountId:self.accountId,expectedVersion:b.expectedVersion!,response:b.response!});
 if(!result.ok)return liffBookingJson(c, {success:false,error:result.error},result.status);
 const target=await db.prepare('SELECT r.store_id FROM rt_reservation_confirmations c JOIN rt_reservations r ON r.id=c.reservation_id WHERE c.request_id=?').bind(c.req.param('requestId')).first<{store_id:string}>();
 if(target){const store=await storeFor(c,self.accountId,target.store_id,true);if(store)await finish(c,store);}
 return liffBookingJson(c, {success:true,data:result});
});

async function customerCourses(c:Context<Env>,store:CustomerStore){
 const db=dbFor(c.env,store.id);
  const rows=await db.prepare("SELECT id FROM rt_menu_items WHERE store_id=? AND kind='course' AND status='active' AND duration_minutes BETWEEN 1 AND 1440 ORDER BY price,id").bind(store.id).all<{id:string}>();
  const origin = c.env.WORKER_PUBLIC_URL || c.env.WORKER_URL || new URL(c.req.url).origin;
  const courses = await Promise.all(rows.results.map(async row => {
    const course = await customerCourse(db, store.id, row.id);
    if (!course) return null;
    const photoUrl = await restaurantCoursePhoto(db, c.env.IMAGES, {
      accountId: store.line_account_id, storeId: store.id, itemId: row.id, origin, secret: c.env.API_KEY,
    }).catch(() => {
      logger.warn('restaurant_booking.course_photo_unavailable');
      return null;
    });
    return { ...course, photoUrl };
  }));
 return courses.filter(course=>course!==null);
}
restaurantCustomerBooking.get('/api/liff/restaurant/courses', async c => {
  const self=await identity(c); if(self instanceof Response)return self;
  const store=await storeFor(c,self.accountId,c.req.query('storeId')); if(!store)return liffBookingJson(c, {success:false,error:'not_found'},404);
  const db=dbFor(c.env,store.id);
  const courses=await customerCourses(c,store);
  return liffBookingJson(c, {success:true,timezone:store.timezone,data:courses});
});

restaurantCustomerBooking.get('/api/liff/restaurant/referrals',async c=>{
 const self=await identity(c);if(self instanceof Response)return self;
 const store=await storeFor(c,self.accountId,c.req.query('storeId'));if(!store)return liffBookingJson(c, {success:false,error:'not_found'},404);
 const date=c.req.query('date')??'',count=Number(c.req.query('guestCount')),starts=c.req.query('startsAt');
 const source=await customerAvailability(dbFor(c.env),store,date,count,undefined,c.req.query('courseId'));
 if(!source)return liffBookingJson(c, {success:false,error:'invalid_date_or_unconfigured_hours'},400);
 if(starts ? source.data.slots.some(s=>s.startsAt===starts&&s.available) : source.data.slots.some(s=>s.available))return liffBookingJson(c, {success:true,data:[]});
 return liffBookingJson(c, {success:true,data:await referralCandidates(dbFor(c.env),store,date,count,starts)});
});
restaurantCustomerBooking.post('/api/liff/restaurant/referrals',inputJsonBoundary(),async c=>{
 const self=await identity(c);if(self instanceof Response)return self;
 const b=await c.req.json<{storeId:string;targetStoreId:string;date:string;startsAt:string;guestCount:number;courseId?:string|null}>();
 if(!b || ![b.storeId,b.targetStoreId,b.date,b.startsAt].every(v=>typeof v==='string'&&v.length>0) || !Number.isFinite(Date.parse(b.startsAt)))return liffBookingInputError(c,{success:false,error:'invalid_referral'},400,['storeId','targetStoreId','date','startsAt']);
 const store=await storeFor(c,self.accountId,b.storeId);if(!store)return liffBookingJson(c, {success:false,error:'not_found'},404);
 const source=await customerAvailability(dbFor(c.env),store,b.date,b.guestCount,undefined,b.courseId);
 if(!source)return liffBookingJson(c, {success:false,error:'invalid_date_or_unconfigured_hours'},400);
 if(source.data.slots.some(s=>s.startsAt===b.startsAt&&s.available))return liffBookingJson(c, {success:false,error:'source_available'},409);
 const target=(await referralCandidates(dbFor(c.env),store,b.date,b.guestCount,b.startsAt)).find(r=>r.storeId===b.targetStoreId);
 if(!target)return liffBookingJson(c, {success:false,error:'referral_unavailable'},409);
 const id=crypto.randomUUID();
 await dbFor(c.env).prepare('INSERT INTO rt_reservation_referrals(id,source_store_id,target_store_id) VALUES(?,?,?)').bind(id,store.id,target.storeId).run();
 return liffBookingJson(c, {success:true,data:{bookingUrl:target.bookingUrl+'&referralId='+encodeURIComponent(id)}});
});
/** 保存済み回答の公開版だけから、既存の席予約の口へ渡す。回答の再送も台帳を増やさない。 */
restaurantCustomerBooking.post('/api/liff/restaurant/form-booking',inputJsonBoundary(),async c=>{
 const self=await identity(c);if(self instanceof Response)return self;
 const lineUid=self.uid;
 const b=await c.req.json<{formId:string;blockId:string;submissionKey:string;allergies?:unknown;allergyUnanswered?:unknown}>();
 if(!b || ![b.formId,b.blockId,b.submissionKey].every(v=>typeof v==='string' && v.length>0 && v.length<=200))return liffBookingInputError(c,{success:false,error:'invalid_form_booking'},400,['formId','blockId','submissionKey']);
 // 終わりの画面のアレルギーは「選んだ品目（allergies）」か「一度も答えていない印（allergyUnanswered:true）」のどちらか1つ。両方・印の値違いは断る。
 if((b.allergyUnanswered!==undefined&&b.allergyUnanswered!==true)||(b.allergyUnanswered===true&&b.allergies!==undefined))return liffBookingInputError(c,{success:false,error:'invalid_form_booking'},400,['allergies']);
 // フォームにアレルギーの答えが無く店が必須の時、終わりの画面で選んだ物（予約にだけ付ける）。形は確定の口で確かめる。
 // 形（配列・種類・文字）は、重ねる前・確定済みかどうかより先に確かめる（席の予約の確定と同じ関数）。
 if(b.allergies!==undefined&&!restaurantReservationAllergyShapeOk(b.allergies))return allergyRejection(c,{reason:'invalid',message:'アレルギーを確認してください'});
 const db=dbFor(c.env);
 const saved=await db.prepare(`SELECT s.id,s.data,v.layout,v.fields FROM form_submit_claims q
 JOIN form_submissions s ON s.id=q.submission_id JOIN friends f ON f.id=s.friend_id
 JOIN form_versions v ON v.id=s.form_version_id AND v.form_id=s.form_id
 WHERE q.form_id=s.form_id AND q.status='completed' AND q.form_id=? AND q.idempotency_key=? AND q.line_account_id=? AND q.friend_id=f.id AND f.line_platform_user_id=? AND f.line_account_id=? AND s.is_test=0`)
 .bind(b.formId,b.submissionKey,self.accountId,self.uid,self.accountId).first<{id:string;data:string;layout:string;fields:string}>();
 if(!saved)return liffBookingJson(c, {success:false,error:'saved_answer_required'},404);
 const inputs=collectInputs(parseLayout(saved.layout,saved.fields)),answers=JSON.parse(saved.data) as Record<string,unknown>;
 const block=inputs.find(x=>x.id===b.blockId&&x.type==='booking');
 const picked=block ? normalizeBookingValue(answers[block.name]) : null;
 if(!block || block.booking?.kind!=='seats' || !picked || picked.kind!=='seats' || picked.storeId!==block.booking.storeId || (block.booking.courseId && picked.courseId!==block.booking.courseId))return liffBookingJson(c, {success:false,error:'invalid_booking_answer'},400);
 const store=await storeFor(c,self.accountId,picked.storeId);
 if(!store)return liffBookingJson(c, {success:false,error:'not_found'},404);
 const contact=restaurantFormBookingContact(inputs,answers);
 if(!contact){
  /* 同じ基本欄（お名前・電話番号）が複数あり食い違うときは、形の壊れと分けて、直す欄を返す。 */
  const mismatch=restaurantFormBookingContactMismatch(inputs,answers);
  return mismatch ? liffBookingInputError(c,{success:false,error:'form_contact_mismatch'},400,[mismatch]) : liffBookingJson(c,{success:false,error:'invalid_booking_answer'},400);
 }
 // フォームのアレルギーの答えを予約の allergies として渡す。候補に無い物は「そのほか」で残す。
 const allergyOptions=await accountAllergyOptions(db,store.line_account_id).then(result=>result.options,()=>{logger.warn('restaurant_form_booking.allergy_options_unavailable');return [] as string[];});
 const formAllergies=restaurantFormBookingAllergies(inputs,answers,allergyOptions);
 if(!formAllergies)return liffBookingInputError(c,{success:false,error:'invalid_reservation_answers',message:`アレルギーは1つ${ALLERGY_TEXT_MAX}文字以内で書いてください`},400,['allergies']);
 const allergies=[...formAllergies];
 // 終わりの画面で選んだ答えを足す（同じ物は表記・種別の違いを見ずに1つにする）。形の確かめは確定の口が行う。
 for(const item of (b.allergies??[]) as RestaurantReservationAllergy[]){
  // 種類（なし／品目）→整えた後の文字の順に比べる（1本目と同じ関数）。読めない物は確定の口に断らせるため、そのまま渡す。
  if(typeof item?.value!=='string'||!allergies.some(existing=>sameAllergen(existing.value,item.value)))allergies.push(item);
 }
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(saved.id+':'+block.id));
 const requestId='form_'+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
 const base=new URL(c.req.url);base.pathname='/api/liff/restaurant/holds';
 const headers={'Content-Type':'application/json',Authorization:c.req.header('Authorization')!};
 const old=await db.prepare('SELECT id,customer_version,status,hold_expires_at FROM rt_reservations WHERE store_id=? AND line_uid=? AND customer_request_id=?').bind(picked.storeId,self.uid,requestId).first<{id:string;customer_version:number;status:string;hold_expires_at:string|null}>();
 let holdId:string,version:number;
 const {form}=await readRestaurantCustomerReservationForm(db,store.id,self.accountId);
 if(old && (old.status!=='pending' || Date.parse(reservationInstant(old.hold_expires_at??''))>Date.now())){
   if(old.status==='confirmed'||old.status==='cancelled'){
    const row=await db.prepare('SELECT *,NULL seat_type FROM rt_reservations WHERE id=?').bind(old.id).first<CustomerReservationRow>();
    // 確定済みへの送り直しは、席の予約と同じ関数・同じ順で中身を確かめる（混在は400・違う答えは409で保存済みを返す）。
    // 比べないのは、フォームに答えが無く、終わりの画面でも一度も答えていない印（allergyUnanswered）を送った時だけ。
    // 印も品目も無い送信は「答えなし」として保存済みと比べる（違えば変更は届いていないと返す）。
    if(old.status==='confirmed'&&!(b.allergyUnanswered===true&&!formAllergies.length)){
     const resend=confirmedAllergyResend(c,row!,allergies);
     if(resend)return withConfirmedBooking(await resend);
    }
    return liffBookingJson(c, {success:true,data:customerBooking(row!)});
   }
   holdId=old.id;version=old.customer_version;
 }else{
   const held=await restaurantCustomerBooking.request(base.href,{method:'POST',headers,body:JSON.stringify({storeId:picked.storeId,courseId:picked.courseId,guestCount:picked.guestCount,startsAt:picked.startsAt,requestId})},c.env);
   // 仮押さえの口の競合も、同じ依頼の予約が受付済みかを読み直す（受付済みの時だけ予約を付ける）。
   if(!held.ok)return withConfirmedBooking(held,true);
   const result=await held.json() as {data:{id:string;version:number}};holdId=result.data.id;version=result.data.version;
 }
 // 店がアレルギーを必須にしていて答えが無い時は、断って終わりにせず、席は押さえたまま選ぶ窓を出すための答えを返す。
 const allergyField=form.definition.fields.find(field=>field.id==='allergy');
 const allergyProblem=allergyField?restaurantReservationAnswerError({...form.definition,fields:[allergyField]},{allergies}):null;
 if(allergyProblem)return liffBookingJson(c,{success:false,error:'allergy_required',message:allergyProblem,allergyLabel:allergyField!.label,allergyOptions},400);
 base.pathname='/api/liff/restaurant/reservations/'+encodeURIComponent(holdId)+'/confirm';
 return withConfirmedBooking(await restaurantCustomerBooking.request(base.href,{method:'POST',headers,body:JSON.stringify({expectedVersion:version,expectedFormVersion:form.version,...contact,allergies})},c.env));
 /**
  * 内容がぶつかった（request_conflict）時は、この回答・この欄から作った依頼（requestId）の予約を、本人・店で読み直し、
  * 結果を bookingCheck で必ず付ける：受付済み＝'confirmed'（予約も付ける）、取り消し済み＝'cancelled'、
  * それ以外（予約が無い・押さえのまま）＝'not_confirmed'、読み直せなかった＝'unavailable'（受け付けたか確かめられない）。
  * 同じ日時の別の予約は見ない。
  * 仮押さえの口で席が埋まった（slot_conflict）返事でも、同じ鍵の予約がもうある時は同時に送った自分の送信なので、
  * 満席と言わず bookingCheck:'processing'（処理中。同じ組で送り直すと結果が分かる）か 'cancelled' を付ける。
  * お客さまの画面は、予約が付いた返事だけを「受付済み」として扱う（取り消し済みなどの競合を予約済みと見せない）。
  */
 async function withConfirmedBooking(response:Response,fromHold=false):Promise<Response>{
  if(response.status!==409)return response;
  const body=await response.clone().json().catch(()=>null) as Record<string,unknown>|null;
  if(fromHold&&body?.error==='slot_conflict'){
   const own=await db.prepare('SELECT status,hold_expires_at FROM rt_reservations WHERE store_id=? AND line_uid=? AND customer_request_id=?').bind(picked!.storeId,lineUid,requestId).first<{status:string;hold_expires_at:string|null}>().catch(()=>undefined);
   if(own===undefined)return liffBookingJson(c,{...body,bookingCheck:'unavailable'},409);
   if(own?.status==='cancelled')return liffBookingJson(c,{...body,bookingCheck:'cancelled'},409);
   if(own?.status==='confirmed'||(own?.status==='pending'&&Date.parse(reservationInstant(own.hold_expires_at??''))>Date.now()))return liffBookingJson(c,{...body,bookingCheck:'processing'},409);
   return response;
  }
  if(body?.error!=='request_conflict')return response;
  let row:CustomerReservationRow|null;
  try{
   row=await db.prepare('SELECT *,NULL seat_type FROM rt_reservations WHERE store_id=? AND line_uid=? AND customer_request_id=?').bind(picked!.storeId,lineUid,requestId).first<CustomerReservationRow>();
  }catch{
   logger.error('restaurant_form_booking.conflict_reload_failed');
   return liffBookingJson(c,{...body,bookingCheck:'unavailable'},409);
  }
  if(row?.status==='confirmed')return liffBookingJson(c,{...body,bookingCheck:'confirmed',booking:customerBooking(row)},409);
  if(row?.status==='cancelled')return liffBookingJson(c,{...body,bookingCheck:'cancelled'},409);
  return liffBookingJson(c,{...body,bookingCheck:'not_confirmed'},409);
 }
});
