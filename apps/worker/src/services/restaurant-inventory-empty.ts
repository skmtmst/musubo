import { hasRestaurantInventoryWindowTables } from '@line-crm/db';
/**
 * Counts are trigger-owned. If no media or old derived tasks exist, only discard
 * their queue. Test and deletion share one transaction, so a concurrent setting
 * edit either precedes this guard or leaves a new queue after the batch commits.
 */
export async function clearUnusedInventoryRuleQueue(db:D1Database,storeId:string):Promise<boolean> {
  const windowsAvailable=await hasRestaurantInventoryWindowTables(db);
  const empty=`NOT EXISTS(SELECT 1 FROM rt_store_media_links l JOIN rt_media m ON m.id=l.media_id
      AND (m.tenant_id IS NULL OR m.tenant_id=(SELECT COALESCE(o.tenant_id,'00000000-0000-4000-8000-000000000001')
        FROM rt_stores s JOIN rt_organizations o ON o.id=s.organization_id WHERE s.id=l.store_id))
      WHERE l.store_id=? AND l.close_on_booking=1 AND m.accepts_reservations=1)
    AND NOT EXISTS(SELECT 1 FROM rt_channel_close_tasks WHERE store_id=?)
    AND NOT EXISTS(SELECT 1 FROM rt_reservation_close_tasks WHERE store_id=?)
    AND NOT EXISTS(SELECT 1 FROM rt_closure_close_tasks WHERE store_id=?)
    ${windowsAvailable?'AND NOT EXISTS(SELECT 1 FROM rt_inventory_window_tasks WHERE store_id=?)':''}`;
  const results=await db.batch([
    db.prepare(`DELETE FROM rt_inventory_rule_queue WHERE store_id=? AND ${empty}`)
      .bind(storeId,storeId,storeId,storeId,storeId,...(windowsAvailable?[storeId]:[])),
    db.prepare(`DELETE FROM rt_inventory_rule_source_events WHERE store_id=?
      AND NOT EXISTS(SELECT 1 FROM rt_inventory_rule_queue WHERE store_id=?) AND ${empty}`)
      .bind(storeId,storeId,storeId,storeId,storeId,storeId,...(windowsAvailable?[storeId]:[])),
  ]);
  return results[0].meta.changes>0;
}
