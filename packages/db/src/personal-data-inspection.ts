import textColumns from './personal-data-text-columns.json';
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
  const archives=await db.prepare(`SELECT count(*) AS count,SUM(CASE WHEN line_items_json IS NULL THEN 1 ELSE 0 END) AS missing_items
    FROM billing_invoice_archives WHERE tenant_id=?`).bind(tenantId).first<{count:number;missing_items:number|null}>();
  return {tenantId,due:due.due===1,targetKind:due.reprocess===1?'reapproval_required':due.due===1?'first_purge':'not_due',
    previousPurgedAt:due.data_purged_at,protectedStaff:protectedStaff?.n??0,archives:archives?.count??0,
    missingArchiveItems:archives?.missing_items??0,rows,nextOffset:offset+20<tables.length?offset+20:null};
}

/** 全表の文字列列を調べる。入力値・一致した本文は返さず、列名と件数だけを返す。 */
export async function inspectPersonalDataMarkers(db:D1Database,markers:string[],offset=0) {
  if(!markers.length||markers.length>10||markers.some(m=>!m||m.length>200))throw new Error('invalid_markers');
  const columns=Object.entries(textColumns).flatMap(([table,cols])=>cols.map(column=>({table,column})));
  const matches=[];
  for(const {table,column} of columns.slice(offset,offset+40)){
    const row=await db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE EXISTS
      (SELECT 1 FROM json_each(?) marker WHERE instr(CAST("${column}" AS TEXT),marker.value)>0)`)
      .bind(JSON.stringify(markers)).first<{n:number}>();
    if(row?.n)matches.push({table,column,count:row.n});
  }
  return {matches,checked:Math.min(40,columns.length-offset),nextOffset:offset+40<columns.length?offset+40:null};
}
