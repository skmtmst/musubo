import { canonicalAllergyOptions, classifyAllergy, diningSnapshot, DEFAULT_ALLERGY_OPTIONS, resolveRestaurantReservationAllergyNotice, restaurantReservationAllergyLabels, restaurantReservationAllergiesNeedOptions, snapshotAllergyOf, validateRestaurantReservationAllergies, type FriendAllergyReadStatus, type RestaurantReservationAllergy, type RestaurantReservationAllergyRejection, type StoreDeviceFriendAllergyState } from '@line-crm/shared';
import { logger } from '@line-crm/shared/server';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import { accountAllergyOptions } from './allergy-options.js';

/**
 * 予約のアレルギーを確かめる（全部の入口が通る）。候補として選んだ物が無い時（全部「そのほか」・単独の「なし」）は、
 * 候補の設定を読まずに確かめる。候補の設定が読めない時は「候補を確かめられない」で断り、読めないことを記録に残す。
 */
export async function validateReservationAllergies(db: D1Database, storeId: string, input: unknown, existingOptions: readonly string[] = [], legacyOther?: string, existingOthers: readonly string[] = []): Promise<{ ok: true; values: RestaurantReservationAllergy[] } | RestaurantReservationAllergyRejection> {
  if (!restaurantReservationAllergiesNeedOptions(input)) return validateRestaurantReservationAllergies(input, existingOptions, legacyOther, existingOthers);
  let options: string[];
  try {
    const store = await db.prepare('SELECT line_account_id FROM rt_stores WHERE id = ?').bind(storeId).first<{line_account_id: string | null}>();
    options = store?.line_account_id ? (await accountAllergyOptions(db, store.line_account_id)).options : store ? [...DEFAULT_ALLERGY_OPTIONS] : [];
  } catch {
    logger.warn('restaurant_reservation.allergy_options_unavailable');
    return { ok: false, reason: 'option_unavailable', message: 'お店のアレルギーの選択肢を確かめられませんでした' };
  }
  return validateRestaurantReservationAllergies(input, [...options, ...existingOptions], legacyOther, existingOthers);
}

export function allergyProjection(row: { allergies_json?: unknown; allergy_note?: unknown }) {
  if (typeof row.allergies_json === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.allergies_json);
      if (Array.isArray(parsed) && parsed.every(value => value && typeof value === 'object' && (value.kind === 'option' || value.kind === 'other') && typeof value.value === 'string')) {
        const allergies = parsed as RestaurantReservationAllergy[];
        return { allergies, allergy_note: restaurantReservationAllergyLabels(allergies).join('、') || null };
      }
    } catch { /* 保存済みの旧値を使う */ }
  }
  return { allergies: null, allergy_note: typeof row.allergy_note === 'string' ? row.allergy_note : null };
}

function parseCourseAllergensJson(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string');
  if (typeof raw === 'string') {
    try { return parseCourseAllergensJson(JSON.parse(raw)); } catch { return []; }
  }
  return [];
}

/**
 * 予約の一覧に対して、同じ LINE アカウント・同じ会社の今の友だち情報（アレルギー）を1回の問い合わせでまとめて付ける。
 * D1 の束縛値上限（100個）と UNION 上限（5個）に触れないよう json_each(?) を使う。
 * 読み取りに失敗した時は「未回答」や「なし」へ倒さず friend_allergy_status='unreadable' を付ける。
 */
