import {
  PERSONAL_DATA_COLUMNS, RETENTION_TABLES, PURGE_KEPT_ROWS,
  personalAssignments, personalDirtyCondition, personalTenantScope,
  tenantDueForPurgeCondition, tenantDueForPurgeParams,
} from '@line-crm/db';

export interface PersonalPurgeChunk {
  pickSql:string;
  pickParams:unknown[];
  before?:D1PreparedStatement[];
  after?:()=>Promise<void>;
  deletedObjects?:number;
}
export type PersonalPurgePrepare=(table:string,condition:string,params:unknown[],limit:number)=>Promise<PersonalPurgeChunk|null>;

export function personalPurgeTables(phase:'before'|'after'|'tenant'):string[] {
  return Object.keys(PERSONAL_DATA_COLUMNS).filter(table=>{
    if(table==='billing_invoice_archives'||!personalAssignments(table))return false;
    if(phase==='tenant')return table==='tenants';
    if(table==='tenants')return false;
    if(phase==='before')return RETENTION_TABLES[table]?.category!=='purge';
    // 共有画像の台帳は既存の列規則に従い、最後の利用者が終わるまで鍵を残す。
    return RETENTION_TABLES[table]?.category==='purge' && (!PURGE_KEPT_ROWS[table] || table === 'line_accounts');
  });
}

export async function clearTenantPersonalRows(db:D1Database,tenantId:string,now:string,phase:'before'|'after'|'tenant',prepare:PersonalPurgePrepare,budget=5000):Promise<{cleared:number;objects:number;finished:boolean;table?:string}> {
  let cleared=0;let objects=0;
  const still=`EXISTS (SELECT 1 FROM tenants pd_t WHERE pd_t.id=? AND ${tenantDueForPurgeCondition('pd_t')})`;
  for(const table of personalPurgeTables(phase)){
    const scope=personalTenantScope(table,'?');
    if(!scope)continue;
    const condition=`(${scope}) AND (${personalDirtyCondition(table)}) AND ${still}`;
    const params=[tenantId,tenantId,...tenantDueForPurgeParams(now)];
    try { for(;;){
      if(cleared>=budget)return {cleared,objects,finished:false};
      const limit=Math.min(100,budget-cleared);
      const found=await db.prepare(`SELECT 1 FROM ${table} WHERE ${condition} LIMIT 1`).bind(...params).first();
      if(!found)break;
      const chunk=await prepare(table,condition,params,limit);
      if(!chunk)return {cleared,objects,finished:false,table};
      const statements=[
        db.prepare(`INSERT INTO tenant_purge_guard(tenant_id,table_name) SELECT id,? FROM tenants WHERE id=? AND ${tenantDueForPurgeCondition()}`)
          .bind(table,tenantId,...tenantDueForPurgeParams(now)),
        ...(chunk.before??[]),
        db.prepare(`UPDATE ${table} SET ${personalAssignments(table)} WHERE rowid IN (${chunk.pickSql})`).bind(...chunk.pickParams),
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
