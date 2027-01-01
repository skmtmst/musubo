import { normalizePhone } from '@line-crm/shared';
import { liveCustomerCondition } from '@line-crm/db/src/deleted-customer.js';

/** 一度に見る予約の上限。超えた分は近い順に残し、続きがあることを応答で伝える。 */
export const UPCOMING_RESERVATION_CAP = 5000;
/** 名前や電話で探す時に目を通す予約の上限。並べる時の上限で切ると、先の予約の人が「いない」ことになる。 */
export const UPCOMING_SEARCH_CAP = 50_000;
/** 期間ごとの日数（今日を含む）。「すべて」も1年先までに止める。 */
export const UPCOMING_PERIOD_DAYS = { today: 1, week: 7, month: 31, all: 366 } as const;
export type UpcomingPeriod = keyof typeof UPCOMING_PERIOD_DAYS;

type Row = { id: string; customer_name: string; customer_phone: string | null; line_uid: string | null };
export type UpcomingPerson = { key: string; lineUid: string; phone: string; reservationIds: string[] };

/** 来店履歴と同じ形の国内番号だけを、同じ人を確かめる手がかりに使う。 */
export function comparablePhone(value: string | null): string {
  if (!value || value.length > 50) return '';
  const phone = normalizePhone(value);
  return /^0\d{9,10}$/.test(phone) ? phone : '';
}

/**
 * 近い順の予約を、同じ人ごとにまとめる。来店履歴と同じく LINE の一致を先に、無ければ電話番号の一致を見る。
 * 電話だけの予約は、その番号の LINE のお客さまが1人に決まる時だけ同じ人とする。名前だけの一致ではまとめない。
 */
export function groupUpcomingPeople(rows: readonly Row[]): UpcomingPerson[] {
  const owners = new Map<string, Set<string>>();
  for (const row of rows) {
    const uid = row.line_uid?.trim(), phone = comparablePhone(row.customer_phone);
    if (uid && phone) owners.set(phone, (owners.get(phone) ?? new Set()).add(uid));
  }
  const people = new Map<string, UpcomingPerson>();
  for (const row of rows) {
    const lineUid = row.line_uid?.trim() ?? '', phone = comparablePhone(row.customer_phone);
    const matched = lineUid ? [lineUid] : [...(owners.get(phone) ?? [])];
    const identity = matched.length === 1 ? `line:${matched[0]}` : phone ? `phone:${phone}` : `reservation:${row.id}`;
    const person = people.get(identity);
    if (person) person.reservationIds.push(row.id);
    // 近い方が電話だけの予約でも、LINE のお客さまが1人に決まればその人として持つ。来店回数と友だちはここから引く。
    else people.set(identity, { key: row.id, lineUid: matched.length === 1 ? matched[0]! : '', phone, reservationIds: [row.id] });
  }
  return [...people.values()];
}

function matches(row: Row, query: string, searchPhone: boolean): boolean {
  const compact = (value: string) => value.toLowerCase().replace(/[\s\u3000]+/g, '');
  if (compact(row.customer_name).includes(compact(query))) return true;
  const digits = searchPhone ? normalizePhone(query) : '';
  return digits !== '' && normalizePhone(row.customer_phone ?? '').includes(digits);
}

