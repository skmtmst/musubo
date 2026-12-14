import { INTERPOLATION_RE, interpolationDefinitionToken, parseHqInterpolationMappings, type HqInterpolationMapping } from '@line-crm/shared';
import { definitionMetadata, definitionReferences, publicDefinitionType } from '../../services/interpolation-definition-references.js';
import { StampError } from '../../services/visit-stamps.js';

type JsonValue = unknown;
const invalid = ():never => {throw new StampError('差し込みの定義・所属店・対応する版を確認してください',422);};
/** 対応なしの古いJSONは既存の経路を保つ。追加の対応は保存前にも全件検査する。 */
export async function validateHqInterpolationMappings(db:D1Database,tenantId:string,value:unknown, allowedTargets?:string[], onlyTarget?:string) {
  let mappings:HqInterpolationMapping[];
  try {mappings=parseHqInterpolationMappings(value);} catch {return invalid();}
  for(const mapping of mappings) {
    const source=await definitionMetadata(db,mapping.sourceAccountId,mapping.kind,mapping.sourceDefinitionId);
    if(!source || source.tenantId!==tenantId || source.status!=='active' || !publicDefinitionType(source.type) || source.key!==mapping.sourceKey || source.revision!==mapping.sourceRevision)invalid();
    for(const target of mapping.targets) {
      if(onlyTarget && target.accountId!==onlyTarget)continue;
      if(allowedTargets&&!allowedTargets.includes(target.accountId))invalid();
      const row=await definitionMetadata(db,target.accountId,mapping.kind,target.definitionId);
      if(!row || row.tenantId!==tenantId || row.status!=='active' || !publicDefinitionType(row.type) || row.type!==source!.type || row.key!==target.key || row.revision!==target.revision)invalid();
    }
  }
  return mappings;
}
/** 各店の安定した定義参照へ置き換え、値の解決は店・本人の送信処理に任せる。 */
export async function mapHqInterpolationReferences<T>(db:D1Database,tenantId:string,accountId:string,value:T,mappingInput:unknown):Promise<T> {
  const mappings=await validateHqInterpolationMappings(db,tenantId,mappingInput,undefined,accountId);
  const walk=async (node:JsonValue,key=''):Promise<JsonValue>=>{
    if(typeof node==='string') {
      if(/Json$|_json$/.test(key)&&node.trim()) {try{return JSON.stringify(await walk(JSON.parse(node)));}catch(error){if(error instanceof StampError)throw error;return node;}}
      const replacements=new Map<string,string>();
      for(const ref of definitionReferences(node)) {
        const mapping=mappings.find(row=>row.kind===ref.kind&&row.sourceDefinitionId===ref.definitionId&&row.sourceRevision===ref.revision&&row.sourceKey===ref.key);
        const target=mapping?.targets.find(row=>row.accountId===accountId);
        if(mapping&&!target)throw new StampError('この店に対応する差し込み項目がありません。対応を設定するか店を外してください',409);
        const row=await definitionMetadata(db,accountId,ref.kind,target?.definitionId??ref.definitionId);
        if(!row || row.tenantId!==tenantId || row.status!=='active' || !publicDefinitionType(row.type) || row.key!==(target?.key??ref.key) || row.revision!==(target?.revision??ref.revision))throw new StampError('この店では差し込み項目を使えません。定義と対応を確認してください',409);
        const token=interpolationDefinitionToken({kind:ref.kind,definitionId:row.id,revision:row.revision,key:row.key});
        replacements.set(ref.token,token);
      }
      return node.replace(INTERPOLATION_RE,(original,name:string)=>replacements.get(name.trim())??original);
    }
    if(Array.isArray(node))return Promise.all(node.map(item=>walk(item)));
    if(node&&typeof node==='object')return Object.fromEntries(await Promise.all(Object.entries(node).map(async([k,v])=>[k,(['interpolationMappings','internalMemo','name'].includes(k)||(k==='title'&&'accountIds' in node))?v:await walk(v,k)])));
    return node;
  };
  return await walk(value) as T;
}

export async function validateHqReferenceSources(db:D1Database,tenantId:string,value:unknown,mappingInput:unknown) {
  const mappings=await validateHqInterpolationMappings(db,tenantId,mappingInput);
  for(const ref of definitionReferences(JSON.stringify(value, (key,node)=>['internalMemo','interpolationMappings','name'].includes(key)?undefined:node))) {
    const mapping=mappings.find(row=>row.kind===ref.kind&&row.sourceDefinitionId===ref.definitionId&&row.sourceRevision===ref.revision&&row.sourceKey===ref.key);
    const owner=mapping?.sourceAccountId??(ref.kind==='friend_field'
      ? await db.prepare(`SELECT a.id FROM friend_field_scopes s JOIN line_accounts a ON a.tenant_id=s.tenant_id AND (s.line_account_id=a.id OR s.line_account_id IS NULL) WHERE s.field_id=? AND a.tenant_id=? AND a.is_active=1 AND a.archived_at IS NULL ORDER BY a.id LIMIT 1`).bind(ref.definitionId,tenantId).first<{id:string}>()
      : await db.prepare('SELECT a.id FROM common_vars v JOIN line_accounts a ON a.id=v.line_account_id WHERE v.id=? AND a.tenant_id=? AND a.is_active=1 AND a.archived_at IS NULL').bind(ref.definitionId,tenantId).first<{id:string}>())?.id;
    const row=owner?await definitionMetadata(db,owner,ref.kind,ref.definitionId):null;
    if(!row || row.tenantId!==tenantId || row.status!=='active' || !publicDefinitionType(row.type) || row.key!==ref.key || row.revision!==ref.revision)invalid();
  }
}
