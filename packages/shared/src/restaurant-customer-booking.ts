import type { RestaurantReservationAllergy } from './restaurant-reservation-allergies.js';

export type RestaurantUnavailableReason =
  | 'temporary_closed' | 'private_event' | 'regular_closed' | 'full'
  /** 受付の締め切り（当日の締め・営業の最後の枠）を過ぎた。満席ではない。 */
  | 'cutoff'
  /** どの卓（結合を含む）にも座れない人数。空くことがないので満席・キャンセル待ちにしない。 */
  | 'party_too_large';
export interface RestaurantLateArrivalPolicy {
  cancelAfterMinutes: number;
  message: string;
}
export interface RestaurantCustomerDetails {
  note?: string | null;
  customerPhone?: string | null;
  customerName?: string | null;
  customerBirthday?: string | null;
  allergyNote?: string | null;
  allergies?: RestaurantReservationAllergy[];
  expectedFormVersion?: number;
}
export interface RestaurantCustomerConfirmInput extends RestaurantCustomerDetails {
  referralId?: string;
  expectedVersion: number;
}

export interface RestaurantCustomerCourse {
  id: string; name: string; durationMinutes: number; price: number; allergens: string[]; photoUrl?: string | null;
  /** お客さまに見せる説明。古い返事には無い。 */
  description?: string | null;
  /** 出す時間帯。空ならいつでも出す。 */
  servicePeriods?: RestaurantServicePeriod[];
}
export type RestaurantServicePeriod = 'lunch' | 'dinner';
/** 店の営業時間の1つの部（店の時刻 HH:MM）。closesAt が opensAt 以下なら日をまたぐ。 */
export interface RestaurantOpeningPeriod { opensAt: string; closesAt: string; }
const openingMinute = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** 部と部の間がこれより短い休みは、同じ部の入れ替え（二部制のディナーなど）とみなしてつなぐ。 */
export const RESTAURANT_SERVICE_BREAK_MIN_MINUTES = 60;
export const RESTAURANT_DINNER_FROM_MINUTE = 15 * 60;
/** 店ごとのランチ／ディナーの境目。saved は店が自分で保存したか（既定のままなら false）。 */
export interface RestaurantServicePeriodBoundary { dinnerFromMinute: number; saved: boolean; }
export const RESTAURANT_DINNER_FROM_CHOICES_MINUTE = { min: 10 * 60, max: 21 * 60, step: 30 } as const;
/** 店が選べる「ディナーの始まり」か（30分刻み・10:00〜21:00）。 */
export function validRestaurantDinnerFromMinute(value: unknown): value is number {
  const { min, max, step } = RESTAURANT_DINNER_FROM_CHOICES_MINUTE;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max && value % step === 0;
}
/**
 * その日の営業の部から、ある部がランチかディナーかを決める（店ごとの営業時間の区切りで分ける）。
 * - 部を始まりの順に並べ、休みが60分未満の部どうしはつないで1つの部にする（席の入れ替えの短い間を昼夜の区切りとみなさない）
 * - 区切りで分かれた各部を、その部の始まる時刻で決める（店の境目 dinnerFromMinute より前＝ランチ、以降＝ディナー。既定は RESTAURANT_DINNER_FROM_MINUTE）
 * - 区切りの無い日（通し営業）は、店が境目を保存したときだけ、枠の始まり slotStartMinute で分ける。既定のままでも昼だけ・夜だけの営業は判定し、境目をまたぐ通し営業だけ null＝判定しない（止めない）
 * 画面のランチ／ディナーの切り替えと、予約の API のコースの判定はこの関数だけを使う。
 */
