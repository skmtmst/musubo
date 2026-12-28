import manifest from './personal-data-columns.json';
import { RETENTION_TABLES, tenantScopeConditionFor } from './data-retention-tables.js';
import { tenantPurgeFinishedCondition } from './tenant-data-retention.js';

export type PersonalEmpty = 'null'|'text'|'object'|'array'|'opaque'|'digest'|'zero'|'redacted';
export interface PersonalColumn { action:'keep'|'clear'|'invoice'|'definition'|'shared'; reason:string; type:string; empty?:PersonalEmpty }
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

/** 保護する代理店は、代理店の利用条件と同じ状態をその文の中で確かめる。 */
function agencyLoginCondition(staffId:string):string {
  return `EXISTS (SELECT 1 FROM agencies ag JOIN staff_members ag_staff ON ag_staff.id=ag.staff_id
    WHERE ag.staff_id=${staffId} AND ag.status='active' AND ag.invite_accepted_at IS NOT NULL
      AND ag_staff.is_active=1 AND ag_staff.totp_enabled_at IS NOT NULL)`;
}

/** 運営・他社の現役の担当者・利用可能な代理店担当者は、所属元が退会してもログイン情報を残す。 */
export function protectedPersonalStaffCondition(staffId:string, includeAgency = true):string {
  return `EXISTS (SELECT 1 FROM staff_members ps WHERE ps.id=${staffId} AND (
    ${includeAgency ? `${agencyLoginCondition('ps.id')} OR ` : ''}EXISTS (SELECT 1 FROM platform_admins pa WHERE pa.staff_id=ps.id AND pa.is_active=1)
    OR EXISTS (SELECT 1 FROM staff_account_scopes sa JOIN line_accounts la ON la.id=sa.line_account_id
      JOIN tenants ot ON ot.id=la.tenant_id WHERE sa.staff_id=ps.id AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
    OR EXISTS (SELECT 1 FROM line_account_hq_admin_memberships hm JOIN line_accounts la ON la.id=hm.line_account_id
      JOIN tenants ot ON ot.id=la.tenant_id WHERE hm.staff_id=ps.id AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
    OR EXISTS (SELECT 1 FROM line_accounts la JOIN tenants ot ON ot.id=la.tenant_id
      WHERE la.id=ps.assigned_line_account_id AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
    OR EXISTS (SELECT 1 FROM staff bs JOIN line_accounts la ON la.id=bs.line_account_id
      JOIN tenants ot ON ot.id=la.tenant_id WHERE bs.staff_member_id=ps.id AND bs.deleted_at IS NULL
      AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
    OR EXISTS (SELECT 1 FROM rt_memberships rm JOIN rt_organizations ro ON ro.id=rm.organization_id
      JOIN tenants ot ON ot.id=ro.tenant_id WHERE rm.staff_id=ps.id AND rm.status='active'
      AND ot.id<>ps.tenant_id AND NOT ${tenantPurgeFinishedCondition('ot')})
  ))`;
}

/** 本体とログイン用の子だけを保護する。他社の権限のために退会した店の権限を残さない。 */
export function personalStaffProtection(table:string, includeAgency = true):string {
  const scope=RETENTION_TABLES[table]?.scope;
  if(table==='staff_members') return ` AND NOT ${protectedPersonalStaffCondition('staff_members.id', includeAgency)}`;
  if(scope?.by==='parent' && scope.parent==='staff_members') return ` AND NOT ${protectedPersonalStaffCondition(`${table}.${scope.column}`, includeAgency && ['auth_known_devices','auth_trusted_logins','staff_two_factor_setup_attempts','staff_passkey_challenges','staff_passkeys'].includes(table))}`;
  return '';
}

