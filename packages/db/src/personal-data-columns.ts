import manifest from './personal-data-columns.json';
import { RETENTION_TABLES, tenantScopeConditionFor } from './data-retention-tables.js';
import { tenantPurgeFinishedCondition } from './tenant-data-retention.js';

export type PersonalEmpty = 'null'|'text'|'object'|'array'|'opaque'|'digest'|'zero'|'redacted';
export interface PersonalColumn { action:'keep'|'clear'|'invoice'|'definition'; reason:string; type:string; empty?:PersonalEmpty }
/** bootstrapの列を1つずつ判断した台帳。未知の列を名前から推測しない。 */
export const PERSONAL_DATA_COLUMNS = manifest as Record<string,Record<string,PersonalColumn>>;

export function personalEmptyValue(empty:PersonalEmpty):string {
  return {null:'NULL',text:"''",object:"'{}'",array:"'[]'",zero:'0',redacted:"'消去済み'",
    opaque:"'purged:' || lower(hex(randomblob(16)))",digest:"'purged:' || lower(hex(randomblob(28))) || '0'"}[empty];
}
export function personalColumnIsEmpty(column:string, empty:PersonalEmpty):string {
  if (empty==='opaque') return `(${column} GLOB 'purged:*' AND length(${column})=39 AND substr(${column},8) NOT GLOB '*[^0-9a-f]*')`;
  if (empty==='digest') return `(${column} GLOB 'purged:*' AND length(${column})=64 AND substr(${column},8) NOT GLOB '*[^0-9a-f]*')`;
  return `${column} IS ${personalEmptyValue(empty)}`;
}
export function personalClearColumns(table:string):Array<[string,PersonalColumn]> {
  if (table==='billing_invoice_archives') return [];
  return Object.entries(PERSONAL_DATA_COLUMNS[table]??{}).filter(([,c])=>c.action==='clear'||c.action==='invoice');
}

/** 運営または他社の現役の担当者は、所属元が退会してもログイン情報を残す。 */
export function protectedPersonalStaffCondition(staffId:string):string {
  return `EXISTS (SELECT 1 FROM staff_members ps WHERE ps.id=${staffId} AND (
    EXISTS (SELECT 1 FROM platform_admins pa WHERE pa.staff_id=ps.id AND pa.is_active=1)
    OR EXISTS (SELECT 1 FROM staff_account_scopes sa JOIN line_accounts la ON la.id=sa.line_account_id
      JOIN tenants ot ON ot.id=la.tenant_id WHERE sa.staff_id=ps.id AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
    OR EXISTS (SELECT 1 FROM line_account_hq_admin_memberships hm JOIN line_accounts la ON la.id=hm.line_account_id
      JOIN tenants ot ON ot.id=la.tenant_id WHERE hm.staff_id=ps.id AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
    OR EXISTS (SELECT 1 FROM rt_memberships rm JOIN rt_organizations ro ON ro.id=rm.organization_id
      JOIN tenants ot ON ot.id=ro.tenant_id WHERE rm.staff_id=ps.id AND rm.status='active'
      AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
  ))`;
}

/** 本体とログイン用の子だけを保護する。他社の権限のために退会した店の権限を残さない。 */
export function personalStaffProtection(table:string):string {
  const scope=RETENTION_TABLES[table]?.scope;
  if(table==='staff_members') return ` AND NOT ${protectedPersonalStaffCondition('staff_members.id')}`;
  if(scope?.by==='parent' && scope.parent==='staff_members') return ` AND NOT ${protectedPersonalStaffCondition(`${table}.${scope.column}`)}`;
  return '';
}

/** 所属を証明できない基盤行はnull。推測で他社・運営の行を消さない。 */
export function personalTenantScope(table:string,target:string):string|null {
  if(table==='tenants') return `tenants.id=${target}`;
  if(RETENTION_TABLES[table]?.scope) return `(${tenantScopeConditionFor(table,target)})${personalStaffProtection(table)}`;
  const staff= `SELECT ps.id FROM staff_members ps WHERE ps.tenant_id=${target} AND NOT ${protectedPersonalStaffCondition('ps.id')}`;
  const requests=`SELECT id FROM hq_support_requests WHERE tenant_id=${target}`;
  const staffTables=['admin_sessions','admin_two_factor_challenges','auth_email_tokens','auth_step_up_attempts','auth_step_up_grants','staff_line_link_codes','platform_admin_invites'];
  if(staffTables.includes(table)) return `${table}.staff_id IN (${staff})`;
  if(table==='platform_ai_calls'||table==='platform_knowledge_usage') return `${table}.request_id IN (${requests})`;
  if(table==='platform_knowledge_jobs') return `${table}.request_id IN (${requests})`;
  if(table==='platform_knowledge_articles') return `${table}.source_request_id IN (${requests})`;
  if(table==='hq_broadcast_targets') return `hq_broadcast_targets.run_id IN (SELECT id FROM hq_broadcast_runs WHERE tenant_id=${target})`;
  if(table==='operation_audit') return `operation_audit.friend_id IN (SELECT f.id FROM friends f JOIN line_accounts la ON la.id=f.line_account_id WHERE la.tenant_id=${target})`;
  if(table==='operation_request_receipts') return `operation_request_receipts.actor_id IN (${staff})`;
  if(table==='booking_payment_connections'||table==='booking_stripe_connect_states') return `${table}.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=${target})`;
  return null;
}

export function personalDirtyCondition(table:string):string {
  const columns=personalClearColumns(table);
  return columns.length?`NOT (${columns.map(([name,c])=>personalColumnIsEmpty(`${table}.${name}`,c.empty!)).join(' AND ')})`:'0';
}
export function personalAssignments(table:string):string {
  return personalClearColumns(table).map(([name,c])=>{
    const value = personalEmptyValue(c.empty!);
    // 生成済みの空値は変えず、再試行でも同じ行を保つ。元の秘密から値を作らない。
    return `${name}=${c.empty === 'opaque' || c.empty === 'digest'
      ? `CASE WHEN ${personalColumnIsEmpty(name,c.empty)} THEN ${name} ELSE ${value} END` : value}`;
  }).join(',');
}
