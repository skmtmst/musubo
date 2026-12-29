import { dataKeptUntilJst } from '@line-crm/shared';
import { PERSONAL_DATA_COLUMNS, personalTenantScope, personalDirtyCondition, protectedPersonalStaffCondition } from './personal-data-columns.js';
import { RETENTION_TABLES, purgeKeepReferencedCondition, ownerTraceKeepCondition } from './data-retention-tables.js';
import { tenantDueForPurgeCondition, tenantDueForPurgeParams, tenantPersonalReprocessCondition } from './tenant-data-retention.js';

/** 値を返さない読み取り専用の点検。現在の参照関係での件数であり、前段の削除で変わり得る。 */
export async function inspectTenantPersonalData(db:D1Database,tenantId:string,now=new Date().toISOString(),offset=0) {
  const tables=[...new Set([...Object.keys(PERSONAL_DATA_COLUMNS),...Object.keys(RETENTION_TABLES).filter(table=>RETENTION_TABLES[table]?.category==='purge')])].sort();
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
      SUM(CASE WHEN ${personalDirtyCondition(table, true)} THEN 1 ELSE 0 END) AS clear_candidates FROM ${table} WHERE ${scope}`)
      .bind(tenantId).first<{delete_now:number|null;clear_candidates:number|null}>();
    rows.push({table,scope:'proven',deleteNow:row?.delete_now??0,clearCandidates:row?.clear_candidates??0});
  }
  const archives=await db.prepare(`SELECT count(*) AS count,SUM(CASE WHEN line_items_json IS NULL THEN 1 ELSE 0 END) AS missing_items,SUM(CASE WHEN retain_until IS NULL THEN 1 ELSE 0 END) AS unknown_dates
    FROM billing_invoice_archives WHERE tenant_id=?`).bind(tenantId).first<{count:number;missing_items:number|null;unknown_dates:number|null}>();
  return {tenantId,due:due.due===1,targetKind:due.reprocess===1?'reapproval_required':due.due===1?'first_purge':'not_due',
    previousPurgedAt:due.data_purged_at,protectedStaff:protectedStaff?.n??0,archives:archives?.count??0,
    missingArchiveItems:archives?.missing_items??0,unknownArchiveDates:archives?.unknown_dates??0,rows,nextOffset:offset+20<tables.length?offset+20:null};
}

/** 会社を1件、表を既存previewと同じ20件ずつ点検する。応答にも監査にも顧客の値を載せない。 */
export async function listEndedTenantRetentionPreview(db:D1Database, after='', tableOffset=0, now=new Date().toISOString(), currentTenantId='') {
  const continuation=currentTenantId!=='';
  const tenant=await db.prepare(`SELECT t.id,t.name,t.retention_anchor_at,t.purge_requested_at,c.ended_at,c.resumption_requested_at
    FROM tenants t JOIN musubo_tenant_billing c ON c.tenant_id=t.id
    WHERE c.status='ended' AND (t.id=? OR t.id>?) ORDER BY t.id LIMIT 1`)
    .bind(currentTenantId,continuation?currentTenantId:after)
    .first<{id:string;name:string;retention_anchor_at:string|null;purge_requested_at:string|null;ended_at:string|null;resumption_requested_at:string|null}>();
  if(!tenant)return {companies:[],next:null};
  const offset=tenant.id===currentTenantId?tableOffset:0;
  const preview=await inspectTenantPersonalData(db,tenant.id,now,offset);
  const anchor=tenant.retention_anchor_at;
  const lastFullDay=anchor && Number.isFinite(Date.parse(anchor)) ? dataKeptUntilJst(anchor) : null;
  const rows=preview?.rows??[];
  return {companies:[{tenantId:tenant.id,companyName:tenant.name,endedAt:tenant.ended_at,
    retentionAnchorAt:anchor,lastFullDay,resumptionInProgress:tenant.resumption_requested_at!==null,resumptionStartedAt:tenant.resumption_requested_at,earlyPurgeRequested:tenant.purge_requested_at!==null,
    rows,deleteRowsOnPage:rows.reduce((sum,row)=>sum+row.deleteNow,0),
    clearRowsOnPage:rows.reduce((sum,row)=>sum+row.clearCandidates,0)}],
    next:preview?.nextOffset!==null && preview?.nextOffset!==undefined
      ? {after,currentTenantId:tenant.id,tableOffset:preview.nextOffset} : {after:tenant.id,currentTenantId:'',tableOffset:0}};
}
