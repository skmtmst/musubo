import { dbTableExists } from '../utils.js';
import { logger } from '@line-crm/shared/server';
import { repairAdjustmentLotShortfall } from './adjustments-lots.js';
import type { MileageLedgerEntry } from './types.js';

/** 確定済みの減額の後処理だけを回収する。台帳追加・財布の減算はしない。 */
export async function recoverAdjustmentLots(db: D1Database, limit = 30): Promise<void> {
  if (!await dbTableExists(db,'mileage_ledger') || !await dbTableExists(db,'mileage_grant_lots')) return;
  const pending = await db.prepare(`SELECT * FROM mileage_ledger
    WHERE entry_type='adjustment' AND amount<0 AND json_valid(metadata) AND json_extract(metadata,'$.lotRepairPending')=1
    ORDER BY created_at,id LIMIT ?`).bind(limit).all<MileageLedgerEntry>();
  for (const entry of pending.results) {
    try {
      if (!await repairAdjustmentLotShortfall(db, entry, -entry.amount)) continue;
      await db.prepare("UPDATE mileage_ledger SET metadata=json_set(metadata,'$.lotRepairPending',json('false')) WHERE id=?")
        .bind(entry.id).run();
    } catch {
      logger.error('mileage_adjustment.lot_repair_deferred');
    }
  }
}