export async function attachReservationFriendAllergies<T extends Record<string, unknown>>(
  db: D1Database,
  tenantId: string | null | undefined,
  rows: readonly T[],
): Promise<Array<T & { friend_allergy: string | null; friend_allergy_status: FriendAllergyReadStatus }>> {
  if (rows.length === 0) return [];
  const effectiveTenant = tenantId || DEFAULT_TENANT_ID;
  const pairMap = new Map<string, [string, string]>();
  for (const row of rows) {
    const storeId = typeof row.store_id === 'string' ? row.store_id.trim() : '';
    const lineUid = typeof row.line_uid === 'string' ? row.line_uid.trim() : '';
    if (storeId && lineUid) pairMap.set(`${storeId}\u0000${lineUid}`, [storeId, lineUid]);
  }
  if (pairMap.size === 0) {
    return rows.map((row) => ({ ...row, friend_allergy: null, friend_allergy_status: 'ready' as const }));
  }
  try {
    const queried = await db
      .prepare(
        `SELECT
           json_extract(p.value, '$[0]') AS store_id,
           json_extract(p.value, '$[1]') AS line_uid,
           COALESCE(v.value, v.value_text, v.value_date) AS allergy_value
         FROM json_each(?) p
         JOIN rt_stores s ON s.id = json_extract(p.value, '$[0]')
         JOIN rt_organizations o ON o.id = s.organization_id
         JOIN line_accounts la ON la.id = s.line_account_id
         JOIN friends f ON f.line_account_id = la.id
           AND f.line_platform_user_id = json_extract(p.value, '$[1]')
         JOIN friend_field_values v ON v.friend_id = f.id
         JOIN friend_fixed_fields k ON k.field_id = v.field_id AND k.fixed_key = 'allergy'
         WHERE COALESCE(o.tenant_id, ?) = ?
           AND COALESCE(la.tenant_id, ?) = COALESCE(o.tenant_id, ?)`,
      )
      .bind(JSON.stringify([...pairMap.values()]), DEFAULT_TENANT_ID, effectiveTenant, DEFAULT_TENANT_ID, DEFAULT_TENANT_ID)
      .all<{ store_id: string; line_uid: string; allergy_value: string | null }>();
    const valueByKey = new Map<string, string | null>();
    for (const item of queried.results) {
      valueByKey.set(`${item.store_id}\u0000${item.line_uid}`, item.allergy_value ?? null);
    }
    return rows.map((row) => {
      const storeId = typeof row.store_id === 'string' ? row.store_id.trim() : '';
      const lineUid = typeof row.line_uid === 'string' ? row.line_uid.trim() : '';
      const key = storeId && lineUid ? `${storeId}\u0000${lineUid}` : '';
      return {
        ...row,
        friend_allergy: key ? (valueByKey.get(key) ?? null) : null,
        friend_allergy_status: 'ready' as const,
      };
    });
  } catch {
    logger.warn('restaurant_reservation.friend_allergy_unavailable');
    return rows.map((row) => {
      const storeId = typeof row.store_id === 'string' ? row.store_id.trim() : '';
      const lineUid = typeof row.line_uid === 'string' ? row.line_uid.trim() : '';
      return {
        ...row,
        friend_allergy: null,
        friend_allergy_status: storeId && lineUid ? ('unreadable' as const) : ('ready' as const),
      };
    });
  }
}

/**
 * 店舗共用端末の電話番号検索候補に対して、友だち情報のアレルギー状態（登録なし・未回答・なし・内容あり・読取不能）をまとめて付ける。
 */
export async function attachStoreDeviceCustomerAllergies(
  db: D1Database,
  tenantId: string | null | undefined,
  storeId: string,
  rows: ReadonlyArray<{ name: string; phone: string | null; lineUid: string | null }>,
): Promise<Array<{
  name: string;
  phone: string | null;
  lineUid: string | null;
  friendAllergyState: StoreDeviceFriendAllergyState;
  friendAllergyValues: string[];
}>> {
  const lineUids = [...new Set(rows.map((row) => row.lineUid?.trim() || '').filter(Boolean))];
  if (lineUids.length === 0) {
    return rows.map((row) => ({
      ...row,
      friendAllergyState: 'not_registered' as const,
      friendAllergyValues: [],
    }));
  }
  const effectiveTenant = tenantId || DEFAULT_TENANT_ID;
  try {
    const queried = await db
      .prepare(
        `SELECT
           f.line_platform_user_id AS line_uid,
           COALESCE(v.value, v.value_text, v.value_date) AS allergy_value
         FROM json_each(?) p
         JOIN rt_stores s ON s.id = ?
         JOIN rt_organizations o ON o.id = s.organization_id
         JOIN line_accounts la ON la.id = s.line_account_id
         JOIN friends f ON f.line_account_id = la.id
           AND f.line_platform_user_id = p.value
         LEFT JOIN friend_fixed_fields k ON k.fixed_key = 'allergy'
         LEFT JOIN friend_field_values v ON v.friend_id = f.id AND v.field_id = k.field_id
         WHERE COALESCE(o.tenant_id, ?) = ?
           AND COALESCE(la.tenant_id, ?) = COALESCE(o.tenant_id, ?)`,
      )
      .bind(
        JSON.stringify(lineUids),
        storeId,
        DEFAULT_TENANT_ID,
        effectiveTenant,
        DEFAULT_TENANT_ID,
        DEFAULT_TENANT_ID,
      )
      .all<{ line_uid: string; allergy_value: string | null }>();

    const byUid = new Map<string, { state: StoreDeviceFriendAllergyState; values: string[] }>();
    for (const item of queried.results) {
      const classified = classifyAllergy(item.allergy_value);
      if (classified.state === 'present') {
        byUid.set(item.line_uid, { state: 'present', values: classified.values });
      } else if (classified.state === 'none') {
        byUid.set(item.line_uid, { state: 'none', values: [] });
      } else {
        byUid.set(item.line_uid, { state: 'unanswered', values: [] });
      }
    }

    return rows.map((row) => {
      const uid = row.lineUid?.trim() || '';
      const resolved = uid ? byUid.get(uid) : undefined;
      return {
        ...row,
        friendAllergyState: resolved ? resolved.state : ('not_registered' as const),
        friendAllergyValues: resolved ? resolved.values : [],
      };
    });
  } catch {
    logger.warn('restaurant_customer_search.friend_allergy_unavailable');
    return rows.map((row) => ({
      ...row,
      friendAllergyState: row.lineUid?.trim() ? ('unreadable' as const) : ('not_registered' as const),
      friendAllergyValues: [],
    }));
  }
}

