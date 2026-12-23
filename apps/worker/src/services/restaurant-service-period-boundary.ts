import { RESTAURANT_DINNER_FROM_MINUTE, validRestaurantDinnerFromMinute, type RestaurantServicePeriodBoundary } from '@line-crm/shared';

/** 店ごとのランチ／ディナーの境目。在庫の配分と同じく account_settings に店ごとのキーで持つ。 */
export const servicePeriodBoundaryKey = 'restaurant.service_period_boundary:';

export type StoredServicePeriodBoundary = RestaurantServicePeriodBoundary & { revision: number };

/** 店の境目を読む。保存が無い・読めない値は既定（15:00・保存なし）。revision は保存の版（無ければ 0）。 */
export async function readServicePeriodBoundary(db: D1Database, storeId: string): Promise<StoredServicePeriodBoundary> {
  const row = await db.prepare(`SELECT a.value, a.confirmation_revision AS revision FROM rt_stores s
    JOIN account_settings a ON a.line_account_id=s.line_account_id AND a.key=? WHERE s.id=?`)
    .bind(servicePeriodBoundaryKey + storeId, storeId).first<{ value: string; revision: number }>();
  if (!row) return { dinnerFromMinute: RESTAURANT_DINNER_FROM_MINUTE, saved: false, revision: 0 };
  let minute: unknown = null;
  try { minute = (JSON.parse(row.value) as { dinnerFromMinute?: unknown }).dinnerFromMinute; } catch { minute = null; }
  return validRestaurantDinnerFromMinute(minute)
    ? { dinnerFromMinute: minute, saved: true, revision: row.revision }
    : { dinnerFromMinute: RESTAURANT_DINNER_FROM_MINUTE, saved: false, revision: row.revision };
}

/**
 * 店の境目を保存する。null は既定に戻す（行は消さず、値を null にして版を上げる。消して作り直すと古い版の保存が通るため）。
 * 読んだときの版（expectedRevision）と違えば保存しない。版0＝まだ行が無いときだけ作る。
 * 店がそのアカウントのものでなければ 'not_found'。
 */
export async function saveServicePeriodBoundary(db: D1Database, storeId: string, dinnerFromMinute: number | null, expectedRevision: number):
  Promise<'not_found' | 'conflict' | { revision: number }> {
  const store = await db.prepare('SELECT line_account_id FROM rt_stores WHERE id=?').bind(storeId).first<{ line_account_id: string | null }>();
  if (!store?.line_account_id) return 'not_found';
  const key = servicePeriodBoundaryKey + storeId, account = store.line_account_id;
  const value = JSON.stringify({ version: 1, dinnerFromMinute });
  const result = expectedRevision === 0
    ? await db.prepare(`INSERT INTO account_settings(id,line_account_id,key,value) VALUES(?,?,?,?) ON CONFLICT(line_account_id,key) DO NOTHING`)
      .bind(crypto.randomUUID(), account, key, value).run()
    : await db.prepare(`UPDATE account_settings SET value=?, updated_at=datetime('now'), confirmation_revision=confirmation_revision+1
        WHERE line_account_id=? AND key=? AND confirmation_revision=?`).bind(value, account, key, expectedRevision).run();
  if (!result.meta.changes) return 'conflict';
  return { revision: (await readServicePeriodBoundary(db, storeId)).revision };
}
