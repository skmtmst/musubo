import { DEFAULT_TENANT_ID } from '@line-crm/shared';

export type AccountOperator = {id:string;name:string;role:string;permission_keys:string;is_active:number;invite_status:string};

/** 対象の全店舗を担当する有効な運用者。店なしの旧データは既定統括だけ。 */
export async function accountOperators(db:D1Database, accountIds:ReadonlyArray<string|null>):Promise<AccountOperator[]> {
  if (!accountIds.length) return [];
  const rows=await db.prepare(`SELECT sm.id,sm.name,sm.role,sm.permission_keys,sm.is_active,sm.invite_status
    FROM staff_members sm WHERE sm.is_active=1 AND sm.invite_status='active' AND sm.access_level='full'
    AND NOT EXISTS(SELECT 1 FROM json_each(?) target WHERE
      (target.value IS NULL AND (COALESCE(sm.tenant_id,?)<>? OR COALESCE(sm.account_scope,'all')<>'all'))
      OR (target.value IS NOT NULL AND NOT EXISTS(SELECT 1 FROM line_accounts la WHERE la.id=target.value
        AND COALESCE(la.tenant_id,?)=COALESCE(sm.tenant_id,?)
        AND (COALESCE(sm.account_scope,'all')='all' OR EXISTS(
          SELECT 1 FROM staff_account_scopes sas WHERE sas.staff_id=sm.id AND sas.line_account_id=la.id)))))
    ORDER BY sm.name,sm.id`).bind(JSON.stringify(accountIds),DEFAULT_TENANT_ID,DEFAULT_TENANT_ID,DEFAULT_TENANT_ID,DEFAULT_TENANT_ID).all<AccountOperator>();
  return rows.results??[];
}

export async function bulkRunAccountIds(db:D1Database,runId:string):Promise<Array<string|null>> {
  const rows=await db.prepare('SELECT DISTINCT line_account_id FROM friend_bulk_run_items WHERE run_id=?').bind(runId).all<{line_account_id:string|null}>();
  return rows.results.map(r=>r.line_account_id);
}
