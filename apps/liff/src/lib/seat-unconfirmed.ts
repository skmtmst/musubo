import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { restaurantBookingApi } from './api.js';
import { getLineUserId } from './liff-auth.js';
import { logFailure } from './user-message.js';

/**
 * 席の予約で「確定の結果が分からない」間の扱い。
 *
 * 決まり：確定を送った後に結果が分からない（通信の失敗・お店の失敗・内容の競合で受付済みを確かめられない）間は、
 * その仮押さえ（hold.id）の予約をお店に1件だけ読み直して状態を確かめる。日時・人数の似た予約からは推測しない。
 * 端末の時計では決めない。期限切れは、お店がその時の時刻で決めた holdState だけで分かる。
 *   受付済み（status が confirmed） → 受付済みの画面へ（2件目は作らない）
 *   取り消し済み（status が cancelled）・期限切れ（holdState が expired） → 選び直せる
 *   まだ仮押さえ（holdState が held） → 返してから読み直す（返した返事では決めない）
 *   読めない・行が無い・holdState が無い（古いお店側）・形が違う → 新しい仮押さえを作らず「前のご予約が入っている可能性があります」
 * 画面を読み直しても忘れないように、確かめられていない hold.id だけを店・本人ごとに端末へ控える（名前・アレルギーなどは入れない）。
 */

export type HoldCheck =
  | { kind: 'confirmed'; row: RestaurantCustomerBooking }
  | { kind: 'held'; row: RestaurantCustomerBooking }
  | { kind: 'cancelled'; row: RestaurantCustomerBooking }
  | { kind: 'expired'; row: RestaurantCustomerBooking }
  | { kind: 'unknown' };

export const SEAT_UNCONFIRMED_TEXT = {
  unknown: 'ご予約を受け付けたか確認できませんでした。「もう一度確かめる」を押してください。',
  blocked: '前のご予約が入っている可能性があります。予約の一覧で確かめてください。',
  cancelled: 'このご予約は取り消されています。時刻を選び直してください。',
  expired: 'お取りしていた時間が過ぎました。時刻を選び直してください。',
  mineNotCompleted: '前のご予約は受け付けが完了していませんでした。「新しく予約する」からもう一度ご予約いただけます。',
} as const;

/** お店の返事（読めなかった時は null）から、その店のその仮押さえの予約の状態を読む。 */
export function classifyHold(rows: readonly RestaurantCustomerBooking[] | null, storeId: string, holdId: string): HoldCheck {
  const row = Array.isArray(rows) ? rows.find(item => item?.id === holdId) : undefined;
  if (!row || row.storeId !== storeId || !Number.isInteger(row.version)) return { kind: 'unknown' };
  if (row.status === 'confirmed') return { kind: 'confirmed', row };
  if (row.status === 'cancelled') return { kind: 'cancelled', row };
  if (row.status === 'pending' && row.holdState === 'expired') return { kind: 'expired', row };
  if (row.status === 'pending' && row.holdState === 'held') return { kind: 'held', row };
  return { kind: 'unknown' };
}

/** その仮押さえの予約を、お店に1件だけ読み直す（読めない時は unknown）。 */
export async function readHold(storeId: string, holdId: string): Promise<HoldCheck> {
  try {
    return classifyHold((await restaurantBookingApi.mine(storeId, holdId))?.data ?? null, storeId, holdId);
  } catch (cause) {
    logFailure('seat-confirm-reload', cause);
    return { kind: 'unknown' };
  }
}

export const SEAT_UNCONFIRMED_STORAGE_KEY = 'musubo-seat-unconfirmed-v1';
/** 控えの期限。過ぎた控えは読まずに消す。 */
export const SEAT_UNCONFIRMED_TTL_MS = 24 * 60 * 60 * 1000;
type Entry = { holdId: string; expiresAt: number };

/** 本人ごとのハッシュ（作った物は覚えておき、確定を送る直前にその場で控えを書けるようにする）。 */
const ownerHashes = new Map<string, string>();

