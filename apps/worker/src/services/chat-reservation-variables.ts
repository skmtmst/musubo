import { recipientReservationVariables } from './recipient-reservation-variables.js';

export { RECIPIENT_RESERVATION_KEYS as CHAT_RESERVATION_KEYS } from '@line-crm/shared';

/** 手動返信も共通の「今後の有効予約・飲食優先」を使う。旧い入口を保つ。 */
export async function chatReservationVariables(db: D1Database, friendId: string, accountId: string | null): Promise<Record<string, string>> {
  return accountId ? recipientReservationVariables(db,{friendId,accountId}) : {};
}
