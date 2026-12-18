import {HqMediaError} from './hq-media-errors.js';
import {assertReferenceCoverage} from './hq-media-references.js';
import {referenceSchema,referenceScope,referenceOwnerFilter,REFERENCE_TABLE_EXCLUSIONS} from './hq-media-reference-plan.js';

export const REFERENCE_PAGE_ROWS=25;
export const REFERENCE_BATCH_TABLES=4;
const names=Object.keys(referenceSchema).filter(name=>!REFERENCE_TABLE_EXCLUSIONS[name]);
const quote=(value:string)=>`"${value.replaceAll('"','""')}"`;
export type ReferenceContext={jobId:string;tenantId:string;mediaId:string;keys:string[];identity:boolean;versionId?:string};
export type ReferenceScan={stage:'tables'|'dirty'|'r2'|'ready';tableIndex:number;row:number|null;tokens:string[];steps:number;rows:number;accounts:string[];hqIds:string[];bannerIds:string[];keys:string[];deleteIndex?:number;progressAlerted?:boolean;r2Cursor?:string;r2Pending:Array<{key:string;etag?:string}>;r2Last:boolean;resetR2?:boolean};
const unknown=()=>new HqMediaError('USAGE_UNVERIFIED',409,'使用先を確認できないため保留しました');
const used=()=>new HqMediaError('MEDIA_IN_USE',409,'使用先があるため保留しました');

export async function createReferenceScan(db:D1Database,context:ReferenceContext):Promise<ReferenceScan>{
  await assertReferenceCoverage(db);
  const aliases=await db.batch<{id:string}>([
    db.prepare('SELECT id FROM hq_media WHERE media_id=? AND tenant_id=?').bind(context.mediaId,context.tenantId),
    db.prepare('SELECT id FROM banner_images WHERE media_id=? AND tenant_id=?').bind(context.mediaId,context.tenantId),
    db.prepare('SELECT id FROM line_accounts WHERE tenant_id=? ORDER BY id').bind(context.tenantId),
  ]);
  const ids=context.identity?[context.mediaId,...aliases.slice(0,2).flatMap(r=>r.results.map(row=>String(row.id)))]:[];
  const raw=[...context.keys,...ids,...(context.identity?aliases[0].results.map(row=>`/api/hq/media/${row.id}/content`):[])];
  const tokens=[...new Set(raw.flatMap(value=>[value,encodeURIComponent(value)]))];
  await db.prepare('UPDATE hq_media_cleanup_jobs SET tokens_json=? WHERE id=?').bind(JSON.stringify(tokens),context.jobId).run();
  return {stage:'tables',tableIndex:0,row:null,tokens,steps:0,rows:0,accounts:aliases[2].results.map(row=>String(row.id)),hqIds:aliases[0].results.map(row=>String(row.id)).sort(),bannerIds:aliases[1].results.map(row=>String(row.id)).sort(),keys:[...context.keys].sort(),r2Pending:[],r2Last:false};
}

/** 変更行を追うトリガーも同じ所属条件を使う。 */
export function referenceDirtyScope(table:string,alias:'NEW'|'OLD'):string{
  const sql=referenceScope(table);
  if(!sql)return '1';
  const quoted=quote(table)+'.';
  return sql.replaceAll(quoted,alias+'.').replace(new RegExp('\\b'+table+'\\.','g'),alias+'.').replaceAll('?', 'j.tenant_id');
}
function owner(table:string,context:ReferenceContext){
  if(table==='banner_image_deliveries' && context.identity)return {sql:'banner_image_id NOT IN(SELECT id FROM banner_images WHERE media_id=?)',args:[context.mediaId]};
  if(table==='workflow_steps' && context.identity)return {sql:"NOT(process_kind='banner_generation' AND status='succeeded' AND EXISTS(SELECT 1 FROM banner_images WHERE media_id=? AND generation_id=workflow_steps.subject_id))",args:[context.mediaId]};
  const sql=referenceOwnerFilter(table,context.identity,context.versionId);
  return {sql,args:sql?[!context.identity && table==='media_versions'?context.versionId:context.mediaId]:[]};
}
function match(table:string){
  return referenceSchema[table].map(([column])=>{
    let value=`${quote(table)}.${quote(column)}`;
    // 完了生成のFKは確定時にNULLにする所有記録。JSONの参照は引き続き照合する。
    if(table==='banner_generations' && column==='reference_image_id')value=`CASE WHEN ${quote(table)}.status IN('queued','running') THEN ${value} ELSE NULL END`;
    return `EXISTS(SELECT 1 FROM json_tree(CASE WHEN typeof(${value}) IN('text','blob') THEN CASE WHEN json_valid(${value}) THEN ${value} ELSE json_quote(CAST(${value} AS TEXT)) END ELSE 'null' END) cell JOIN tokens ON cell.type='text' AND instr(cell.value,tokens.value)>0)`;
  }).join(' OR ');
}
function page(db:D1Database,context:ReferenceContext,scan:ReferenceScan,table:string,cursor:number|null,dirty=false){
  if(!referenceSchema[table] || REFERENCE_TABLE_EXCLUSIONS[table])throw unknown();
  const scope=referenceScope(table),owned=owner(table,context);
  const selection=dirty?'_rowid_ IN(SELECT source_rowid FROM hq_media_reference_dirty WHERE job_id=? AND table_name=? ORDER BY source_rowid LIMIT ?)':'(? IS NULL OR _rowid_>?)';
  const args=dirty?[context.jobId,table,REFERENCE_PAGE_ROWS]:[cursor,cursor];
  const from=`SELECT _rowid_ AS _hq_scan_rowid,* FROM ${quote(table)} WHERE ${scope??'1'} AND ${selection} ORDER BY _rowid_ LIMIT ${REFERENCE_PAGE_ROWS}`;
  const bindings=[...(scope?[context.tenantId]:[]),...args];
  const summary=db.prepare(`WITH tokens AS(SELECT value FROM json_each(?)),page AS(${from})
    SELECT count(*) AS n,max(_hq_scan_rowid) AS last,EXISTS(SELECT 1 FROM page AS ${quote(table)} WHERE ${owned.sql?`(${owned.sql}) AND `:''}(${match(table)})) AS used FROM page`)
    .bind(JSON.stringify(scan.tokens),...bindings,...owned.args);
  const ack=dirty
    ?db.prepare('DELETE FROM hq_media_reference_dirty WHERE job_id=? AND table_name=? AND source_rowid IN(SELECT source_rowid FROM hq_media_reference_dirty WHERE job_id=? AND table_name=? ORDER BY source_rowid LIMIT ?)').bind(context.jobId,table,context.jobId,table,REFERENCE_PAGE_ROWS)
    :db.prepare(`DELETE FROM hq_media_reference_dirty WHERE job_id=? AND table_name=? AND source_rowid IN(SELECT _hq_scan_rowid FROM(${from}))`).bind(context.jobId,table,...bindings);
  return [summary,ack];
}
function hasToken(value:unknown,tokens:string[]):boolean{
  if(typeof value==='string')return tokens.some(token=>value.includes(token));
  if(Array.isArray(value))return value.some(entry=>hasToken(entry,tokens));
  return !!value && typeof value==='object' && Object.values(value).some(entry=>hasToken(entry,tokens));
}

