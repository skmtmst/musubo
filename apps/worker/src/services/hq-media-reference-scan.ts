import {HqMediaError} from './hq-media-errors.js';
import {referenceSchema,referenceScope,JSON_REFERENCE_COLUMNS} from './hq-media-reference-plan.js';
export const REFERENCE_BATCH_TABLES=4;
export type ReferenceContext={jobId:string;tenantId:string;mediaId:string;keys:string[];identity:boolean;versionId?:string};
export type ReferenceScan={stage:'tables'|'ready';tableIndex:number;tokens:string[];steps:number;accounts:string[];hqIds:string[];bannerIds:string[];keys:string[];deleteIndex?:number;progressAlerted?:boolean};
export type ReferenceQuery={table:string;sql:string;values:unknown[]};
const quote=(s:string)=>`"${s.replaceAll('"','""')}"`;
export const unverified=()=>new HqMediaError('USAGE_UNVERIFIED',409,'使用先を確認できないため保留しました');
export async function createReferenceScan(db:D1Database,context:ReferenceContext):Promise<ReferenceScan>{
 const aliases=await db.batch<{id:string}>([
  db.prepare('SELECT id FROM hq_media WHERE media_id=? AND tenant_id=? ORDER BY id').bind(context.mediaId,context.tenantId),
  db.prepare('SELECT id FROM banner_images WHERE media_id=? AND tenant_id=? ORDER BY id').bind(context.mediaId,context.tenantId),
  db.prepare('SELECT id FROM line_accounts WHERE tenant_id=? ORDER BY id').bind(context.tenantId),
 ]);
 const ids=context.identity?[context.mediaId,...aliases.slice(0,2).flatMap(r=>r.results.map(row=>row.id))]:[];
 const raw=[...context.keys,...ids,...(context.identity?aliases[0].results.map(row=>`/api/hq/media/${row.id}/content`):[])];
 // 同じ参照の書き方の違い（%2F と %2f、JSON ではない文字の中の \/）も同じ文字で見張る。削除中の書き込みの見張りも同じ文字を使う。
 const tokens=[...new Set(raw.flatMap(value=>{const encoded=encodeURIComponent(value);
  return [value,encoded,encoded.replace(/%[0-9A-F]{2}/g,code=>code.toLowerCase()),value.replaceAll('/','\\/')];}))];
 return {stage:'tables',tableIndex:0,tokens,steps:0,accounts:aliases[2].results.map(row=>row.id),hqIds:aliases[0].results.map(row=>row.id),bannerIds:aliases[1].results.map(row=>row.id),keys:[...context.keys].sort()};
}
/** コピーのID・所属・不変キー・readonlyが確認できる受領票だけを除外する。 */
function independentCopy(receipt:string,context:ReferenceContext){
 return {sql:`EXISTS(SELECT 1 FROM media copy JOIN line_accounts a ON a.id=copy.line_account_id
  JOIN hq_media_readonly_copies ro ON ro.media_id=copy.id WHERE copy.id=${receipt}.media_id
  AND copy.line_account_id=${receipt}.line_account_id AND a.tenant_id=? AND copy.id<>?
  AND instr(copy.r2_key,'media/')=1 AND length(copy.r2_key) IN(46,47)
  AND substr(copy.r2_key,43) IN('.jpg','.png','.webp') AND length(copy.id)=36
  AND length(replace(substr(copy.r2_key,7,36),'-',''))=32 AND length(replace(copy.id,'-',''))=32
  AND substr(copy.id,9,1)='-' AND substr(copy.id,14,1)='-' AND substr(copy.id,19,1)='-' AND substr(copy.id,24,1)='-'
  AND EXISTS(SELECT 1 FROM media_versions cv WHERE cv.media_id=copy.id AND cv.r2_key=copy.r2_key AND cv.version_no=1)
  AND substr(copy.r2_key,7,36) NOT GLOB '*[^0-9a-f-]*' AND copy.id NOT GLOB '*[^0-9a-f-]*'
  AND substr(copy.r2_key,15,1)='-' AND substr(copy.r2_key,20,1)='-' AND substr(copy.r2_key,25,1)='-' AND substr(copy.r2_key,30,1)='-' AND instr(substr(copy.r2_key,7),'/')=0
  AND instr(copy.r2_key,'..')=0 AND instr(copy.r2_key,'%')=0 AND instr(copy.r2_key,char(92))=0
  AND copy.r2_key NOT IN(SELECT value FROM json_each(?)))`,args:[context.tenantId,context.mediaId,JSON.stringify(context.keys)]};
}
export function hqReferenceQueries(context:ReferenceContext,scan:ReferenceScan):ReferenceQuery[]{
 return Object.entries(referenceSchema).map(([table,columns])=>{
  if(table==='hq_media_deliveries' || table==='banner_image_deliveries'){
   const target=table==='hq_media_deliveries'?'hq_media_id IN(SELECT id FROM hq_media WHERE media_id=? AND tenant_id=?)':'banner_image_id IN(SELECT id FROM banner_images WHERE media_id=? AND tenant_id=?)';
   const copy=independentCopy(table,context);
   return {table,sql:`SELECT 1 FROM ${table} WHERE ${target} AND NOT(${copy.sql}) LIMIT 1`,values:[context.mediaId,context.tenantId,...copy.args]};
  }
  let owner='',args:unknown[]=[];
  if(context.identity){
   if(table==='media'){owner='id<>?';args=[context.mediaId];}
   if(['media_versions','hq_media'].includes(table)){owner='media_id<>?';args=[context.mediaId];}
   if(table==='banner_images'){owner='media_id<>?';args=[context.mediaId];}
   if(table==='workflow_steps'){owner="NOT(process_kind='banner_generation' AND status='succeeded' AND EXISTS(SELECT 1 FROM banner_images WHERE media_id=? AND generation_id=workflow_steps.subject_id))";args=[context.mediaId];}
  }else if(table==='media_versions' && context.versionId){owner='id<>?';args=[context.versionId];}
  const tests=columns.map(column=>{
   let value=`${quote(table)}.${quote(column)}`;
   if(table==='banner_generations' && column==='reference_image_id')value=`CASE WHEN status IN('queued','running') THEN ${value} ELSE NULL END`;
   const invalid=JSON_REFERENCE_COLUMNS.has(`${table}.${column}`)?`(${value} IS NOT NULL AND ${value}<>'' AND NOT json_valid(${value})) OR `:'';
   return `(${invalid}EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(${value}) THEN ${value} ELSE json_quote(CAST(${value} AS TEXT)) END) cell JOIN tokens ON cell.type='text' AND instr(cell.value,tokens.value)>0))`;
  });
  return {table,sql:`WITH tokens AS(SELECT value FROM json_each(?)) SELECT 1 FROM ${quote(table)} WHERE (${referenceScope(table)})${owner?` AND (${owner})`:''} AND (${tests.join(' OR ')}) LIMIT 1`,values:[JSON.stringify(scan.tokens),context.tenantId,...args]};
 });
}
/** 1chunkは最大4つの、tenantと列を限定したSQL。R2の定義は正本に使わない。 */
export async function referenceScanChunk(db:D1Database,_bucket:R2Bucket,context:ReferenceContext,prior:ReferenceScan):Promise<ReferenceScan>{
 const scan={...prior,steps:prior.steps+1};
 try{
  if(scan.stage==='ready')return scan;
  const all=hqReferenceQueries(context,scan),queries=all.slice(scan.tableIndex,scan.tableIndex+REFERENCE_BATCH_TABLES);
  const result=await db.batch(queries.map(q=>db.prepare(q.sql).bind(...q.values)));
  if(result.some(row=>row.results.length))throw new HqMediaError('MEDIA_IN_USE',409,'使用先があるため保留しました');
  scan.tableIndex+=queries.length;if(scan.tableIndex>=all.length)scan.stage='ready';return scan;
 }catch(error){if(error instanceof HqMediaError)throw error;throw unverified();}
}
