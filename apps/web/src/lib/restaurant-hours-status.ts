import type { RestaurantHoursStatus, RestaurantOpeningHours } from '@line-crm/shared'

export const HOURS_STATUS_MESSAGE: Record<RestaurantHoursStatus, string> = {
  available: 'Googleビジネスの営業時間を使っています。',
  closed: 'Googleビジネスでは全曜日が休みになっています。',
  temporarily_closed: 'Googleビジネスでは臨時休業中です。',
  permanently_closed: 'Googleビジネスでは閉業になっています。',
  unavailable: 'Googleビジネスの営業時間を確認できません。接続と営業時間を確認して、再読み込みしてください。',
  unconfigured: '予約用の営業時間が未設定です。予約を受ける時間を設定してください。',
}

/** APIの切り替え中も、読めない時間を全休で補わない。 */
export function openingHoursStatus(value: Pick<RestaurantOpeningHours, 'hours' | 'googleStatus'> & { hoursStatus?: RestaurantHoursStatus }): RestaurantHoursStatus {
  if (value.hoursStatus) return value.hoursStatus
  if (value.googleStatus && value.googleStatus !== 'connected') return 'unavailable'
  if (!value.hours?.length) return value.googleStatus ? 'unavailable' : 'unconfigured'
  if (value.hours.some(day => day.periods.length > 0)) return 'available'
  return value.googleStatus ? 'unavailable' : 'closed'
}