export function restaurantServicePeriodOfPart(
  dayPeriods: readonly RestaurantOpeningPeriod[],
  part: RestaurantOpeningPeriod,
  boundary: RestaurantServicePeriodBoundary = { dinnerFromMinute: RESTAURANT_DINNER_FROM_MINUTE, saved: false },
  slotStartMinute?: number,
): RestaurantServicePeriod | null {
  const sorted = [...dayPeriods].sort((x, y) => openingMinute(x.opensAt) - openingMinute(y.opensAt));
  const blocks: Array<{ start: number; end: number; members: RestaurantOpeningPeriod[] }> = [];
  for (const p of sorted) {
    const start = openingMinute(p.opensAt), end = openingMinute(p.closesAt) + (openingMinute(p.closesAt) <= start ? 1440 : 0);
    const last = blocks[blocks.length - 1];
    if (last && start - last.end < RESTAURANT_SERVICE_BREAK_MIN_MINUTES) { last.end = Math.max(last.end, end); last.members.push(p); }
    else blocks.push({ start, end, members: [p] });
  }
  if (blocks.length < 2) {
    if (!blocks.length || !blocks[0].members.some(m => m.opensAt === part.opensAt && m.closesAt === part.closesAt)) return null;
    if (!boundary.saved) {
      const block = blocks[0];
      if (block.start >= RESTAURANT_DINNER_FROM_MINUTE) return 'dinner';
      if (block.end <= RESTAURANT_DINNER_FROM_MINUTE) return 'lunch';
      return null;
    }
    if (slotStartMinute === undefined) return null;
    return slotStartMinute < boundary.dinnerFromMinute ? 'lunch' : 'dinner';
  }
  const block = blocks.find((b) => b.members.some((m) => m.opensAt === part.opensAt && m.closesAt === part.closesAt));
  if (!block) return null;
  return block.start < boundary.dinnerFromMinute ? 'lunch' : 'dinner';
}
/** そのコースをその枠（servicePeriod）に出せるか。時間帯の決まりが無いコース・判定できない枠（通し営業）は止めない。 */
export function restaurantCourseServesIn(course: { servicePeriods?: readonly string[] | null } | null | undefined, servicePeriod: RestaurantServicePeriod | null | undefined): boolean {
  const periods = (course?.servicePeriods ?? []).filter((p) => p === 'lunch' || p === 'dinner');
  return !servicePeriod || periods.length === 0 || periods.includes(servicePeriod);
}
export interface RestaurantReferralCandidate {
  storeId: string; storeName: string; distanceKm: number; startsAt: string; endsAt: string; bookingUrl: string;
}
export interface RestaurantCustomerSlot {
  startsAt: string;
  endsAt: string;
  available: boolean;
  remainingTables: number;
  seatTypes: string[];
  unavailableReason?: RestaurantUnavailableReason;
  /** 店の営業時間の区切りで決めたランチ／ディナー。区切りの無い日（通し営業）は null。 */
  servicePeriod?: RestaurantServicePeriod | null;
}
export interface RestaurantCustomerAvailability {
  storeId: string;
  date: string;
  guestCount: number;
  slots: RestaurantCustomerSlot[];
  unavailableReason?: RestaurantUnavailableReason;
  lateArrivalPolicy?: RestaurantLateArrivalPolicy;
  cancelDeadlineMinutesBefore: number;
  cutoffMinutesBefore: number;
}
export interface RestaurantCustomerHoldInput extends RestaurantCustomerDetails {
  storeId: string;
  startsAt: string;
  guestCount: number;
  requestId: string;
  courseId?: string | null;
}
export interface RestaurantCustomerBooking {
  allergyState?: import('./allergy-state.js').AllergyState['state'];
  allergenOverlap?: string[];
  id: string;
  storeId: string;
  startsAt: string;
  endsAt: string;
  guestCount: number;
  status: string;
  version: number;
  holdExpiresAt: string | null;
  /** 仮押さえ（status が pending）の時だけ。サーバーの今の時刻で決めた、まだ席を押さえているか（held）・期限切れ（expired）。 */
  holdState?: 'held' | 'expired';
  note: string | null;
  customerPhone: string | null;
  customerName?: string;
  allergyNote?: string | null;
  allergies?: RestaurantReservationAllergy[] | null;
  seatType: string | null;
  courseId?: string | null;
  courseName?: string | null;
}
