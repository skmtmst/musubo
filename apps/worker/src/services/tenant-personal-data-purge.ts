import {
  PERSONAL_DATA_COLUMNS, RETENTION_TABLES, PURGE_KEPT_ROWS, protectedPersonalStaffCondition,
  personalAssignments, personalDirtyCondition, personalTenantScope,
  tenantDueForPurgeCondition, tenantDueForPurgeParams, tenantPurgePermissionCondition,
  purgeTablesChildFirst, scopePassesSharingRoot, tenantScopeCondition,
  purgeKeepReferencedCondition, ownerTraceKeepCondition,
} from '@line-crm/db';

export interface PersonalPurgeChunk {
  pickSql:string;
  pickParams:unknown[];
  before?:D1PreparedStatement[];
  after?:()=>Promise<void>;
  deletedObjects?:number;
}
export type PersonalPurgePrepare=(table:string,condition:string,params:unknown[],limit:number)=>Promise<PersonalPurgeChunk|null>;

/** 共有を解く途中でも、フォームを次回たどれる最後の会社との紐づけを残す。 */
export function personalSharedLinkCondition(table:string):string {
  if(table==='line_accounts')return ` AND NOT EXISTS (SELECT 1 FROM form_accounts link JOIN forms f ON f.id=link.form_id WHERE link.line_account_id=line_accounts.id)`;
  if(table!=='form_accounts')return '';
  return ` AND (NOT EXISTS (SELECT 1 FROM forms f WHERE f.id=form_accounts.form_id)
    OR EXISTS (SELECT 1 FROM form_accounts other JOIN line_accounts other_store ON other_store.id=other.line_account_id
      WHERE other.form_id=form_accounts.form_id AND other_store.tenant_id IS NOT
        (SELECT tenant_id FROM line_accounts own_store WHERE own_store.id=form_accounts.line_account_id)))`;
}

const sharedPurgeTables=purgeTablesChildFirst().filter(scopePassesSharingRoot);
/** 別実行が共有を解いた結果、先に通り過ぎた子が消せるようになったら、完了印を次回へ回す。 */
export async function hasPendingPersonalSharedRows(db:D1Database,tenantId:string):Promise<boolean> {
  // ログインを通り過ぎた後に代理店を外れた人も、次回の削除まで完了扱いにしない。
  if(await db.prepare(`SELECT 1 FROM staff_members WHERE tenant_id=? AND NOT ${protectedPersonalStaffCondition('staff_members.id')}${purgeKeepReferencedCondition('staff_members')} LIMIT 1`).bind(tenantId).first())return true;
  for(const table of sharedPurgeTables){
    const condition=tenantScopeCondition(table)+purgeKeepReferencedCondition(table)+ownerTraceKeepCondition(table);
    if(await db.prepare(`SELECT 1 FROM ${table} WHERE ${condition} LIMIT 1`).bind(tenantId).first())return true;
  }
  return false;
}

export function personalPurgeTables(phase:'before'|'after'|'tenant'):string[] {
  return Object.keys(PERSONAL_DATA_COLUMNS).filter(table=>{
    if(table==='billing_invoice_archives'||!personalAssignments(table))return false;
    if(phase==='tenant')return table==='tenants';
    if(table==='tenants')return false;
    if(phase==='before' && table==='staff_members')return true;
    if(phase==='before')return RETENTION_TABLES[table]?.category!=='purge';
    // 共有画像の台帳は既存の列規則に従い、最後の利用者が終わるまで鍵を残す。
    return RETENTION_TABLES[table]?.category==='purge' && (!PURGE_KEPT_ROWS[table] || table === 'line_accounts');
  }).sort((a,b)=>phase==='before'?Number(b==='staff_members')-Number(a==='staff_members'):0);
}

export async function clearTenantPersonalRows(db:D1Database,tenantId:string,now:string,phase:'before'|'after'|'tenant',prepare:PersonalPurgePrepare,budget=5000, enabled=false):Promise<{cleared:number;objects:number;finished:boolean;table?:string}> {
  let cleared=0;let objects=0;
  const still=`EXISTS (SELECT 1 FROM tenants pd_t WHERE pd_t.id=? AND ${tenantDueForPurgeCondition('pd_t')} AND ${tenantPurgePermissionCondition('pd_t', enabled)})`;
  for(const table of personalPurgeTables(phase)){
    const scope=personalTenantScope(table,'?');
    if(!scope)continue;
    const agencyBefore=phase==='before' && table==='staff_members' ? ` AND ${protectedPersonalStaffCondition('staff_members.id')}` : '';
    const condition=`(${scope})${agencyBefore} AND (${personalDirtyCondition(table, true)}) AND ${still}`;
    const params=[tenantId,tenantId,...tenantDueForPurgeParams(now)];
    try { for(;;){
      if(cleared>=budget)return {cleared,objects,finished:false};
      const limit=Math.min(100,budget-cleared);
      const found=await db.prepare(`SELECT 1 FROM ${table} WHERE ${condition} LIMIT 1`).bind(...params).first();
      if(!found)break;
      const chunk=await prepare(table,condition,params,limit);
      if(!chunk)return {cleared,objects,finished:false,table};
      const statements=[
        db.prepare(`INSERT INTO tenant_purge_guard(tenant_id,table_name) SELECT id,? FROM tenants WHERE id=? AND ${tenantDueForPurgeCondition()} AND ${tenantPurgePermissionCondition('tenants', enabled)}`)
          .bind(table,tenantId,...tenantDueForPurgeParams(now)),
        ...(chunk.before??[]),
        db.prepare(`UPDATE ${table} SET ${personalAssignments(table, true)} WHERE rowid IN (${chunk.pickSql}) AND (${personalDirtyCondition(table, true)})`).bind(...chunk.pickParams),
        db.prepare('DELETE FROM tenant_purge_guard WHERE tenant_id=? AND table_name=?').bind(tenantId,table),
      ];
      const result=await db.batch(statements);
      const count=result[result.length-2].meta.changes??0;
      objects+=chunk.deletedObjects??0;
      if(count===0)return {cleared,objects,finished:false,table};
      cleared+=count;
      await chunk.after?.();
    } } catch { return {cleared,objects,finished:false,table}; }
  }
  return {cleared,objects,finished:true};
}


/** 完了済み会社もon後は権限を縮小し、参照で残る担当者の個人欄を消す。 */
export async function clearRemainingStaffPersonalRows(db:D1Database,tenantId:string,still:string,params:unknown[],limit:number):Promise<number> {
  const result=await db.prepare(`UPDATE staff_members SET ${personalAssignments('staff_members',true)} WHERE rowid IN (
    SELECT rowid FROM staff_members WHERE tenant_id=? AND NOT ${protectedPersonalStaffCondition('staff_members.id',false)}
      AND ${personalDirtyCondition('staff_members',true)}${still} LIMIT ?)`)
    .bind(tenantId,...params,limit).run();
  return result.meta.changes??0;
}
