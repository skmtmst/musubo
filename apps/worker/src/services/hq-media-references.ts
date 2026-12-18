import {RETENTION_TABLES,tenantScopeCondition} from '@line-crm/db';
import {HqMediaError} from './hq-media-errors.js';
import schema from './hq-media-reference-schema.json';

type ReferenceSchema=Record<string,Array<[string,string]>>;
const inventory=schema as unknown as ReferenceSchema;
export const referenceColumns=Object.entries(inventory).flatMap(([table,columns])=>columns.map(([column])=>({table,column})));
const quoted=(name:string)=>`"${name.replaceAll('"','""')}"`;
const unverified=()=>new HqMediaError('USAGE_UNVERIFIED',409,'使用先を確認できないため、削除を保留しました');
const inUse=()=>new HqMediaError('MEDIA_IN_USE',409,'使用先・送信履歴があるため削除を保留しました');

/** 実DBにも未知の表や列があれば停止する。生成物の更新忘れを未使用と解釈しない。 */
export async function assertReferenceCoverage(db:D1Database,expected:ReferenceSchema=inventory):Promise<void>{
  const rows=await db.prepare(`SELECT m.name AS table_name,p.name AS column_name,p.type AS column_type
    FROM sqlite_master m JOIN pragma_table_xinfo(m.name) p WHERE m.type='table'
    AND m.name NOT LIKE 'sqlite_%' AND substr(m.name,1,4)<>'_cf_' AND m.name<>'d1_migrations'
    ORDER BY m.name,p.cid`).all<{table_name:string;column_name:string;column_type:string}>();
  const actual:ReferenceSchema={};
  for(const row of rows.results)(actual[row.table_name]??=[]).push([row.column_name,row.column_type]);
  const ordered=(value:ReferenceSchema)=>JSON.stringify(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));
  if(ordered(actual)!==ordered(expected))throw unverified();
}

function tenantScope(table:string):string|null {
  const columns=new Set(inventory[table].map(([name])=>name));
  if(table==='media' || table==='media_versions')return `${quoted(table)}.${table==='media'?'id':'media_id'} IN(
    WITH target(tenant_id) AS(SELECT ?) SELECT id FROM media WHERE line_account_id IN
      (SELECT id FROM line_accounts WHERE tenant_id=(SELECT tenant_id FROM target))
    UNION SELECT media_id FROM hq_media WHERE tenant_id=(SELECT tenant_id FROM target)
    UNION SELECT id FROM media WHERE line_account_id IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media h WHERE h.media_id=media.id))`;
  if(columns.has('tenant_id'))return `${quoted(table)}.tenant_id=?`;
  if(RETENTION_TABLES[table]?.scope)return tenantScopeCondition(table);
  if(table==='tenants')return 'tenants.id=?';
  // 所属列のない共通定義・運用記録は、対象原本の不変ID/鍵だけを照合する。
  return null;
}

/** 原本そのものの所有台帳は使用先にしない。他の原本・店のコピーのURLは照合する。 */
function ownerFilter(table:string,identity:boolean,versionId?:string):string {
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

function containsToken(value:unknown,tokens:string[]):boolean{
  if(typeof value==='string')return tokens.some(token=>value.includes(token));
  if(Array.isArray(value))return value.some(entry=>containsToken(entry,tokens));
  return !!value && typeof value==='object' && Object.values(value).some(entry=>containsToken(entry,tokens));
}

async function templateDefinitions(bucket:R2Bucket,tenantId:string,tokens:string[],heartbeat?:()=>Promise<void>){
  let cursor:string|undefined;
  for(let page=0;page<10;page++){
    await heartbeat?.();
    const listed=await bucket.list({prefix:`hq-templates/${tenantId}/`,cursor,limit:200});
    for(const object of listed.objects){
      if(/\.(png|jpe?g|gif|webp|avif|mp4|m4a|mp3|wav|pdf)$/i.test(object.key) && !object.httpMetadata?.contentType?.includes('json'))continue;
      const body=await bucket.get(object.key);
      if(!body)throw unverified();
      if(containsToken(JSON.parse(await body.text()),tokens))throw inUse();
      await heartbeat?.();
    }
    if(!listed.truncated)return;
    cursor=listed.cursor;if(!cursor)throw unverified();
  }
  throw unverified();
}

/** SQLiteの宣言型では文字列を除外できないため全列を照合する。未知・読取失敗は保留。 */
export async function assertHqMediaUnused(db:D1Database,mediaId:string,keys:string[],identity=true,
  options?:{tenantId:string;bucket:R2Bucket;heartbeat?:()=>Promise<void>;versionId?:string}):Promise<void>{
  if(!options)throw unverified();
  const {tenantId,bucket,heartbeat}=options;
  const raw=[...keys,...(identity?[mediaId,`/api/hq/media/hqm-${mediaId}/content`]:[])].filter(Boolean);
  const tokens=[...new Set(raw.flatMap(token=>[token,encodeURIComponent(token)]))];
  if(!tokens.length)throw unverified();
  try{
    await assertReferenceCoverage(db);
    // 公開コピーでも、使用先台帳の種類や走査結果によってこの保護を緩めない。
    if(await db.prepare('SELECT 1 FROM media_usages WHERE media_id=? LIMIT 1').bind(mediaId).first())throw inUse();
    for(const [table,columns] of Object.entries(inventory)){
      if(['hq_media_cleanup_jobs','hq_media_cleanup_checks','hq_media_storage_reservations'].includes(table))continue;
      await heartbeat?.();
      const scope=tenantScope(table),owner=ownerFilter(table,identity,options.versionId);
      const candidates=columns;
      if(!candidates.length)continue;
      const tests=candidates.map(([column])=>{const value=`${quoted(table)}.${quoted(column)}`;return `EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(${value}) THEN ${value} ELSE json_quote(CAST(${value} AS TEXT)) END) text JOIN tokens ON text.type='text' AND instr(text.value,tokens.value)>0)`;});
      const where=[scope,owner,`(${tests.join(' OR ')})`].filter(Boolean).join(' AND ');
      const row=await db.prepare(`WITH tokens AS(SELECT value FROM json_each(?)) SELECT 1 AS used FROM ${quoted(table)} WHERE ${where} LIMIT 1`)
        .bind(JSON.stringify(tokens),...(scope?[tenantId]:[]),...(owner?[!identity && table==='media_versions'?options.versionId:mediaId]:[])).first();
      if(row)throw inUse();
    }
    await templateDefinitions(bucket,tenantId,tokens,heartbeat);
  }catch(error){if(error instanceof HqMediaError)throw error;throw unverified();}
}
