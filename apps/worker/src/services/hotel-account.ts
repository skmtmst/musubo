import { readNotificationStyle } from './notification-words.js';

/** 「使い方」でホテルを選んだアカウントだけに開く。画面を隠すだけにせず、必ずサーバーで断る。 */
export async function isHotelAccount(db: D1Database, account: string): Promise<boolean> {
  return await readNotificationStyle(db, account) === 'hotel';
}
