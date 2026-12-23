import { canEditFeature } from './staff-capability'

/** 飲食店の予約（作成・変更・取消・来店・退店・空き待ち）の権限の鍵。Worker の route の鍵と同じ。 */
export const RESTAURANT_RESERVATION_KEY = '/restaurant-test/reservations'

/** 飲食店の予約を変えられる人か。役割は useStaffRole で確認した値だけを渡す。 */
export function canEditRestaurantReservations(role: string | null): boolean {
  return canEditFeature(RESTAURANT_RESERVATION_KEY, role)
}