/** 店・本人ごとの控えの鍵。本人は LINE の番号をそのまま置かず、ハッシュにする。読めない時は null（控えない）。 */
async function ownerKey(storeId: string): Promise<string | null> {
  try {
    const uid = getLineUserId();
    let hash = ownerHashes.get(uid);
    if (!hash) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`seat-unconfirmed:${uid}`));
      hash = Array.from(new Uint8Array(digest).slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
      ownerHashes.set(uid, hash);
    }
    return `${storeId}:${hash}`;
  } catch {
    return null;
  }
}

/**
 * 確定を送る直前に、その場で控えを書く。鍵がまだ無い時だけ false（呼ぶ側は prepareUnconfirmedHoldOwner を待つ）。
 * 本人が分からない・端末に書けない時は、待っても書けないので true。
 */
export function rememberUnconfirmedHoldNow(storeId: string, holdId: string, expiresAt: number, now = Date.now()): boolean {
  let uid: string;
  try { uid = getLineUserId(); } catch { return true; }
  const hash = ownerHashes.get(uid);
  if (!hash) return false;
  writeEntry(`${storeId}:${hash}`, holdId, expiresAt, now);
  return true;
}

/** 本人の控えの鍵を先に用意する（用意が終わった後は、送る直前にその場で控えを書ける）。 */
export async function prepareUnconfirmedHoldOwner(): Promise<void> {
  await ownerKey('');
}

function readAll(now: number): Record<string, Entry> {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SEAT_UNCONFIRMED_STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const entries: Record<string, Entry> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<Entry> | null;
      if (entry && typeof entry.holdId === 'string' && typeof entry.expiresAt === 'number' && entry.expiresAt > now) entries[key] = { holdId: entry.holdId, expiresAt: entry.expiresAt };
    }
    return entries;
  } catch {
    return {};
  }
}

function writeAll(entries: Record<string, Entry>): void {
  try {
    if (Object.keys(entries).length) window.localStorage.setItem(SEAT_UNCONFIRMED_STORAGE_KEY, JSON.stringify(entries));
    else window.localStorage.removeItem(SEAT_UNCONFIRMED_STORAGE_KEY);
  } catch {
    /* 端末に書けない時は、画面の中だけで扱う（読み直すと忘れる） */
  }
}

/** 確かめられていない仮押さえを控える（期限は呼ぶ側が決める。既定は今から24時間）。 */
export async function rememberUnconfirmedHold(storeId: string, holdId: string, expiresAt = Date.now() + SEAT_UNCONFIRMED_TTL_MS, now = Date.now()): Promise<void> {
  const key = await ownerKey(storeId);
  if (key) writeEntry(key, holdId, expiresAt, now);
}

/** 控えを書く。期限を過ぎた控えは書かない（消えた控えを作り直さない）。 */
function writeEntry(key: string, holdId: string, expiresAt: number, now: number): void {
  if (expiresAt <= now) return;
  writeAll({ ...readAll(now), [key]: { holdId, expiresAt } });
}

/** 鍵の用意が済んでいれば、その場でこの店・この本人の控えを読む（未用意の時だけ undefined）。 */
export function storedUnconfirmedEntryNow(storeId: string, now = Date.now()): Entry | null | undefined {
  let uid: string;
  try { uid = getLineUserId(); } catch { return null; }
  const hash = ownerHashes.get(uid);
  if (!hash) return undefined;
  try {
    if (!window.localStorage.getItem(SEAT_UNCONFIRMED_STORAGE_KEY)) return null;
  } catch {
    return null;
  }
  const entries = readAll(now);
  writeAll(entries);
  return entries[`${storeId}:${hash}`] ?? null;
}

/** この店・この本人の控え（無い・期限切れ・読めない時は null）。 */
export async function storedUnconfirmedEntry(storeId: string, now = Date.now()): Promise<Entry | null> {
  const key = await ownerKey(storeId);
  if (!key) return null;
  const entries = readAll(now);
  writeAll(entries);
  return entries[key] ?? null;
}


/** 確かめ終わった控えを消す（ほかの店・ほかの人の控えは残す）。 */
export async function forgetUnconfirmedHold(storeId: string, holdId?: string, now = Date.now()): Promise<void> {
  const key = await ownerKey(storeId);
  if (!key) return;
  const entries = readAll(now);
  if (!entries[key] || (holdId && entries[key].holdId !== holdId)) { writeAll(entries); return; }
  delete entries[key];
  writeAll(entries);
}
