import type { RestaurantCustomerAvailability, RestaurantCustomerBooking, RestaurantCustomerCourse, RestaurantReservationFormSettings } from '@line-crm/shared';
import { readLiffResponse } from './api-error.js';

export interface RestaurantInitialOptions {
  date?: string;
  guestCount: number;
  mine?: boolean;
}
export interface RestaurantLinkResponse {
  success: true;
  data: {
    id: string;
    name: string;
    timezone: string;
    reservationForm?: RestaurantReservationFormSettings;
    /** アレルギーの候補（管理画面・友だち情報と同じアカウントの一覧）。 */
    allergyOptions?: string[];
    initial?: {
      bookings?: RestaurantCustomerBooking[];
      dates: string[];
      courses: RestaurantCustomerCourse[];
      availability: Array<RestaurantCustomerAvailability | null | { error: 'unavailable' }>;
      mineOnly?: true;
      cancelDeadlineMinutesBefore?: number;
    };
  };
}

export function restaurantInitialOptions(params: URLSearchParams): RestaurantInitialOptions {
  const guests = Number(params.get('guestCount'));
  return { date: params.get('date') ?? undefined, guestCount: Number.isInteger(guests) && guests >= 1 && guests <= 100 ? guests : 0, mine: params.get('view') === 'mine' };
}

export function restaurantLinkPath(token: string, initial?: RestaurantInitialOptions): string {
  const query = initial && (initial.guestCount > 0 || initial.mine) ? `?${new URLSearchParams({ initial: '1', guestCount: String(initial.guestCount), ...(initial.mine ? { mine: '1', mineOnly: '1' } : {}), ...(initial.date ? { date: initial.date } : {}) })}` : '';
  return `/api/liff/restaurant/link/${encodeURIComponent(token)}${query}`;
}

export interface RestaurantInitialPrefetch {
  path: string;
  liffId: string;
  result: Promise<RestaurantLinkResponse | null>;
}

/** 未描画の入口で、通常の本人確認つきGETを先行させる。紐付け前に失敗した時は画面で読み直す。 */
export function prefetchRestaurantInitial(location: URL, liffId: string, idToken: string): RestaurantInitialPrefetch | undefined {
  const legacy = location.pathname.match(/\/restaurant\/reserve\/([^/]+)$/)?.[1];
  let token = location.searchParams.get('token');
  if (token === null && legacy) {
    try { token = decodeURIComponent(legacy); } catch { return; }
  }
  if (!token) return;
  const path = restaurantLinkPath(token, restaurantInitialOptions(location.searchParams));
  const url = new URL(`${import.meta.env.VITE_API_BASE ?? ''}${path}`, location.origin);
  url.searchParams.set('liffId', liffId);
  const result = Promise.resolve().then(() => fetch(url.toString(), { cache: 'no-store', headers: { Authorization: `Bearer ${idToken}` } }))
    .then(readLiffResponse<RestaurantLinkResponse>)
    .then(response => typeof response.data?.id === 'string' && typeof response.data?.timezone === 'string' ? response : null)
    .catch(() => null);
  return { path, liffId, result };
}
