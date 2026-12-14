import { listInterpolations, parseHqInterpolationMappings, parseInterpolationDefinitionReference, type InterpolationDefinitionReference } from '@line-crm/shared';
import { RecipientInterpolationError } from '../lib/recipient-interpolation-error.js';

export type DefinitionMetadata = {id:string; key:string; type:string; revision:number; status:string; tenantId:string};
export async function definitionMetadata(db:D1Database, accountId:string, kind:InterpolationDefinitionReference['kind'], id:string):Promise<DefinitionMetadata|null> {
  if (kind === 'friend_field') return db.prepare(`SELECT f.id,f.field_key AS key,COALESCE(f.type_v8,f.type_v6,f.type) AS type,f.version AS revision,f.status,a.tenant_id AS tenantId
    FROM friend_fields f JOIN friend_field_scopes s ON s.field_id=f.id JOIN line_accounts a ON a.id=?
    WHERE f.id=? AND s.tenant_id=a.tenant_id AND (s.line_account_id=a.id OR s.line_account_id IS NULL) AND a.is_active=1 AND a.archived_at IS NULL`).bind(accountId,id).first<DefinitionMetadata>();
  return db.prepare(`SELECT v.id,v.var_key AS key,v.type,v.version AS revision,v.status,a.tenant_id AS tenantId FROM common_vars v JOIN line_accounts a ON a.id=v.line_account_id
    WHERE v.id=? AND a.id=? AND v.archived_at IS NULL AND a.is_active=1 AND a.archived_at IS NULL`).bind(id,accountId).first<DefinitionMetadata>();
}
export const publicDefinitionType = (type:string) => ['text','long_text','textarea','number','date','datetime','time','url','select','multi_select','boolean','checkbox','email','phone','tel'].includes(type);
export function definitionReferences(content:string) {
  return listInterpolations(content).flatMap(token=>{const ref=parseInterpolationDefinitionReference(token);return ref?[{token,...ref}]:[];});
}
/** 文字へ使える定義だけを、ID・所属・キー・版で照合する。値はこの処理では取得しない。 */
export async function validateLocalDefinitionReferences(db:D1Database, accountId:string|null|undefined, content:string, fixedCommonVars?:{entries?:Array<{id:string;version:number;varKey:string}>}) {
  for (const ref of definitionReferences(content)) {
    const row=accountId?await definitionMetadata(db,accountId,ref.kind,ref.definitionId):null;
    const fixed=ref.kind==='common_var' && (fixedCommonVars?.entries?.some(entry=>entry.id===ref.definitionId&&entry.version===ref.revision&&entry.varKey===ref.key));
    if (!row || row.status!=='active' || !publicDefinitionType(row.type) || row.key!==ref.key || (!fixed && row.revision!==ref.revision)) throw new RecipientInterpolationError([{token:ref.token,reason:'definition_unavailable'}]);
  }
}

/** 統括から作られた配信は、予約後も元と先の所属・公開可否を読み直す。 */
export async function validateQueuedHqDefinitionReferences(db:D1Database,broadcastId:string,accountId:string,content:string) {
  const refs=definitionReferences(content);
  if(!refs.length)return;
  const run=await db.prepare(`SELECT r.tenant_id,r.input_json,b.common_var_snapshot
    FROM hq_broadcast_targets t JOIN hq_broadcast_runs r ON r.id=t.run_id
    JOIN broadcasts b ON b.id=t.broadcast_id
    WHERE t.broadcast_id=? AND t.line_account_id=?`).bind(broadcastId,accountId).first<{tenant_id:string;input_json:string;common_var_snapshot:string|null}>();
  if(!run)return;
  const reject=(token:string):never=>{throw new RecipientInterpolationError([{token,reason:'definition_unavailable'}]);};
  let mappings:ReturnType<typeof parseHqInterpolationMappings>;
  let pinned:Array<{id:string;version:number;varKey:string}>=[];
  try {
    mappings=parseHqInterpolationMappings(JSON.parse(run.input_json).interpolationMappings);
    pinned=run.common_var_snapshot?JSON.parse(run.common_var_snapshot).accounts?.[accountId]?.entries??[]:[];
  } catch {return reject(refs[0].token);}
  for(const ref of refs) {
    const mapping=mappings.find(m=>m.kind===ref.kind&&m.targets.some(t=>t.accountId===accountId&&t.definitionId===ref.definitionId&&t.revision===ref.revision&&t.key===ref.key));
    if(!mapping){const local=await definitionMetadata(db,accountId,ref.kind,ref.definitionId);if(!local||local.tenantId!==run.tenant_id)reject(ref.token);continue;}
    const source=await definitionMetadata(db,mapping.sourceAccountId,mapping.kind,mapping.sourceDefinitionId);
    const target=await definitionMetadata(db,accountId,ref.kind,ref.definitionId);
    const fixed=ref.kind==='common_var'&&pinned.some(p=>p.id===ref.definitionId&&p.version===ref.revision&&p.varKey===ref.key);
    if(!source||!target||source.tenantId!==run.tenant_id||target.tenantId!==run.tenant_id||source.status!=='active'||target.status!=='active'||!publicDefinitionType(source.type)||source.type!==target.type||source.key!==mapping.sourceKey||target.key!==ref.key||(!fixed&&(source.revision!==mapping.sourceRevision||target.revision!==ref.revision)))reject(ref.token);
  }
}
