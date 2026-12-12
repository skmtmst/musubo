import { reservationInstant, type InterpolationResolutionContext } from '@line-crm/shared';
import { getAccountTimeZone } from './availability.js';
import { formatStartsAtForStore } from '../features/booking/booking-notifier/index.js';

type ReservationRef = NonNullable<InterpolationResolutionContext['reservation']>;
interface ReservationRow {
  id:string; kind:ReservationRef['kind']; starts_at:string; course_name:string|null;
  guest_count:number|null; staff_name:string|null; meet_url:string|null; timezone?:string;
}
export class ReservationInterpolationError extends Error {
  constructor(readonly keys: readonly string[]) { super('reservation_interpolation_unavailable'); this.name='ReservationInterpolationError'; }
}
function instant(row:ReservationRow): number { return Date.parse(reservationInstant(row.starts_at)); }
function next(rows:ReservationRow[], at:Date):ReservationRow|undefined {
  return rows.filter(row=>Number.isFinite(instant(row))&&instant(row)>at.getTime())
    .sort((a,b)=>instant(a)-instant(b)||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id))[0];
}

/** ID指定の通知ではその予約だけ、通常送信では今後の有効予約・飲食優先。 */
export async function recipientReservationVariables(db:D1Database, input:{
  accountId:string;friendId:string;at?:Date;reservation?:ReservationRef;allowedKinds?:readonly ReservationRef['kind'][];
}):Promise<Record<string,string>> {
  const at=input.at??new Date();
  if(!Number.isFinite(at.getTime())) throw new ReservationInterpolationError(['reservation_datetime']);
  const ref=input.reservation;
  let picked:ReservationRow|undefined;
  if((!ref||ref.kind==='restaurant')&&(!input.allowedKinds||input.allowedKinds.includes('restaurant'))) {
    const rows=await db.prepare(`SELECT r.id,'restaurant' kind,r.starts_at,r.guest_count,s.timezone,
      (SELECT m.name FROM rt_menu_items m WHERE m.id=r.course_id AND m.store_id=r.store_id) course_name,
      NULL staff_name,NULL meet_url
      FROM rt_reservations r JOIN rt_stores s ON s.id=r.store_id
      JOIN friends f ON f.line_account_id=s.line_account_id AND f.line_platform_user_id=r.line_uid
      WHERE f.id=? AND s.line_account_id=? AND r.status IN ('pending','confirmed','seated') AND r.departed_at IS NULL AND r.customer_anonymized=0
        AND (r.status<>'pending' OR r.hold_expires_at IS NULL OR julianday(r.hold_expires_at)>julianday(?))
        ${ref?'AND r.id=?':''}`)
      .bind(input.friendId,input.accountId,at.toISOString(),...(ref?[ref.id]:[])).all<ReservationRow>();
    picked=ref?rows.results[0]:next(rows.results,at);
    // 明示された予約が無効でも、他の予約・媒体へ切り替えない。
    if(ref&&!picked) throw new ReservationInterpolationError(['reservation_datetime']);
  }
  if(!picked&&(!ref||ref.kind!=='restaurant')) {
    const branches:Array<{kind:ReservationRef['kind'];sql:string}>=[
      {kind:'booking',sql:`SELECT b.id,'booking' kind,b.starts_at,m.name course_name,CASE WHEN b.group_id IS NULL THEN 1 ELSE max(1,(SELECT COUNT(*) FROM bookings member WHERE member.group_id=b.group_id AND member.line_account_id=b.line_account_id AND member.friend_id=b.friend_id AND member.status NOT IN ('cancelled','rejected','expired'))) END guest_count,s.display_name staff_name,
        COALESCE(NULLIF(b.meeting_url,''),(SELECT consultation.meet_url FROM meet_consultations consultation
          WHERE consultation.booking_id=b.id AND consultation.friend_id=b.friend_id AND consultation.status='confirmed'
            AND julianday(consultation.starts_at)=julianday(b.starts_at)
          ORDER BY consultation.schedule_revision DESC,consultation.id DESC LIMIT 1)) meet_url
        FROM bookings b JOIN menus m ON m.id=b.menu_id AND m.line_account_id=b.line_account_id
        JOIN staff s ON s.id=b.staff_id AND s.line_account_id=b.line_account_id
        JOIN friends f ON f.id=b.friend_id AND f.line_account_id=b.line_account_id
        WHERE f.id=? AND b.line_account_id=? AND b.status IN ('requested','confirmed')`},
      {kind:'event',sql:`SELECT b.id,'event' kind,slot.starts_at,e.name course_name,b.party_size guest_count,s.display_name staff_name,NULL meet_url
        FROM event_bookings b JOIN event_slots slot ON slot.id=b.slot_id AND slot.event_id=b.event_id
        JOIN events e ON e.id=b.event_id AND e.line_account_id=b.line_account_id
        JOIN friends f ON f.id=b.friend_id AND f.line_account_id=b.line_account_id
        LEFT JOIN staff s ON s.id=slot.instructor_id AND s.line_account_id=b.line_account_id
        WHERE f.id=? AND b.line_account_id=? AND b.status IN ('requested','confirmed')`},
      {kind:'calendar',sql:`SELECT b.id,'calendar' kind,b.start_at starts_at,b.title course_name,NULL guest_count,NULL staff_name,NULL meet_url
        FROM calendar_bookings b JOIN friends f ON f.id=b.friend_id
        JOIN google_calendar_connections connection ON connection.id=b.connection_id
          AND (connection.line_account_id=f.line_account_id OR (connection.line_account_id IS NULL
            AND (connection.staff_id IS NULL OR EXISTS(SELECT 1 FROM staff owner WHERE owner.id=connection.staff_id AND owner.line_account_id=f.line_account_id))))
        WHERE f.id=? AND f.line_account_id=? AND b.status='confirmed'`},
      {kind:'meet',sql:`SELECT b.id,'meet' kind,b.starts_at,b.title course_name,NULL guest_count,NULL staff_name,b.meet_url
        FROM meet_consultations b JOIN friends f ON f.id=b.friend_id
        WHERE f.id=? AND f.line_account_id=? AND b.status='confirmed'`},
    ];
    const selected=branches.filter(b=>(!ref||b.kind===ref.kind)&&(!input.allowedKinds||input.allowedKinds.includes(b.kind)));
    const rows:ReservationRow[]=[];
    for(const branch of selected) {
      const result=await db.prepare(`${branch.sql}${ref?' AND b.id=?':''}`)
        .bind(input.friendId,input.accountId,...(ref?[ref.id]:[])).all<ReservationRow>();
      rows.push(...result.results);
    }
    picked=ref?rows[0]:next(rows,at);
    if(ref&&!picked) throw new ReservationInterpolationError(['reservation_datetime']);
  }
  if(!picked) return {};
  if(!Number.isFinite(instant(picked)))throw new ReservationInterpolationError(['reservation_datetime']);
  const timeZone=picked.timezone??await getAccountTimeZone(db,input.accountId);
  const values:Record<string,string>={reservation_datetime:formatStartsAtForStore(reservationInstant(picked.starts_at),timeZone)};
  const course=picked.course_name??(picked.kind==='restaurant'?'席のみ':null);
  if(course) {values.course_name=course;values.menu_name=course;}
  if(picked.guest_count!=null)values.guest_count=String(picked.guest_count);
  if(picked.staff_name)values.staff_name=picked.staff_name;
  if(picked.meet_url)values.meet_url=picked.meet_url;
  return values;
}

/** 必須値は空にして送らず止める。値をエラー文や記録へ含めない。 */
export async function resolveRecipientReservationVariables(db:D1Database,input:Parameters<typeof recipientReservationVariables>[1],keys:readonly string[]):Promise<Record<string,string>> {
  const values=await recipientReservationVariables(db,input);
  const missing=keys.filter(key=>!values[key]?.trim());
  if(missing.length)throw new ReservationInterpolationError(missing);
  return values;
}