/** 所属を証明できない基盤行はnull。推測で他社・運営の行を消さない。 */
export function personalTenantScope(table:string,target:string):string|null {
  if(table==='visit_stamp_cards'||table==='hq_broadcast_runs') return `${table}.tenant_id=${target}`;
  if(['visit_stamp_entries','visit_stamp_redemptions','visit_stamp_checkouts','hq_broadcast_audit'].includes(table)) return `${table}.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=${target})`;
  if(table==='line_message_unsends') return `${table}.line_message_account_key IN (SELECT 'account:'||id FROM line_accounts WHERE tenant_id=${target})`;
  if(table==='booking_assignment_settings') return `EXISTS (SELECT 1 FROM tenants owner WHERE owner.id=${target} AND (
    (scope_kind='staff' AND scope_id IN (SELECT id FROM line_accounts WHERE tenant_id=owner.id)) OR
    (scope_kind='table' AND scope_id IN (SELECT st.id FROM rt_stores st JOIN rt_organizations org ON org.id=st.organization_id WHERE org.tenant_id=owner.id))))`;
  // 専用条件だけを対象とし、他社・未所属の申込みでも使う共通条件は維持する。
  if(table==='musubo_pricing_conditions') return `company_name_key IS NOT NULL AND EXISTS (SELECT 1 FROM registration_applications app
    WHERE app.pricing_condition_id=musubo_pricing_conditions.id AND app.tenant_id=${target}
    AND NOT EXISTS (SELECT 1 FROM registration_applications other WHERE other.pricing_condition_id=app.pricing_condition_id AND other.tenant_id IS NOT app.tenant_id))`;
  if(table==='tenants') return `tenants.id=${target}`;
  if(RETENTION_TABLES[table]?.scope) return `(${tenantScopeConditionFor(table,target)})${personalStaffProtection(table, table !== 'staff_members')}`;
  const staff= `SELECT ps.id FROM staff_members ps WHERE ps.tenant_id=${target} AND NOT ${protectedPersonalStaffCondition('ps.id')}`;
  const requests=`SELECT id FROM hq_support_requests WHERE tenant_id=${target}`;
  const staffTables=['admin_sessions','admin_two_factor_challenges','auth_email_tokens','auth_step_up_attempts','auth_step_up_grants','staff_line_link_codes','platform_admin_invites'];
  if(staffTables.includes(table)) return `${table}.staff_id IN (SELECT ps.id FROM staff_members ps WHERE ps.tenant_id=${target} AND NOT ${protectedPersonalStaffCondition('ps.id', !['staff_line_link_codes','platform_admin_invites'].includes(table))})`;
  if(table==='platform_ai_calls'||table==='platform_knowledge_usage') return `${table}.request_id IN (${requests})`;
  if(table==='platform_knowledge_jobs') return `${table}.request_id IN (${requests})`;
  if(table==='platform_knowledge_articles') return `${table}.source_request_id IN (${requests})`;
  if(table==='hq_broadcast_targets') return `hq_broadcast_targets.run_id IN (SELECT id FROM hq_broadcast_runs WHERE tenant_id=${target})`;
  if(table==='operation_audit') return `operation_audit.friend_id IN (SELECT f.id FROM friends f JOIN line_accounts la ON la.id=f.line_account_id WHERE la.tenant_id=${target})`;
  if(table==='operation_request_receipts') return `operation_request_receipts.actor_id IN (${staff})`;
  if(table==='booking_payment_connections'||table==='booking_stripe_connect_states') return `${table}.line_account_id IN (SELECT id FROM line_accounts WHERE tenant_id=${target})`;
  return null;
}

/** ログインだけを残す代理店担当者にも、会社の権限・LINE・通知の空値を適用する。 */
function personalValues(table:string, preserveAgencyLogin:boolean):Array<[string,string]> {
  const agency = preserveAgencyLogin && table === 'staff_members'
    ? agencyLoginCondition('staff_members.id') : null;
  const login = new Set(['name','email','password_hash','is_active','totp_secret_enc','totp_pending_secret_enc']);
  const values:Array<[string,string]> = personalClearColumns(table).map(([name,c])=>{
    const empty=personalEmptyValue(c.empty!);
    const value=c.empty==='opaque'||c.empty==='digest'
      ? `CASE WHEN ${personalColumnIsEmpty(name,c.empty)} THEN ${name} ELSE ${empty} END` : empty;
    if(agency && login.has(name))return [name,`CASE WHEN ${agency} THEN ${name} ELSE ${value} END`];
    if(agency && name==='role_bundle')return [name,`CASE WHEN ${agency} THEN 'agency' ELSE ${value} END`];
    return [name,value];
  });
  if(agency) values.push(['assigned_line_account_id','NULL'],['can_access_descendant_accounts','0'],
    ['role',`CASE WHEN ${agency} THEN 'staff' ELSE role END`],
    ['access_level',`CASE WHEN ${agency} THEN 'read_only' ELSE access_level END`],
    ['account_scope',`CASE WHEN ${agency} THEN 'accounts' ELSE account_scope END`]);
  return values;
}

export function personalDirtyCondition(table:string, preserveAgencyLogin=false):string {
  const values=personalValues(table,preserveAgencyLogin);
  return values.length?`NOT (${values.map(([name,value])=>{
    const entry=PERSONAL_DATA_COLUMNS[table]?.[name];
    if(entry?.empty && ['opaque','digest'].includes(entry.empty))return personalColumnIsEmpty(`${table}.${name}`,entry.empty);
    return `${table}.${name} IS (${value})`;
  }).join(' AND ')})`:'0';
}
export function personalAssignments(table:string, preserveAgencyLogin=false):string {
  return personalValues(table,preserveAgencyLogin).map(([name,value])=>`${name}=${value}`).join(',');
}
