import { normalizeScopedTagName, type HqTemplateStatement } from '@line-crm/db';

import type { HqFriendAttributeType, HqFriendAttributeMode, HqFriendFieldDefinition, HqMarkDefinition, HqFriendFieldOption } from '@line-crm/shared';
import type { HqTemplateAuthority } from './contract.js';
import { HqTemplateError, nextAlias } from './tag.js';
/*
  友だち情報欄・対応マークを1店へ配るときの、写し・事前確認・書込計画。
  統括の配布と、回答フォームと一緒に配る友だち情報欄の両方が同じ決まりを使う。
*/
export const LEGACY_TENANT='00000000-0000-4000-8000-000000000001';
export type Selection={accountId:string;sourceId:string;mode:HqFriendAttributeMode};
export type Item={sourceId:string;itemKind:string;name:string;targetId:string|null;expectedRevision:string|null;duplicate:boolean;allowedModes:HqFriendAttributeMode[];reason?:string|null;code?:string|null};
export type ScopedRow={field_key?:string;type?:string;options_json?:string|null;default_value?:string|null;source?:string;ec_field_path?:string|null;ec_is_master?:number;is_personal?:number;is_starred?:number;display_order?:number;folder_id?:string|null;parent_id?:string|null;status?:string;version?:number;updated_at:string;archived_at?:string|null} & {id:string;name:string;line_account_id:string|null};
export type State={fields:ScopedRow[];marks:ScopedRow[];folders:ScopedRow[];keys:{field_key:string}[]};
// 顧客の値は含めず、定義全体と共通キーの使用状況だけを照合する。書込 batch 内でも同じ状態を検査する。
export const SNAPSHOT_SQL=`SELECT json_object(
 'fields',json((SELECT json_group_array(json_object('row',json(j))) FROM (
  SELECT json_object('id',f.id,'name',f.name,'field_key',f.field_key,'type',COALESCE(f.type_v8,f.type_v6,f.type),'options_json',f.options_json,'default_value',f.default_value,'source',f.source,'ec_field_path',f.ec_field_path,'ec_is_master',f.ec_is_master,'is_personal',f.is_personal,'is_starred',f.is_starred,'display_order',f.display_order,'folder_id',f.folder_id,'status',f.status,'version',f.version,'updated_at',f.updated_at,'line_account_id',s.line_account_id) j
  FROM friend_fields f LEFT JOIN friend_field_scopes s ON s.field_id=f.id
  WHERE COALESCE(s.tenant_id,'${LEGACY_TENANT}')=?1 AND (s.line_account_id=?2 OR s.line_account_id IS NULL) ORDER BY f.id))),
 'marks',json((SELECT json_group_array(json_object('row',json(j))) FROM (
  SELECT json_object('id',m.id,'name',m.name,'color',m.color,'is_default',m.is_default,'auto_on_inbound',m.auto_on_inbound,'display_order',m.display_order,'archived_at',m.archived_at,'version',m.version,'display_locations_json',m.display_locations_json,'updated_at',m.updated_at,'line_account_id',s.line_account_id) j
  FROM support_marks m LEFT JOIN support_mark_scopes s ON s.mark_id=m.id
  WHERE COALESCE(s.tenant_id,'${LEGACY_TENANT}')=?1 AND (s.line_account_id=?2 OR s.line_account_id IS NULL) ORDER BY m.id))),
 'folders',json((SELECT json_group_array(json_object('row',json(j))) FROM (
  SELECT json_object('id',id,'name',name,'parent_id',parent_id,'color',color,'updated_at',updated_at,'line_account_id',account_id) j FROM folders WHERE kind='friend_field' AND account_id=?2 ORDER BY id))),
 'keys',json((SELECT json_group_array(json_object('field_key',field_key)) FROM (SELECT field_key FROM friend_fields ORDER BY field_key)))
) snapshot`;
export async function snapshot(db:D1Database,auth:HqTemplateAuthority,accountId:string){
 const row=await db.prepare(SNAPSHOT_SQL).bind(auth.tenantId,accountId).first<{snapshot:string}>();
 if(!row)throw new HqTemplateError('SNAPSHOT_UNAVAILABLE',500);return row.snapshot;
}
export function state(value:string):State{
 const raw=JSON.parse(value) as {fields:{row:ScopedRow}[];marks:{row:ScopedRow}[];folders:{row:ScopedRow}[];keys:State['keys']};return {fields:raw.fields.map(v=>v.row),marks:raw.marks.map(v=>v.row),folders:raw.folders.map(v=>v.row),keys:raw.keys};
}
export function inspect(type:HqFriendAttributeType,definition:HqFriendFieldDefinition|HqMarkDefinition,value:string):Item[]{
 const s=state(value),items:Item[]=[];
 if(type==='friend_field'){
  const def=definition as HqFriendFieldDefinition,parents=new Map<string,string|null>();
  for(const f of def.folders){
   const parent=f.parentId?parents.get(f.parentId):null;
   const matches=f.parentId&&!parent?[]:s.folders.filter(row=>row.parent_id===parent&&normalizeScopedTagName(row.name)===normalizeScopedTagName(f.name));
   if(matches.length>1)throw new HqTemplateError('AMBIGUOUS_FOLDER',409);const row=matches[0];parents.set(f.id,row?.id??null);
   items.push({sourceId:`folder:${f.id}`,itemKind:'folder',name:f.name,targetId:row?.id??null,expectedRevision:row?.updated_at??null,duplicate:!!row,allowedModes:row?['overwrite','alias']:['create']});
  }
  const matches=s.fields.filter(row=>row.field_key===def.field.fieldKey||normalizeScopedTagName(row.name)===normalizeScopedTagName(def.field.name));
  if(matches.length>1)throw new HqTemplateError('AMBIGUOUS_FIELD',409);const row=matches[0];
  const keyOccupied=s.keys.some(k=>k.field_key===def.field.fieldKey);
  const writable=row&&row.line_account_id!==null&&row.status==='active'&&!row.ec_is_master&&row.type===def.field.type&&row.field_key===def.field.fieldKey;
  items.push({sourceId:'friend_field',itemKind:'friend_field',name:def.field.name,targetId:row?.id??null,expectedRevision:row?`${row.updated_at}:${row.version}`:null,duplicate:!!row||keyOccupied,
   allowedModes:row?[...(writable?['overwrite' as const]:[]),'alias','skip']:keyOccupied?['alias']:['create','alias'],code:!row&&keyOccupied?'FIELD_KEY_IN_USE':row&&!writable?'FIELD_REQUIRES_ALIAS':null,reason:!row&&keyOccupied?'差し込み名が使われています。別名で追加してください':row&&!writable?'種類・差し込み名・編集権限が異なります。別名で追加するか飛ばしてください':null});
 }else{
  const def=definition as HqMarkDefinition,matches=s.marks.filter(row=>normalizeScopedTagName(row.name)===normalizeScopedTagName(def.mark.name));
  if(matches.length>1)throw new HqTemplateError('AMBIGUOUS_MARK',409);const row=matches[0];
  items.push({sourceId:'mark',itemKind:'mark',name:def.mark.name,targetId:row?.id??null,expectedRevision:row?`${row.updated_at}:${row.version}`:null,duplicate:!!row,allowedModes:row?[...(row.line_account_id!==null&&!row.archived_at?['overwrite' as const]:[]),'alias','skip']:['create']});
 }
 return items;
}
export const stmt=(sql:string,bindings:HqTemplateStatement['bindings']):HqTemplateStatement=>({sql,bindings});
export function plan(type:HqFriendAttributeType,definition:HqFriendFieldDefinition|HqMarkDefinition,value:string,auth:HqTemplateAuthority,accountId:string,selections:Selection[]){
 const s=state(value),items=inspect(type,definition,value),root=items.find(i=>i.itemKind===type)!,rootMode=selections.find(r=>r.sourceId===root.sourceId)!.mode;
 const statements:HqTemplateStatement[]=[stmt(`SELECT json(CASE WHEN (${SNAPSHOT_SQL})=?3 THEN '{}' ELSE 'VERSION_CONFLICT' END)`,[auth.tenantId,accountId,value])];
 const resolved:{item:Item;mode:HqFriendAttributeMode;targetId:string|null;aliasName:string|null}[]=[],ids=new Map<string,string>(),now=new Date().toISOString();
 for(const item of items){
  const mode=selections.find(r=>r.sourceId===item.sourceId)!.mode;
  if(!item.allowedModes.includes(mode))throw new HqTemplateError('SELECTION_REQUIRED',409);
  const id=mode==='overwrite'||mode==='skip'?item.targetId!:crypto.randomUUID();ids.set(item.sourceId,id);
  const def=definition as HqFriendFieldDefinition,f=type==='friend_field'?def.folders.find(f=>item.sourceId===`folder:${f.id}`):undefined,parent=f?.parentId?ids.get(`folder:${f.parentId}`)??null:null;
  if(f&&mode==='overwrite'&&s.folders.find(r=>r.id===id)?.parent_id!==parent)throw new HqTemplateError('FOLDER_SELECTION_CONFLICT',409);
  const name=mode==='alias'?nextAlias(item.name,f?s.folders.filter(r=>r.parent_id===parent).map(r=>r.name):type==='mark'?s.marks.map(r=>r.name):s.fields.map(r=>r.name)):item.name;
  resolved.push({item,mode,targetId:id,aliasName:mode==='alias'?name:null});
  if(rootMode==='skip')continue;
  if(f){
   if(mode==='overwrite')statements.push(stmt("UPDATE folders SET name=?,color=?,updated_at=? WHERE id=? AND account_id=? AND kind='friend_field'",[name,f.color??null,now,id,accountId]));
   else statements.push(stmt("INSERT INTO folders(id,kind,name,parent_id,color,account_id,created_at,updated_at) VALUES(?,'friend_field',?,?,?,?,?,?)",[id,name,parent,f.color??null,accountId,now,now]));
  }else if(type==='mark'){
   const m=(definition as HqMarkDefinition).mark;
   if(m.isDefault)statements.push(stmt('UPDATE support_marks SET is_default=0,version=version+1,updated_at=?,updated_by=? WHERE id<>? AND id IN (SELECT mark_id FROM support_mark_scopes WHERE tenant_id=? AND line_account_id=?) AND is_default=1',[now,auth.actorId,id,auth.tenantId,accountId]));
   if(mode==='overwrite')statements.push(stmt('UPDATE support_marks SET name=?,color=?,is_default=?,auto_on_inbound=?,display_order=?,version=version+1,updated_at=?,updated_by=? WHERE id=?',[name,m.color!,m.isDefault?1:0,m.autoOnInbound?1:0,m.displayOrder??0,now,auth.actorId,id]));
   else statements.push(stmt('INSERT INTO support_marks(id,name,color,is_default,auto_on_inbound,display_order,created_at,updated_at,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?)',[id,name,m.color!,m.isDefault?1:0,m.autoOnInbound?1:0,m.displayOrder??0,now,now,auth.actorId,auth.actorId]),stmt('INSERT INTO support_mark_scopes(mark_id,tenant_id,line_account_id,created_at) VALUES(?,?,?,?)',[id,auth.tenantId,accountId,now]));
   statements.push(stmt('UPDATE support_marks SET display_locations_json=? WHERE id=?',[JSON.stringify(m.displayLocations??['inbox','friends','friend_detail']),id]));
  }else{
   const field=def.field,folderId=field.folderId?ids.get(`folder:${field.folderId}`)??null:null;
   // 表示名変更や保管でも、既存選択肢の ID を保つ。
   const existing=mode==='overwrite'?s.fields.find(r=>r.id===id):undefined;
   const oldOptions:HqFriendFieldOption[]=((existing?.options_json?JSON.parse(existing.options_json):[]) as (string|HqFriendFieldOption)[]).map((v,i:number)=>typeof v==='string'?{id:`legacy_${i+1}`,label:v,color:null,status:'active' as const,displayOrder:i}:v);
   const options=(field.options??[]).map((v,i)=>typeof v==='string'?{id:`option_${i+1}`,label:v}:v);
   const mapping=new Map<string,string>();
   const merged:HqFriendFieldOption[]=options.map(o=>{const old=oldOptions.find(p=>typeof p!=='string'&&(p.id===o.id||p.label===o.label));const optionId=old?.id??o.id;mapping.set(o.id,optionId);return {...o,id:optionId}});
   for(const old of oldOptions)if(typeof old!=='string'&&!merged.some(o=>o.id===old.id))merged.push({...old,status:'archived'});
   let defaultValue=field.defaultValue??null;
   if(defaultValue&&field.type==='select')defaultValue=mapping.get(defaultValue)??defaultValue;
   if(defaultValue&&field.type==='multi_select')defaultValue=JSON.stringify(JSON.parse(defaultValue).map((v:string)=>mapping.get(v)??v));
   let key=field.fieldKey;
   if(mode==='alias'){for(let n=2;n<10000;n++){const suffix=`_${n}`,candidate=`${key.slice(0,32-suffix.length)}${suffix}`;if(!s.keys.some(k=>k.field_key===candidate)){key=candidate;break}}if(key===field.fieldKey)throw new HqTemplateError('ALIAS_EXHAUSTED',409)}
   const bindings=[name,folderId,JSON.stringify(merged),defaultValue,field.ecFieldPath??null,field.ecIsMaster?1:0,field.isPersonal?1:0,field.isStarred?1:0,field.displayOrder??0,now];
   if(mode==='overwrite')statements.push(stmt('UPDATE friend_fields SET name=?,folder_id=?,options_json=?,default_value=?,ec_field_path=?,ec_is_master=?,is_personal=?,is_starred=?,display_order=?,updated_at=?,version=version+1 WHERE id=?',[...bindings,id]));
   else {
    const legacy=['time','datetime','image','pdf'].includes(field.type)?'text':field.type;
    statements.push(stmt('INSERT INTO friend_fields(id,name,folder_id,options_json,default_value,ec_field_path,ec_is_master,is_personal,is_starred,display_order,updated_at,field_key,type,type_v6,type_v8,source,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[id,...bindings,key,legacy,field.type==='time'?'text':field.type,field.type==='time'?'time':null,field.source??'manual',now]),stmt('INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES(?,?,?,?)',[id,auth.tenantId,accountId,now]));
   }
  }
 }
 return {statements,resolved};
}
