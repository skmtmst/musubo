import {shopReferenceAtoms} from './shop-media-atoms.js';
import inventory from './shop-media-schema.json';
import destinations from './shop-media-destinations.json';
/** 保存SQLを根拠として承認した参照列だけ。ログ・監査へは生成しない。 */
export const shopFenceReferences=destinations;
/** 全schemaを固定して未知の列を検出し、本文・URL・版の参照列を点検する。 */
export const shopSchema = inventory as {table:string;columns:string[];exclude?:string;references?:string[];scanOnly?:string}[];
export const shopReferences = shopSchema.filter(row=>!row.exclude && row.references?.length).map(row=>({...row,columns:row.references!}));
export const quoteShop = (value:string)=>`"${value.replaceAll('"','""')}"`;
export const shopInternalTables=['shop_media_trash','shop_media_cleanup_jobs','shop_media_cleanup_checks','shop_media_cleanup_alerts','shop_media_publication_history','shop_media_reference_tokens','shop_media_deleted_tokens'];
export function shopMatch(columns:string[],prefix:string,tokens:string):string {
 const invalid=columns.filter(c=>c.endsWith('_json')||['fields','layout','steps_snapshot','actions_snapshot','definition_snapshot'].includes(c)).map(c=>`(${prefix}.${quoteShop(c)} IS NOT NULL AND ${prefix}.${quoteShop(c)}<>'' AND NOT json_valid(${prefix}.${quoteShop(c)}))`);
 const values=columns.map(column=>`CAST(${prefix}.${quoteShop(column)} AS TEXT)`).join(',');
 return `(${invalid.length?invalid.join(' OR ')+' OR ':''}EXISTS(SELECT 1 FROM json_each(json_array(${values})) v,json_tree(CASE WHEN json_valid(v.value) THEN v.value ELSE json_quote(v.value) END) leaf,json_each(${tokens}) tok WHERE (instr(lower(v.value),lower(tok.value))>0 OR(leaf.type='text' AND instr(lower(leaf.value),lower(tok.value))>0))))`;
}
export function shopFenceSql(table:string,columns:string[],op:'INSERT'|'UPDATE'){
 const historyColumns=table==='media'?['public_url']:['media_versions','media_upload_sessions','media_file_scans'].includes(table)?[]:columns;
 const atoms=shopReferenceAtoms(columns.map(c=>`CAST(NEW.${quoteShop(c)} AS TEXT)`));
 const historyAtoms=historyColumns.length?shopReferenceAtoms(historyColumns.map(c=>`CAST(NEW.${quoteShop(c)} AS TEXT)`)):'';
 const history=historyColumns.length?`UPDATE shop_media_publication_history SET state='unknown' WHERE version_id IN(SELECT t.version_id FROM shop_media_reference_tokens t CROSS JOIN shop_media_publication_history h ON h.version_id=t.version_id WHERE h.state='unpublished' AND t.token IN(${historyAtoms}) AND(t.kind<>'media' OR EXISTS(SELECT 1 FROM media m WHERE m.id=h.media_id AND m.r2_key=h.r2_key)));`:'';
 const match=shopMatch(columns,'NEW',"CASE WHEN j.kind='version' THEN(SELECT json_group_array(value) FROM json_each(j.tokens_json) WHERE value<>j.media_id) ELSE j.tokens_json END");
 return `CREATE TRIGGER shop_media_ref_${table}_${op.toLowerCase()} BEFORE ${op}${op==='UPDATE'?' OF '+columns.map(quoteShop).join(','):''} ON ${quoteShop(table)}${op==='UPDATE'?' WHEN '+columns.map(c=>`NEW.${quoteShop(c)} IS NOT OLD.${quoteShop(c)}`).join(' OR '):''} BEGIN
 SELECT RAISE(ABORT,'SHOP_MEDIA_DELETING') WHERE EXISTS(SELECT 1 FROM shop_media_deleted_tokens WHERE token IN(${atoms}));
 SELECT RAISE(ABORT,'SHOP_MEDIA_DELETING') WHERE EXISTS(SELECT 1 FROM shop_media_cleanup_jobs j WHERE (j.state='deleting' OR(j.state='manual' AND j.destructive_started=1)) AND ${match} AND NOT EXISTS(SELECT 1 FROM shop_media_cleanup_checks c WHERE c.job_id=j.id AND c.lease_token=j.lease_token AND c.code='COMMIT'));
 UPDATE shop_media_cleanup_jobs AS_IGNORED SET revision=revision+1 WHERE state='scanning' AND id IN(SELECT j.id FROM shop_media_cleanup_jobs j WHERE j.state='scanning' AND ${match});
 ${history}
 END;`.replace(' AS_IGNORED','').replace(/\s+/g,' ');
}
export function shopOwnRow(table:string,kind:'media'|'version'):string {
 if(table==='media')return kind==='media'?'id<>?':'1=1';
 if(table==='media_versions')return kind==='media'?'media_id<>?':'id<>?';
 if(table==='media_file_scans')return 'COALESCE(media_id,subject_id)<>?';
 if(table==='media_upload_sessions')return "NOT(COALESCE(result_media_id=? AND status='completed',0))";
 return '1=1';
}
