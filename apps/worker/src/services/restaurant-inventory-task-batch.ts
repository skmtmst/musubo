import { hasRestaurantInventoryWindowTables } from '@line-crm/db';
export interface InventoryTaskSource {
  reservationId: string;
  source: string;
  event: string;
}

export interface InventoryCloseTaskInput {
  slotId: string;
  channel: string;
  reason: string;
  remaining: number;
  recipientIds: string[];
  sources: InventoryTaskSource[];
}

/** 世代の照合とタスク・再試行用outboxの保存を、同じD1 batchで行う。 */
export async function saveInventoryCloseTasks(
  db: D1Database,
  storeId: string,
  generation: number | null,
  tasks: InventoryCloseTaskInput[],
  reopenSlotIds: string[],
): Promise<void> {
  const windowsAvailable=await hasRestaurantInventoryWindowTables(db);
  const guard = `(? IS NULL OR EXISTS(SELECT 1 FROM rt_inventory_rule_queue WHERE store_id=? AND generation=?))`;
  if (reopenSlotIds.length) {
    await db.prepare(`UPDATE rt_channel_close_tasks SET status='reopen',generation=generation+1,updated_at=datetime('now')
      WHERE slot_id IN (SELECT value FROM json_each(?)) AND store_id=? AND status<>'reopen' AND reason<>'table_conflict'
      AND ${guard}`).bind(JSON.stringify(reopenSlotIds),storeId,generation,storeId,generation).run();
  }
  // 大きな設定変更も、予約枠の数だけD1へ往復しない。
  for (let start = 0; start < tasks.length; start += 100) {
    const rows = tasks.slice(start, start + 100).map(task => {
      const reservations = [...new Set(task.sources.map(source => source.reservationId))];
      const sources = [...new Set(task.sources.map(source => source.source))];
      return {...task,id:crypto.randomUUID(),reservationId:reservations.length===1?reservations[0]:null,
        source:sources.length===1?sources[0]:null};
    });
    const outbox = rows.flatMap(task => task.recipientIds.map(membershipId => ({
      id:crypto.randomUUID(),retryKey:crypto.randomUUID(),slotId:task.slotId,channel:task.channel,membershipId,
    })));
    await db.batch([
      db.prepare(`INSERT INTO rt_channel_close_tasks
        (id,store_id,slot_id,channel,status,reason,remaining_seats,recipient_ids_json,trigger_reservation_id,trigger_source,trigger_sources_json)
        SELECT json_extract(j.value,'$.id'),?,json_extract(j.value,'$.slotId'),json_extract(j.value,'$.channel'),'close',
          json_extract(j.value,'$.reason'),json_extract(j.value,'$.remaining'),json_extract(j.value,'$.recipientIds'),
          json_extract(j.value,'$.reservationId'),json_extract(j.value,'$.source'),json_extract(j.value,'$.sources')
        FROM json_each(?) j WHERE ${guard} ${windowsAvailable?`AND NOT EXISTS(SELECT 1 FROM rt_inventory_window_tasks w JOIN rt_inventory_slots i ON i.id=json_extract(j.value,'$.slotId') WHERE w.store_id=i.store_id AND w.status<>'withdrawn' AND w.channel=json_extract(j.value,'$.channel') AND julianday(w.starts_at)<julianday(i.starts_at,'+'||i.slot_minutes||' minutes') AND julianday(w.ends_at)>julianday(i.starts_at))`:''}
        ON CONFLICT(slot_id,channel) DO UPDATE SET
          trigger_reservation_id=CASE WHEN status='reopen' OR reason<>excluded.reason THEN excluded.trigger_reservation_id ELSE trigger_reservation_id END,
          trigger_source=CASE WHEN status='reopen' OR reason<>excluded.reason THEN excluded.trigger_source ELSE trigger_source END,
          trigger_sources_json=CASE WHEN status='reopen' OR reason<>excluded.reason THEN excluded.trigger_sources_json ELSE trigger_sources_json END,
          status=CASE WHEN status='reopen' OR reason<>excluded.reason THEN 'close' ELSE status END,
          generation=generation+CASE WHEN status='reopen' OR reason<>excluded.reason THEN 1 ELSE 0 END,
          reason=excluded.reason,remaining_seats=excluded.remaining_seats,recipient_ids_json=excluded.recipient_ids_json,updated_at=datetime('now')`)
        .bind(storeId,JSON.stringify(rows),generation,storeId,generation),
      db.prepare(`INSERT OR IGNORE INTO rt_inventory_notification_outbox(id,task_id,generation,membership_id,retry_key)
        SELECT json_extract(j.value,'$.id'),t.id,t.generation,json_extract(j.value,'$.membershipId'),json_extract(j.value,'$.retryKey')
        FROM json_each(?) j JOIN rt_channel_close_tasks t ON t.store_id=?
          AND t.slot_id=json_extract(j.value,'$.slotId') AND t.channel=json_extract(j.value,'$.channel')
        WHERE ${guard}`).bind(JSON.stringify(outbox),storeId,generation,storeId,generation),
    ]);
  }
}