export function reservationAllergyProjection(row:{line_uid?:unknown;allergies_json?:unknown;allergy_note?:unknown;dining_snapshot_json?:unknown;friend_allergy?:unknown;friend_allergy_status?:unknown;course_allergens_json?:unknown;course_name?:unknown}) {
 const projected=allergyProjection(row),dining=diningSnapshot(row.dining_snapshot_json,row);
 const courseAllergens=canonicalAllergyOptions([...parseCourseAllergensJson(row.course_allergens_json),...(dining?.courseAllergens??[])]);
 const friendAllergyStatus: FriendAllergyReadStatus = row.friend_allergy_status === 'unreadable' ? 'unreadable' : 'ready';
 const friendAllergy = typeof row.friend_allergy === 'string' ? row.friend_allergy : null;
 const notice = resolveRestaurantReservationAllergyNotice({
  allergies: projected.allergies,
  allergyNote: projected.allergy_note,
  customerAnswer: dining?.customerAnswer,
  customerAnswerUnknown: dining?.customerAnswerUnknown,
  friendAllergy,
  friendAllergyStatus,
  snapshotAllergy: snapshotAllergyOf(dining),
  courseAllergens,
  courseName: typeof row.course_name === 'string' ? row.course_name : null,
 });
 const allergyState: 'unset' | 'none' | 'present' =
  notice.kind === 'danger' ? 'present' : notice.kind === 'none' || notice.kind === 'friend_caution' ? 'none' : 'unset';
 return {
  ...projected,
  friend_allergy: friendAllergy,
  friend_allergy_status: friendAllergyStatus,
  course_allergens_json: courseAllergens.length ? JSON.stringify(courseAllergens) : (typeof row.course_allergens_json === 'string' ? row.course_allergens_json : null),
  allergyState,
  allergyNoticeKind: notice.kind,
  allergenOverlap: notice.courseOverlap,
 };
}
export async function reservationDiningDetails(db:D1Database,id:string){
 const row=await db.prepare(`SELECT r.allergies_json,r.allergy_note,r.dining_snapshot_json,r.store_id,r.line_uid,m.name AS course_name,m.allergens_json AS course_allergens_json,COALESCE(o.tenant_id,?) AS tenant_id
   FROM rt_reservations r
   JOIN rt_stores s ON s.id=r.store_id
   JOIN rt_organizations o ON o.id=s.organization_id
   LEFT JOIN rt_menu_items m ON m.id=r.course_id AND m.store_id=r.store_id
   WHERE r.id=?`).bind(DEFAULT_TENANT_ID,id).first<{allergies_json:string|null;allergy_note:string|null;dining_snapshot_json:string|null;store_id:string;line_uid:string|null;course_name:string|null;course_allergens_json:string|null;tenant_id:string}>();
 if(!row)return {};
 const [withFriend]=await attachReservationFriendAllergies(db,row.tenant_id,[row]);
 return {...reservationAllergyProjection(withFriend),dining:diningSnapshot(row.dining_snapshot_json,row)};
}
