import { beginHqTemplateDistributionRun, type HqTemplatePreflight, type HqTemplateStatement } from '@line-crm/db';

import type { HqFriendAttributeType, HqFriendAttributeMode } from '@line-crm/shared';
import type { HqTemplateAuthority } from './contract.js';
import { digest, requireTargetAccounts, templateDetail } from './distribution.js';
import { parseFriendFieldDefinition, parseMarkDefinition } from './friend-attributes.js';
import { HqTemplateError } from './tag.js';
import { inspect, plan, snapshot, stmt, type Selection } from './friend-attribute-plan.js';
import { targetDistributionVersion } from './distribution-display.js';
export const isFriendAttributeType=(type:string):type is HqFriendAttributeType=>type==='friend_field'||type==='mark';
async function snapshotDigest(value:string){
 const {keys:_keys,...definitions}=JSON.parse(value);
 return digest(JSON.stringify(definitions));
}
function definitionFor(type:HqFriendAttributeType,value:unknown){return type==='friend_field'?parseFriendFieldDefinition(value):parseMarkDefinition(value)}
export async function preflightFriendAttribute(db:D1Database,auth:HqTemplateAuthority,id:string,accountIds:string[]){
 const accounts=await requireTargetAccounts(db,auth,accountIds),{template,definition}=await templateDetail(db,auth,id);
 if(!isFriendAttributeType(template.template_type))throw new HqTemplateError('INVALID_TYPE');
 const type=template.template_type,def=definitionFor(type,definition),version=await db.prepare('SELECT version FROM hq_template_versions WHERE id=? AND tenant_id=? AND template_id=?').bind(template.current_version_id,auth.tenantId,id).first<{version:number}>();
 if(!version)throw new HqTemplateError('VERSION_UNAVAILABLE',409);
 const preflightId=crypto.randomUUID(),expiresAt=new Date(Date.now()+15*60000).toISOString(),statements:D1PreparedStatement[]=[],stores=[];
 let fieldKeyReserved=false;
 for(const a of accounts){
  const value=await snapshot(db,auth,a.id),token=`hqts1.${await snapshotDigest(value)}`,storeId=crypto.randomUUID(),items=inspect(type,def,value);
  const root=items.find(item=>item.itemKind===type)!;
  const plannedKeyConflict=type==='friend_field'&&root.allowedModes.includes('create')&&fieldKeyReserved;
  if(plannedKeyConflict){root.duplicate=true;root.allowedModes=['alias'];root.code='FIELD_KEY_RESERVED';root.reason='同じ差し込み名を別の店へ配ります。この店は別名で追加してください';}
  if(type==='friend_field'&&root.allowedModes.includes('create'))fieldKeyReserved=true;
  statements.push(db.prepare("INSERT INTO hq_template_preflights(id,tenant_id,template_id,template_version_id,target_account_id,distribution_mode,idempotency_fingerprint,snapshot_token,status,created_by,expires_at) VALUES(?,?,?,?,?,'create',?,?,'ready',?,?)").bind(storeId,auth.tenantId,id,template.current_version_id,a.id,preflightId,token,auth.actorId,expiresAt));
  for(const item of items)statements.push(db.prepare("INSERT INTO hq_template_preflight_resolutions(preflight_id,tenant_id,template_id,template_version_id,target_account_id,idempotency_fingerprint,snapshot_token,source_id,item_kind,resolution_mode,target_id,expected_revision,alias_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(storeId,auth.tenantId,id,template.current_version_id,a.id,preflightId,token,item.sourceId,item.itemKind,plannedKeyConflict&&item.itemKind===type?'alias':'create',item.targetId,item.expectedRevision,plannedKeyConflict&&item.itemKind===type?'pending':null));
  stores.push({accountId:a.id,accountName:a.name,items,targetVersion:await targetDistributionVersion(db,auth.tenantId,id,a.id,version.version)});
 }
 await db.batch(statements);return {preflightId,expiresAt,stores};
}
export async function friendAttributeResult(db:D1Database,auth:HqTemplateAuthority,id:string,runId:string){
 const run=await db.prepare('SELECT status,created_by FROM hq_template_distribution_runs WHERE id=? AND tenant_id=? AND template_id=?').bind(runId,auth.tenantId,id).first<{status:string;created_by:string}>();
 if(!run)throw new HqTemplateError('NOT_FOUND',404);
 const preflights=(await db.prepare('SELECT * FROM hq_template_preflights WHERE tenant_id=? AND template_id=? AND idempotency_fingerprint=? ORDER BY target_account_id').bind(auth.tenantId,id,runId).all<HqTemplatePreflight>()).results;
 await requireTargetAccounts(db,auth,preflights.map(p=>p.target_account_id));
 const stores=[];
 for(const p of preflights){
  const row=await db.prepare('SELECT status,error_code,created_name FROM hq_template_distribution_results WHERE run_id=? AND tenant_id=? AND target_account_id=?').bind(runId,auth.tenantId,p.target_account_id).first<{status:string;error_code:string|null;created_name:string|null}>();
  const root=await db.prepare("SELECT COALESCE(friend_attribute_mode,resolution_mode) mode FROM hq_template_preflight_resolutions WHERE preflight_id=? AND tenant_id=? AND item_kind IN ('friend_field','mark')").bind(p.id,auth.tenantId).first<{mode:HqFriendAttributeMode}>();
  const counts={created:0,overwritten:0,aliased:0,skipped:0};
  if(row?.status==='succeeded'&&root){const key={create:'created',overwrite:'overwritten',alias:'aliased',skip:'skipped'} as const;counts[key[root.mode]]=1;}
  stores.push({accountId:p.target_account_id,status:row?.status??'pending',reason:row?.status==='version_conflict'?'配布先で編集がありました。もう一度確認してください':row?.status==='failed'?'配布できませんでした。もう一度確認してから実行してください':null,code:row?.error_code??null,createdName:row?.created_name??null,counts});
 }
 return {runId,status:run.status,stores};
}
export async function distributeFriendAttribute(db:D1Database,auth:HqTemplateAuthority,id:string,runId:string,selections:Selection[]){
 const {template,definition}=await templateDetail(db,auth,id);if(!isFriendAttributeType(template.template_type))throw new HqTemplateError('INVALID_TYPE');const type=template.template_type;
 const preflights=(await db.prepare('SELECT * FROM hq_template_preflights WHERE tenant_id=? AND template_id=? AND idempotency_fingerprint=? ORDER BY target_account_id').bind(auth.tenantId,id,runId).all<HqTemplatePreflight>()).results;
 if(!preflights.length||preflights.some(p=>p.created_by!==auth.actorId))throw new HqTemplateError('NOT_FOUND',404);
 if(preflights.some(p=>p.status==='expired'))throw new HqTemplateError('VERSION_CONFLICT',409);
 await requireTargetAccounts(db,auth,preflights.map(p=>p.target_account_id));
 if(preflights.some(p=>p.template_version_id!==preflights[0].template_version_id))throw new HqTemplateError('INVALID_PREFLIGHT',409);
 const version=await db.prepare('SELECT definition_json FROM hq_template_versions WHERE tenant_id=? AND template_id=? AND id=?').bind(auth.tenantId,id,preflights[0].template_version_id).first<{definition_json:string}>();
 if(!version)throw new HqTemplateError('NOT_FOUND',404);const def=definitionFor(type,JSON.parse(version.definition_json));
 const stored=(await db.prepare('SELECT *,COALESCE(friend_attribute_mode,resolution_mode) mode FROM hq_template_preflight_resolutions WHERE tenant_id=? AND template_id=? AND idempotency_fingerprint=?').bind(auth.tenantId,id,runId).all<{preflight_id:string;target_account_id:string;source_id:string;item_kind:string;target_id:string|null;expected_revision:string|null;mode:HqFriendAttributeMode}>()).results;
 if(selections.length!==stored.length||new Set(selections.map(s=>JSON.stringify([s.accountId,s.sourceId]))).size!==stored.length)throw new HqTemplateError('SELECTION_REQUIRED',409);
 const snapshots=new Map<string,string>();
 for(const p of preflights)snapshots.set(p.id,await snapshot(db,auth,p.target_account_id));
 for(const s of selections){
  const r=stored.find(r=>r.target_account_id===s.accountId&&r.source_id===s.sourceId),p=preflights.find(p=>p.target_account_id===s.accountId);
  if(!r||!p||!['create','overwrite','alias','skip'].includes(s.mode))throw new HqTemplateError('SELECTION_REQUIRED',409);
  if(p.status==='consumed'){if(r.mode!==s.mode)throw new HqTemplateError('SELECTION_CHANGED',409);continue;}
  // 写しが古い場合も、最初の重複対象の識別と照合する。
  if(s.mode==='skip'&&(!r.target_id||r.item_kind!==type))throw new HqTemplateError('SELECTION_REQUIRED',409);
  if(!r.target_id&&r.mode==='alias'&&s.mode!=='alias')throw new HqTemplateError('SELECTION_REQUIRED',409);
  if(r.target_id&&s.mode==='create')throw new HqTemplateError('SELECTION_REQUIRED',409);
  if(!r.target_id&&(s.mode==='overwrite'||s.mode==='skip'))throw new HqTemplateError('SELECTION_REQUIRED',409);
  if(`hqts1.${await snapshotDigest(snapshots.get(p.id)!)}`===p.snapshot_token){
   const item=inspect(type,def,snapshots.get(p.id)!).find(i=>i.sourceId===s.sourceId);
   if(!item||!item.allowedModes.includes(s.mode))throw new HqTemplateError('SELECTION_REQUIRED',409);
  }
 }
 await beginHqTemplateDistributionRun(db,{id:runId,tenantId:auth.tenantId,templateId:id,templateVersionId:preflights[0].template_version_id,idempotencyFingerprint:runId,createdBy:auth.actorId});
 const requestHash=await digest(JSON.stringify([...selections].sort((a,b)=>JSON.stringify([a.accountId,a.sourceId]).localeCompare(JSON.stringify([b.accountId,b.sourceId]))).map(s=>[s.accountId,s.sourceId,s.mode]))),sourceId=JSON.stringify([auth.tenantId,runId]);
 await db.prepare("INSERT OR IGNORE INTO audit_events(id,source_kind,source_id,tenant_id,category,actor_principal_id,actor_role,action,target_kind,target_id,result,after_json) VALUES(?,'hq_template_distribution_request',?,?,'business',?,?,'hq_template.distribution_started','hq_template',?,'success',?)").bind(crypto.randomUUID(),sourceId,auth.tenantId,auth.actorId,auth.role,id,JSON.stringify({runId,requestHash})).run();
 const claim=await db.prepare("SELECT after_json FROM audit_events WHERE source_kind='hq_template_distribution_request' AND source_id=? AND tenant_id=? AND actor_principal_id=?").bind(sourceId,auth.tenantId,auth.actorId).first<{after_json:string}>();
 if(!claim||JSON.parse(claim.after_json).requestHash!==requestHash)throw new HqTemplateError('SELECTION_CHANGED',409);
 for(const p of preflights){
  const existing=()=>db.prepare('SELECT status FROM hq_template_distribution_results WHERE run_id=? AND tenant_id=? AND target_account_id=?').bind(runId,auth.tenantId,p.target_account_id).first();
  if(await existing())continue;
  const selected=selections.filter(s=>s.accountId===p.target_account_id),value=await snapshot(db,auth,p.target_account_id);
  let status='succeeded',errorCode:string|null=null,commit:ReturnType<typeof plan>|null=null;
  if(!p.expires_at||p.expires_at<=new Date().toISOString()||`hqts1.${await snapshotDigest(value)}`!==p.snapshot_token){status='version_conflict';errorCode='VERSION_CONFLICT';}
  else try{commit=plan(type,def,value,auth,p.target_account_id,selected)}catch(e){status=e instanceof HqTemplateError&&e.code==='VERSION_CONFLICT'?'version_conflict':'failed';errorCode=e instanceof HqTemplateError?e.code:'COMMIT_FAILED';}
  const persist=async(finalStatus:string,finalError:string|null,apply:boolean)=>{
   const statements:HqTemplateStatement[]=[stmt("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hq_template_preflights WHERE id=? AND tenant_id=? AND status='ready') AND NOT EXISTS(SELECT 1 FROM hq_template_distribution_results WHERE run_id=? AND tenant_id=? AND target_account_id=?) THEN '{}' ELSE 'CONFLICT' END)",[p.id,auth.tenantId,runId,auth.tenantId,p.target_account_id]),stmt("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM line_accounts WHERE id=? AND tenant_id=? AND is_active=1 AND archived_at IS NULL) THEN '{}' ELSE 'FORBIDDEN' END)",[p.target_account_id,auth.tenantId])];
   if(apply)statements.push(stmt("SELECT json(CASE WHEN EXISTS(SELECT 1 FROM hq_template_preflights WHERE id=? AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) THEN '{}' ELSE 'VERSION_CONFLICT' END)",[p.id]));
   for(const s of selected){
    const r=stored.find(r=>r.preflight_id===p.id&&r.source_id===s.sourceId)!,resolved=commit?.resolved.find(r=>r.item.sourceId===s.sourceId);
    // 既存の CHECK 制約を守るため、別名の失敗時も台帳名は NULL にしない。
    statements.push(stmt('UPDATE hq_template_preflight_resolutions SET resolution_mode=?,friend_attribute_mode=?,target_id=COALESCE(?,target_id),alias_name=? WHERE preflight_id=? AND tenant_id=? AND source_id=?',[s.mode==='skip'?'overwrite':s.mode,s.mode==='skip'?'skip':null,apply?resolved?.targetId??null:r.target_id,s.mode==='alias'?resolved?.aliasName??'pending':null,p.id,auth.tenantId,s.sourceId]));
   }
   statements.push(stmt("INSERT INTO hq_template_distribution_results(run_id,tenant_id,template_id,template_version_id,target_account_id,preflight_id,idempotency_fingerprint,snapshot_token,status,error_code,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))",[runId,auth.tenantId,id,p.template_version_id,p.target_account_id,p.id,runId,p.snapshot_token,finalStatus,finalError]));
   if(apply&&commit)statements.push(...commit.statements);
   if(apply){
    const root=commit!.resolved.find(r=>r.item.itemKind===type)!,table=type==='mark'?'support_marks':'friend_fields';
    if(root.mode!=='skip')statements.push(stmt(`UPDATE hq_template_distribution_results SET created_name=(SELECT name FROM ${table} WHERE id=?) WHERE run_id=? AND tenant_id=? AND target_account_id=?`,[root.targetId,runId,auth.tenantId,p.target_account_id]));
   }
   statements.push(stmt("INSERT INTO audit_events(id,tenant_id,line_account_id,category,actor_principal_id,actor_role,action,target_kind,target_id,result,after_json) VALUES(?,?,?,'business',?,?,'hq_template.distributed','hq_template',?,?,?)",[crypto.randomUUID(),auth.tenantId,p.target_account_id,auth.actorId,auth.role,id,finalStatus==='succeeded'?'success':'failed',JSON.stringify({runId})]));
   await db.batch(statements.map(s=>db.prepare(s.sql).bind(...s.bindings)));
  };
  try{await persist(status,errorCode,status==='succeeded')}
  catch{
   if(await existing())continue;
   // 失敗台帳を残す前にも、その店舗の所有権を再確認する。
   await requireTargetAccounts(db,auth,[p.target_account_id]);
   const conflict=!p.expires_at||p.expires_at<=new Date().toISOString()||(await snapshot(db,auth,p.target_account_id))!==value;
   try{await persist(conflict?'version_conflict':'failed',conflict?'VERSION_CONFLICT':'COMMIT_FAILED',false)}catch{if(!(await existing()))throw new HqTemplateError('RESULT_UNAVAILABLE',500)}
  }
 }
 const result=await friendAttributeResult(db,auth,id,runId),success=result.stores.filter(s=>s.status==='succeeded').length;
 if(!result.stores.some(s=>s.status==='pending'||s.status==='staged'))await db.prepare("UPDATE hq_template_distribution_runs SET status=?,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND tenant_id=? AND status='running'").bind(success===preflights.length?'completed':success?'partial':'failed',runId,auth.tenantId).run();
 return friendAttributeResult(db,auth,id,runId);
}
