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
  /** 出す時間帯。空ならいつでも出す。 */
  servicePeriods?: RestaurantServicePeriod[];
}
export type RestaurantServicePeriod = 'lunch' | 'dinner';
/** ランチとディナーの境目（店の時刻）。この時刻より前に始まる枠はランチ。 */
export const RESTAURANT_DINNER_FROM_MINUTE = 16 * 60;
/** 始まりの時刻（店の時間帯）がランチかディナーか。 */
export function restaurantServicePeriodAt(startsAt: string, timeZone: string): RestaurantServicePeriod {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(startsAt)).map((p) => [p.type, p.value]));
  return Number(parts.hour) * 60 + Number(parts.minute) < RESTAURANT_DINNER_FROM_MINUTE ? 'lunch' : 'dinner';
}
/** そのコースをその時刻に出せるか。時間帯の決まりが無いコースはいつでも出せる。 */
export function restaurantCourseServesAt(course: { servicePeriods?: readonly string[] | null } | null | undefined, startsAt: string, timeZone: string): boolean {
  const periods = (course?.servicePeriods ?? []).filter((p) => p === 'lunch' || p === 'dinner');
  return periods.length === 0 || periods.includes(restaurantServicePeriodAt(startsAt, timeZone));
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
  note: string | null;
  customerPhone: string | null;
  customerName?: string;
  allergyNote?: string | null;
  allergies?: RestaurantReservationAllergy[] | null;
  seatType: string | null;
  courseId?: string | null;
  courseName?: string | null;
}
