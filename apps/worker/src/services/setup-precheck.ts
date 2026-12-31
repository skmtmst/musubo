import { getVersionedAccountSetting } from '@line-crm/db';
import { readHotelStayTimes, readSetupPrecheck, type SetupPrecheckAnswers } from '@line-crm/shared';

export const SETUP_PRECHECK_SETTING_KEY = 'guide.setup_precheck_v1';

/** まだ答えていない店は answers が null（版は0）。壊れた値も「答えていない」と読む。 */
export async function accountSetupPrecheck(db: D1Database, accountId: string): Promise<{ version: number; answers: SetupPrecheckAnswers | null }> {
  const setting = await getVersionedAccountSetting<unknown>(db, accountId, SETUP_PRECHECK_SETTING_KEY);
  return { version: setting?.version ?? 0, answers: setting ? readSetupPrecheck(setting.data) : null };
}

/** 泊まりのプランの時刻。予約の設定と同じ1か所だけに置く（店の時間帯。チェックアウトは翌日）。 */
export const HOTEL_STAY_TIMES_KEY = 'hotel_stay_times';
const FIRST_STAY_TIMES = { checkIn: '15:00', checkOut: '10:00' };

export async function hotelStayTimes(db: D1Database, accountId: string): Promise<{ checkIn: string; checkOut: string }> {
  const row = await db.prepare('SELECT value FROM account_settings WHERE line_account_id=? AND key=?').bind(accountId, HOTEL_STAY_TIMES_KEY).first<{ value: string }>();
  try { return readHotelStayTimes(JSON.parse(row?.value ?? 'null')) ?? FIRST_STAY_TIMES; } catch { return FIRST_STAY_TIMES; }
}

const upsertStayTimes = (db: D1Database, accountId: string, times: { checkIn: string; checkOut: string }) => db.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) SELECT ?,?,?,? WHERE 1
      ON CONFLICT(line_account_id,key) DO UPDATE SET value=excluded.value,updated_at=strftime('%Y-%m-%dT%H:%M:%f','now','+9 hours')`).bind(crypto.randomUUID(), accountId, HOTEL_STAY_TIMES_KEY, JSON.stringify({ checkIn: times.checkIn, checkOut: times.checkOut }));
export async function saveHotelStayTimes(db: D1Database, accountId: string, times: { checkIn: string; checkOut: string }) { await upsertStayTimes(db, accountId, times).run(); return times; }