/** 1chunkは最大4表×25行。読み取りとdirtyのACKは同じbatchで行う。 */
export async function referenceScanChunk(db:D1Database,bucket:R2Bucket,context:ReferenceContext,prior:ReferenceScan):Promise<ReferenceScan>{
  const scan={...prior,r2Pending:[...prior.r2Pending],steps:prior.steps+1};
  try{
    if(scan.stage==='tables'){
      const tables=names.slice(scan.tableIndex,scan.tableIndex+REFERENCE_BATCH_TABLES);
      if(!tables.length){scan.stage='dirty';return scan;}
      const result=await db.batch(tables.flatMap((table,i)=>page(db,context,scan,table,i===0?scan.row:null)));
      for(let i=0;i<tables.length;i++){
        const row=result[i*2].results[0] as unknown as {used:number;n:number;last:number|null};
        if(row.used)throw used();scan.rows+=row.n;
        if(row.n>=REFERENCE_PAGE_ROWS){scan.row=row.last;break;}
        scan.tableIndex++;scan.row=null;
      }
      if(scan.tableIndex>=names.length)scan.stage='dirty';return scan;
    }
    if(scan.stage==='dirty' || scan.stage==='ready'){
      const dirty=await db.prepare('SELECT table_name FROM hq_media_reference_dirty WHERE job_id=? ORDER BY table_name,source_rowid LIMIT 1').bind(context.jobId).first<{table_name:string}>();
      if(!dirty){
        if(scan.stage==='ready')return scan;
        if(scan.resetR2){scan.r2Cursor=undefined;scan.r2Pending=[];scan.r2Last=false;scan.resetR2=false;}
        scan.stage='r2';return scan;
      }
      scan.stage='dirty';
      const result=await db.batch(page(db,context,scan,dirty.table_name,null,true));
      const row=result[0].results[0] as unknown as {used:number;n:number};
      if(row.used)throw used();scan.rows+=row.n;
      if(dirty.table_name.startsWith('hq_template'))scan.resetR2=true;
      return scan;
    }
    if(scan.r2Pending.length){
      const source=scan.r2Pending.shift()!;
      const object=await bucket.get(source.key);
      if(!object || source.etag && object.etag && source.etag!==object.etag)throw unknown();
      if(hasToken(JSON.parse(await object.text()),scan.tokens))throw used();
      return scan;
    }
    if(scan.r2Last){
      const dirty=await db.prepare('SELECT 1 FROM hq_media_reference_dirty WHERE job_id=? LIMIT 1').bind(context.jobId).first();
      scan.stage=dirty?'dirty':'ready';return scan;
    }
    const prefix=`hq-templates/${context.tenantId}/`;
    // include is supported by R2; the pinned Workers types predate this option.
    const listed=await bucket.list({prefix,cursor:scan.r2Cursor,limit:25,include:['httpMetadata']} as R2ListOptions & {include:string[]});
    scan.r2Pending=listed.objects.filter(object=>!(/\.(png|jpe?g|gif|webp|avif|mp4|m4a|mp3|wav|pdf)$/i.test(object.key)) || object.httpMetadata?.contentType?.includes('json')).map(object=>({key:object.key,etag:object.etag}));
    if(listed.objects.some(object=>!object.key.startsWith(prefix)))throw unknown();
    scan.r2Cursor=listed.truncated?listed.cursor:undefined;scan.r2Last=!listed.truncated;
    if(listed.truncated && !listed.cursor)throw unknown();return scan;
  }catch(error){if(error instanceof HqMediaError)throw error;throw unknown();}
}
