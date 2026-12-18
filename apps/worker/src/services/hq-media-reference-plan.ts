import {RETENTION_TABLES,tenantScopeCondition} from '@line-crm/db';
import schema from './hq-media-reference-schema.json';
export const referenceSchema=schema as unknown as Record<string,Array<[string,string]>>;
const inventory=referenceSchema;
const quoted=(name:string)=>`"${name.replaceAll('"','""')}"`;
export function referenceScope(table:string):string|null {
  const columns=new Set(inventory[table].map(([name])=>name));
  if(['media','media_versions','media_usages','hq_media_readonly_copies'].includes(table))return `${quoted(table)}.${table==='media'?'id':'media_id'} IN(
    WITH target(tenant_id) AS(SELECT ?) SELECT id FROM media WHERE line_account_id IN
      (SELECT id FROM line_accounts WHERE tenant_id=(SELECT tenant_id FROM target))
    UNION SELECT media_id FROM hq_media WHERE tenant_id=(SELECT tenant_id FROM target)
    UNION SELECT id FROM media WHERE line_account_id IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media h WHERE h.media_id=media.id))`;
  if(columns.has('tenant_id'))return `${quoted(table)}.tenant_id=?`;
  if(RETENTION_TABLES[table]?.scope)return tenantScopeCondition(table);
  if(columns.has('line_account_id'))return `${quoted(table)}.line_account_id IN(SELECT id FROM line_accounts WHERE tenant_id=?)`;
  if(table==='tenants')return 'tenants.id=?';
  // 所属列のない共通定義・運用記録は、対象原本の不変ID/鍵だけを照合する。
  return null;
}

/** 原本そのものの所有台帳は使用先にしない。他の原本・店のコピーのURLは照合する。 */
export function referenceOwnerFilter(table:string,identity:boolean,versionId?:string):string {
  if(!identity){
    if(table==='media_versions' && versionId)return 'id<>?';
    return '';
  }
  if(table==='media')return 'id<>?';
  if(['media_versions','hq_media','hq_media_publications'].includes(table))return 'media_id<>?';
  if(table==='banner_images')return '(media_id<>? OR deleted_at IS NULL)';
  if(['hq_media_trash','hq_media_deliveries'].includes(table))return 'hq_media_id NOT IN(SELECT id FROM hq_media WHERE media_id=?)';
  return '';
}


export const REFERENCE_TABLE_EXCLUSIONS:Record<string,string>={
 hq_media_cleanup_jobs:'ownership and progress ledger',hq_media_cleanup_checks:'transaction guard',hq_media_reference_dirty:'reference invalidation ledger',hq_media_cleanup_alerts:'notification outbox',hq_media_storage_reservations:'storage ownership ledger',media_file_scans:'security inspection metadata, not a rendering consumer',audit_events:'operation metadata; delivery source is checked separately',operation_audit:'operation metadata; not a rendering consumer',
};
