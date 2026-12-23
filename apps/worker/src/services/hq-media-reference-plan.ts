/** 非公開原本を保存・参照するDBの正本だけ。DB全体のスキーマから再生成しない。 */
export const referenceSchema:Record<string,string[]>={
 media:['id','r2_key','public_url'],media_versions:['id','media_id','r2_key'],hq_media:['id','media_id'],
 hq_media_publications:['media_id','r2_key','source_key'],hq_media_deliveries:['hq_media_id','media_id','line_account_id'],
 banner_images:['id','media_id','parent_image_id'],banner_generations:['reference_image_id','reference_images'],
 banner_image_deliveries:['banner_image_id','media_id','line_account_id'],media_usages:['media_id','ref_id'],
 hq_template_versions:['definition_json'],hq_template_preflight_resolutions:['source_id','target_id'],
 hq_template_preflights:['template_version_id','text_override'],hq_template_owned_r2_keys:['object_key'],
 forms:['fields','layout','on_submit_message_content','og_image_url'],form_versions:['fields','layout','on_submit_message_content','og_image_url'],
 workflow_steps:['input_json','result_json'],
};
export const REFERENCE_TABLE_EXCLUSIONS:Record<string,string>={
 media_file_scans:'検査記録。画像を表示/配信する参照ではなく保持する',audit_events:'監査記録として保持',operation_audit:'監査記録として保持',
};
export const JSON_REFERENCE_COLUMNS=new Set(['hq_template_versions.definition_json','banner_generations.reference_images','forms.fields','forms.layout','form_versions.fields','form_versions.layout','workflow_steps.input_json','workflow_steps.result_json']);
export function referenceScope(table:string):string{
 if(['media','media_versions','media_usages'].includes(table))return `${table}.${table==='media'?'id':'media_id'} IN(SELECT media_id FROM hq_media WHERE tenant_id=?)`;
 if(table==='hq_media_deliveries')return 'hq_media_deliveries.hq_media_id IN(SELECT id FROM hq_media WHERE tenant_id=?)';
 if(table==='banner_image_deliveries')return 'banner_image_deliveries.banner_image_id IN(SELECT id FROM banner_images WHERE tenant_id=?)';
 // どのアカウントにも紐付いていないフォームは持ち主を確かめられないので、見る側に入れる。
 if(table==='forms' || table==='form_versions'){const id=`${table}.${table==='forms'?'id':'form_id'}`;
  return `(${id} IN(SELECT fa.form_id FROM form_accounts fa JOIN line_accounts a ON a.id=fa.line_account_id WHERE a.tenant_id=?) OR NOT EXISTS(SELECT 1 FROM form_accounts fa WHERE fa.form_id=${id}))`;}
 if(table==='workflow_steps')return "workflow_steps.scope_id='tenant:'||? AND workflow_steps.process_kind IN('banner_generation','banner_quota')";
 return `${table}.tenant_id=?`;
}

/** 明示した参照列のtransaction fenceだけ。無関係な新表/新列から生成しない。 */
export const referenceFenceColumns=referenceSchema;
export function referenceFenceName(table:string,columns:string[],operation:'insert'|'update'){
 return `hq_media_refcheck_${table}_${columns.join('_')}_${operation}`;
}
