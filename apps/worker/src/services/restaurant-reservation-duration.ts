import { DEFAULT_STAY_MINUTES } from './restaurant-reservation-email.js';

/** 明示された終了時刻は尊重し、省略時だけ同じ店舗のコース時間を使う。 */
export async function completeReservationDuration(db: D1Database, storeId: string, body: Record<string, unknown>, current?: { starts_at: string; course_id: string | null }) {
  if (body.endsAt !== undefined || (current && body.startsAt === undefined && body.courseId === undefined)) return;
  const startsAt = body.startsAt ?? current?.starts_at;
  if (typeof startsAt !== 'string' || !Number.isFinite(Date.parse(startsAt))) return;
  const courseId = body.courseId === undefined ? current?.course_id : body.courseId;
  const course = typeof courseId === 'string' && courseId
    ? await db.prepare("SELECT duration_minutes FROM rt_menu_items WHERE id=? AND store_id=? AND (status='active' OR id=?)").bind(courseId, storeId, current?.course_id ?? null).first<{duration_minutes:number}>()
    : null;
  const minutes = course?.duration_minutes ?? DEFAULT_STAY_MINUTES;
  body.startsAt = startsAt;
  body.endsAt = new Date(Date.parse(startsAt) + minutes * 60000).toISOString();
}