/** 今日からの予約がある人を、次の来店が近い順に1ページ分だけ返す。取り消し・来なかった・押さえ・退店済みは除く。 */
export async function readUpcomingPeople(db: D1Database, input: {
  storeId: string; from: string; to: string; search: string; searchPhone: boolean; limit: number; offset: number;
}): Promise<{ people: UpcomingPerson[]; total: number; reservationTotal: number; truncated: boolean }> {
  // 開始日時は書き方が混ざるので、索引には前日からの日付だけを使い、境目は時刻として比べる。
  const cap = input.search ? UPCOMING_SEARCH_CAP : UPCOMING_RESERVATION_CAP;
  const found = await db.prepare(`SELECT id, customer_name, customer_phone, line_uid FROM rt_reservations
    WHERE store_id = ? AND starts_at >= date(?, '-1 day') AND julianday(starts_at) >= julianday(?) AND julianday(starts_at) < julianday(?)
      AND status NOT IN ('cancelled', 'no_show') AND hold_expires_at IS NULL AND departed_at IS NULL
    ORDER BY julianday(starts_at), id LIMIT ?`)
    .bind(input.storeId, input.from, input.from, input.to, cap + 1).all<Row>();
  const truncated = found.results.length > cap;
  const rows = truncated ? found.results.slice(0, cap) : found.results;
  let people = groupUpcomingPeople(rows);
  if (input.search) {
    const hit = new Set(rows.filter(row => matches(row, input.search, input.searchPhone)).map(row => row.id));
    people = people.filter(person => person.reservationIds.some(id => hit.has(id)));
  }
  return {
    people: people.slice(input.offset, input.offset + input.limit),
    total: people.length,
    reservationTotal: people.reduce((sum, person) => sum + person.reservationIds.length, 0),
    truncated,
  };
}

/** 予約の詳細の「これまでの来店」と同じ数え方を、ページの全員分まとめて行う。確かめられない人は入れない。 */
export async function readVisitCounts(db: D1Database, storeId: string, people: readonly UpcomingPerson[]): Promise<Map<string, number>> {
  const uids = people.map(person => person.lineUid).filter(Boolean);
  const phones = people.filter(person => !person.lineUid).map(person => person.phone).filter(Boolean);
  const self = JSON.stringify(people.map(person => person.key));
  const visited = `store_id = ? AND status IN ('visited', 'seated') AND id NOT IN (SELECT value FROM json_each(?))`;
  const [byUid, byPhone] = await db.batch<{ value: string; visits: number }>([
    db.prepare(`SELECT line_uid AS value, COUNT(*) AS visits FROM rt_reservations
      WHERE ${visited} AND line_uid IN (SELECT value FROM json_each(?)) GROUP BY line_uid`)
      .bind(storeId, self, JSON.stringify(uids)),
    // 末尾4桁で先に絞り、書き方が違う番号は整えてから比べる。
    db.prepare(`SELECT customer_phone AS value, COUNT(*) AS visits FROM rt_reservations
      WHERE ${visited} AND (substr(customer_phone, -4) IN (SELECT value FROM json_each(?)) OR substr(customer_phone, -4) GLOB '*[^0-9]*')
      GROUP BY customer_phone`)
      .bind(storeId, self, JSON.stringify(phones.map(phone => phone.slice(-4)))),
  ]);
  const uidVisits = new Map(byUid!.results.map(row => [row.value, row.visits]));
  const phoneVisits = new Map<string, number>();
  for (const row of byPhone!.results) {
    const phone = comparablePhone(row.value);
    if (phone) phoneVisits.set(phone, (phoneVisits.get(phone) ?? 0) + row.visits);
  }
  return new Map(people.flatMap(person => person.lineUid ? [[person.key, uidVisits.get(person.lineUid) ?? 0] as const]
    : person.phone ? [[person.key, phoneVisits.get(person.phone) ?? 0] as const] : []));
}

/** 店とつながる LINE アカウントの友だちだけを、ページの全員分まとめて引く。 */
export async function readStoreFriends(db: D1Database, storeId: string, lineUids: readonly string[]): Promise<Map<string, { id: string; pictureUrl: string | null }>> {
  if (lineUids.length === 0) return new Map();
  const found = await db.prepare(`SELECT f.id, f.picture_url, f.line_platform_user_id AS line_uid
    FROM rt_stores s JOIN friends f ON f.line_account_id = s.line_account_id
    WHERE s.id = ? AND f.line_platform_user_id IN (SELECT value FROM json_each(?)) AND ${liveCustomerCondition('f')}`)
    .bind(storeId, JSON.stringify(lineUids)).all<{ id: string; picture_url: string | null; line_uid: string }>();
  return new Map(found.results.map(row => [row.line_uid, { id: row.id, pictureUrl: row.picture_url }]));
}
