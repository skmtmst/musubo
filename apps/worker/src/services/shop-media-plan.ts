import {shopDecodedTexts} from './shop-media-atoms.js';
import inventory from './shop-media-schema.json';
import destinations from './shop-media-destinations.json';
/** 保存SQLを根拠として承認した参照列だけ。ログ・監査へは生成しない。 */
export const shopFenceReferences=destinations;
/** 全schemaを固定して未知の列を検出し、本文・URL・版の参照列を点検する。 */
export const shopSchema = inventory as {table:string;columns:string[];exclude?:string;references?:string[];scanOnly?:string}[];
export const shopReferences = shopSchema.filter(row=>!row.exclude && row.references?.length).map(row=>({...row,columns:row.references!}));
export const quoteShop = (value:string)=>`"${value.replaceAll('"','""')}"`;
export const shopInternalTables=['shop_media_trash','shop_media_cleanup_jobs','shop_media_cleanup_checks','shop_media_cleanup_alerts','shop_media_publication_history','shop_media_reference_tokens','shop_media_deleted_tokens'];
/** 部分索引と同じ式。未着手manual・完了履歴は書込みの仕事量に含めない。 */
export const shopActiveJobs="CASE WHEN state IN('scanning','deleting') THEN 1 WHEN state='manual' AND destructive_started=1 THEN 1 ELSE 0 END=1";
export function shopMatch(columns:string[],prefix:string,tokens:string):string {
 const texts=shopDecodedTexts(columns.map(column=>`CAST(${prefix}.${quoteShop(column)} AS TEXT)`));
 return `EXISTS(SELECT 1 FROM (${texts}) leaf,json_each(${tokens}) tok WHERE instr(leaf.value,lower(tok.value))>0)`;
}
export function shopFenceSql(table:string,columns:string[],op:'INSERT'|'UPDATE'){
 const historyColumns=table==='media'?['public_url']:['media_versions','media_upload_sessions','media_file_scans'].includes(table)?[]:columns;
 const tokens="CASE WHEN j.kind='version' THEN(SELECT json_group_array(value) FROM json_each(j.tokens_json) WHERE value<>j.media_id) ELSE j.tokens_json END";
 const match=shopMatch(columns,'NEW',tokens);
 const active=`FROM shop_media_cleanup_jobs j WHERE (${shopActiveJobs})`;
 const activeHistory=shopActiveJobs.replaceAll('state','j.state').replaceAll('destructive_started','j.destructive_started');
 const history=historyColumns.length?`UPDATE shop_media_publication_history SET state='unknown' WHERE version_id IN(
 WITH matching AS MATERIALIZED(SELECT j.media_id,j.kind,j.subject_id FROM shop_media_cleanup_jobs j
 WHERE (${activeHistory}) AND CASE WHEN EXISTS(SELECT 1 FROM shop_media_publication_history WHERE state='unpublished') THEN ${shopMatch(historyColumns,'NEW',tokens)} ELSE 0 END)
 SELECT h.version_id FROM matching j CROSS JOIN shop_media_publication_history h
 WHERE h.state='unpublished' AND h.media_id=j.media_id AND(j.kind='media' OR h.version_id=j.subject_id));`:'';
 const changed=op==='UPDATE'?` AND (${columns.map(c=>`NEW.${quoteShop(c)} IS NOT OLD.${quoteShop(c)}`).join(' OR ')})`:'';
 return `CREATE TRIGGER shop_media_ref_${table}_${op.toLowerCase()} BEFORE ${op}${op==='UPDATE'?' OF '+columns.map(quoteShop).join(','):''} ON ${quoteShop(table)} WHEN EXISTS(SELECT 1 FROM shop_media_cleanup_jobs WHERE ${shopActiveJobs})${changed} BEGIN
 SELECT RAISE(ABORT,'SHOP_MEDIA_DELETING') WHERE EXISTS(SELECT 1 ${active} AND j.state<>'scanning' AND ${match} AND NOT EXISTS(SELECT 1 FROM shop_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'));
 UPDATE shop_media_cleanup_jobs SET revision=revision+1 WHERE id IN(SELECT j.id ${active} AND j.state='scanning' AND ${match});
 ${history}
 END;`.replace(/\s+/g,' ');
}
export function shopOwnRow(table:string,kind:'media'|'version'):string {
 if(table==='media')return kind==='media'?'id<>?':'1=1';
 if(table==='media_versions')return kind==='media'?'media_id<>?':'id<>?';
 if(table==='media_file_scans')return 'COALESCE(media_id,subject_id)<>?';
 if(table==='media_upload_sessions')return "NOT(COALESCE(result_media_id=? AND status='completed',0))";
 return '1=1';
}
