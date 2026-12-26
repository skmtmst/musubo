import { PERSONAL_DATA_COLUMNS, personalTenantScope, personalDirtyCondition, protectedPersonalStaffCondition } from './personal-data-columns.js';
import { RETENTION_TABLES, purgeKeepReferencedCondition, ownerTraceKeepCondition } from './data-retention-tables.js';
import { tenantDueForPurgeCondition, tenantDueForPurgeParams, tenantPersonalReprocessCondition } from './tenant-data-retention.js';

/** 値を返さない読み取り専用の点検。現在の参照関係での件数であり、前段の削除で変わり得る。 */
export async function inspectTenantPersonalData(db:D1Database,tenantId:string,now=new Date().toISOString(),offset=0) {
  const tables=Object.keys(PERSONAL_DATA_COLUMNS).sort();
  const due=await db.prepare(`SELECT id,data_purged_at,CASE WHEN ${tenantDueForPurgeCondition()} THEN 1 ELSE 0 END AS due,
    CASE WHEN ${tenantPersonalReprocessCondition()} THEN 1 ELSE 0 END AS reprocess FROM tenants WHERE id=?`)
    .bind(...tenantDueForPurgeParams(now),...tenantDueForPurgeParams(now),tenantId)
    .first<{id:string;due:number;reprocess:number;data_purged_at:string|null}>();
  if(!due)return null;
  const protectedStaff=await db.prepare(`SELECT count(*) AS n FROM staff_members WHERE tenant_id=? AND ${protectedPersonalStaffCondition('staff_members.id')}`)
    .bind(tenantId).first<{n:number}>();
  const rows=[];
  for(const table of tables.slice(offset,offset+20)){
    const scope=personalTenantScope(table,'?');
    if(!scope){rows.push({table,scope:'unproven',deleteNow:0,clearCandidates:0});continue;}
    const canDelete=RETENTION_TABLES[table]?.category==='purge';
    const remove=canDelete?`1${purgeKeepReferencedCondition(table)}${ownerTraceKeepCondition(table)}`:'0';
    const row=await db.prepare(`SELECT SUM(CASE WHEN ${remove} THEN 1 ELSE 0 END) AS delete_now,
      SUM(CASE WHEN ${personalDirtyCondition(table)} THEN 1 ELSE 0 END) AS clear_candidates FROM ${table} WHERE ${scope}`)
      .bind(tenantId).first<{delete_now:number|null;clear_candidates:number|null}>();
    rows.push({table,scope:'proven',deleteNow:row?.delete_now??0,clearCandidates:row?.clear_candidates??0});
  }
  const archives=await db.prepare(`SELECT count(*) AS count,SUM(CASE WHEN line_items_json IS NULL THEN 1 ELSE 0 END) AS missing_items,SUM(CASE WHEN retain_until IS NULL THEN 1 ELSE 0 END) AS unknown_dates
    FROM billing_invoice_archives WHERE tenant_id=?`).bind(tenantId).first<{count:number;missing_items:number|null;unknown_dates:number|null}>();
  return {tenantId,due:due.due===1,targetKind:due.reprocess===1?'reapproval_required':due.due===1?'first_purge':'not_due',
    previousPurgedAt:due.data_purged_at,protectedStaff:protectedStaff?.n??0,archives:archives?.count??0,
    missingArchiveItems:archives?.missing_items??0,unknownArchiveDates:archives?.unknown_dates??0,rows,nextOffset:offset+20<tables.length?offset+20:null};
}
