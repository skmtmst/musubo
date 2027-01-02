import { interpolationDefinitionToken, RESTAURANT_FOLLOWUP_VARIABLES } from '@line-crm/shared';
import { mapHqInterpolationReferences } from './hq-references.js';
import { getFriendFieldsForScope, listFormAnswerDefinitions, formAnswerBlocks, evaluateCommonVarRowAt } from '@line-crm/db';
import { RECIPIENT_RESERVATION_KEYS, formAnswerInterpolationToken, parseFormAnswerInterpolation, isPerRecipientInterpolation, type InterpolationCategory, type InterpolationSurface, type InterpolationCandidate, type InterpolationCandidatesRequest, type InterpolationCandidatesResponse } from '@line-crm/shared';
import { accountFeatureAvailability } from '../../services/feature-enforcement.js';

// 送信時に本人別の厳格解決を通る種類だけを公開する。
const PERSONAL: readonly InterpolationCategory[] = ['name','store','date','friend_field','common_var','form_answer','reservation'];
const SURFACE_CATEGORIES: Record<InterpolationSurface, readonly InterpolationCategory[]> = {
  broadcast: PERSONAL, quick_send: PERSONAL, template: PERSONAL,
  chat: PERSONAL, chat_schedule: PERSONAL, mobile_chat: PERSONAL,
  scenario_first_step: PERSONAL, scenario_step: PERSONAL, auto_reply: PERSONAL,
  // 追加した直後の人は回答も予約も持たない。入れると、あいさつそのものが届かなくなる。
  friend_add: PERSONAL.filter(category=>category!=='form_answer'&&category!=='reservation'), reminder: PERSONAL, restaurant_followup: PERSONAL,
  ec_auto_line: [], form_reply: PERSONAL, scenario_question: PERSONAL,
  automation: PERSONAL, rich_menu: PERSONAL, friend_direct: PERSONAL,
  hq_broadcast: PERSONAL, hq_template: PERSONAL, hq_delivery: PERSONAL,
  nen_campaign: [], booking_notice: [], mileage_notification: [],
};
const UNSUPPORTED_REASON: Partial<Record<InterpolationSurface, string>> = {
  friend_add: '友だちになったばかりの人には回答も予約もまだ無く、入れるとあいさつが届かないため選べません。',
  ec_auto_line: 'この自動LINEは保存した文面をそのまま送るため、差し込みを置き換えられません。差し込みが必要な文面は一斉配信から送ってください。',
  nen_campaign: 'この配信は記事の本文として送るため、差し込みを置き換えられません。一斉配信から送ってください。',
  booking_notice: '予約通知は決まった通知文を送ります。文面を指定する場合はリマインダを使ってください。',
  mileage_notification: 'この通知では差し込みの置き換えを行いません。個別トークから送ってください。',
};

export async function interpolationCandidates(db: D1Database, request: InterpolationCandidatesRequest, access: {
  tenantId: string; fields: boolean; forms: boolean; commonVars: boolean;
}): Promise<InterpolationCandidatesResponse> {
  const {accountId, surface, media} = request;
  const hq=surface.startsWith('hq_');
  const candidates: InterpolationCandidate[] = [];
  const add = (candidate: Omit<InterpolationCandidate, 'perRecipient'>) => {
    const name = candidate.token.slice(2,-2).trim();
    const connected = SURFACE_CATEGORIES[surface].includes(candidate.category);
    const pending = !connected && candidate.disabledReason === null ? {code:'unsupported_surface' as const,message:UNSUPPORTED_REASON[surface] ?? 'この種類の情報は、この送信方法では置き換えられません。個別トークから送ってください。'} : candidate.disabledReason;
    candidates.push({...candidate, perRecipient:isPerRecipientInterpolation(name), disabledReason:media === 'line' ? pending : {code:'unsupported_media',message:'この媒体の本人対応と差し込み送信にはまだ対応していません'}});
  };
  const builtin = (key:string,label:string,category:InterpolationCandidate['category'],type:InterpolationCandidate['type'],example:string) => add({
    id:`${accountId}:builtin:${key}`,token:`{{${key}}}`,label,category,type,source:{kind:'builtin',accountId},disabledReason:null,example,
  });
  builtin('name','LINEの表示名','name','text','見本のお客さま');
  builtin('account.name','店名','store','text','見本の店');
  builtin('liff_id','LIFF ID','store','text','見本のLIFF ID');
  const available = async (id: 'friend_fields'|'forms'|'common_vars'|'booking'|'events'|'restaurant_test') => (await accountFeatureAvailability(db,accountId,id )).effectiveEnabled;
  const reservationEnabled = await available('booking') || await available('events') || await available('restaurant_test');
  const reservationLabels:Record<string,string>={reservation_datetime:'予約の日時',course_name:'予約のメニュー（コース）',menu_name:'予約のメニュー',staff_name:'予約の担当者',guest_count:'予約の人数',meet_url:'オンライン相談のURL'};
  for(const key of RECIPIENT_RESERVATION_KEYS) {
    const connected=SURFACE_CATEGORIES[surface].includes('reservation');
    add({id:`${accountId}:reservation:${key}`,token:`{{reservation.${key}}}`,label:reservationLabels[key],category:'reservation',type:key==='guest_count'?'number':key==='meet_url'?'url':key==='reservation_datetime'?'datetime':'text',
      source:{kind:'reservation',accountId},example:key==='guest_count'?'2':key==='reservation_datetime'?'2027年1月1日 10:00':key==='meet_url'?'https://meet.google.com/sample-only':'見本の予約情報',
      disabledReason:!reservationEnabled?{code:'feature_disabled',message:'予約機能が有効な店で選んでください'}:connected?null:{code:'unsupported_surface',message:UNSUPPORTED_REASON[surface] ?? '予約の差し込みはリマインダから送ってください。'}});
  }
  // 来店フォローの3つの送り手すべてで値が入り、空にならない項目だけを選ばせる。
  if (surface === 'restaurant_followup' && media === 'line' && reservationEnabled) {
    for (const key of ['restaurant_visit_summary','restaurant_visit_date','restaurant_visit_time'] as const) {
      const {label,sample}=RESTAURANT_FOLLOWUP_VARIABLES[key];
      candidates.push({id:`${accountId}:reservation:${key}`,token:`{{var.${key}}}`,label,category:'reservation',type:'text',source:{kind:'reservation',accountId},example:sample,perRecipient:true,disabledReason:null});
    }
  }
  if (surface !== 'reminder') {
    for (const [format,label,example] of [
      ['md_w','月日と曜日','1月1日(金)'],['ymd_w','年月日と曜日','2027年1月1日(金)'],
      ['md','月日','1月1日'],['ymd','年月日','2027年1月1日'],['slash_md_w','月日と曜日（スラッシュ）','1/1(金)'],
      ['slash_ymd_w','年月日と曜日（スラッシュ）','2027/1/1(金)'],['slash_md','月日（スラッシュ）','1/1'],['slash_ymd','年月日（スラッシュ）','2027/1/1'],
    ]) builtin(`date:${format}`,`配信日：${label}`,'date','date',example);
  } else builtin('date','予約の日時','reservation','datetime','2027年1月1日 10:00');
  if (access.fields && await available('friend_fields')) {
    const fields = await getFriendFieldsForScope(db,{tenantId:access.tenantId,lineAccountId:accountId},{status:'active',includeFixed:true});
    for (const field of fields) {
      const attachment = field.type === 'image' || field.type === 'pdf';
      add({id:`${accountId}:field:${field.id}`,token:hq?interpolationDefinitionToken({kind:'friend_field',definitionId:field.id,revision:field.version??1,key:field.field_key}):`{{field.${field.field_key}}}`,label:field.name,category:'friend_field',
        type:attachment?'attachment':field.type === 'multi_select'?'multi_select':field.type === 'number'?'number':field.type === 'date'?'date':field.type === 'datetime'?'datetime':field.type === 'url'?'url':'text',
        source:{kind:'friend_field',accountId,definitionId:field.id},disabledReason:attachment?{code:'attachment_only',message:'画像・PDFは文字に差し込めません。添付として送ってください'}:null,example:attachment?null:'見本の情報'});
    }
  }
  if (access.commonVars && await available('common_vars')) {
    // 候補取得では値そのものを取得しない。有効期間と代替値の有無だけを検査する。
    const rows = await db.prepare(`SELECT id,name,var_key,type,status,version,valid_from,valid_until,expiry_behavior,
      CASE WHEN typeof(value)='text' AND (var_key NOT IN ('store_phone','reservation_url') OR trim(value)<>'') THEN 1 ELSE 0 END value_usable,
      CASE WHEN typeof(fallback_value)='text' AND (var_key NOT IN ('store_phone','reservation_url') OR trim(fallback_value)<>'') THEN 1 ELSE 0 END fallback_usable FROM common_vars WHERE line_account_id=? AND archived_at IS NULL ORDER BY name,id`)
      .bind(accountId).all<{id:string;name:string;var_key:string;type:string;version:number;status:'active'|'draft'|'stopped';valid_from:string|null;valid_until:string|null;expiry_behavior:'stop'|'fallback';value_usable:number;fallback_usable:number}>();
    for (const row of rows.results) {
      const availability = evaluateCommonVarRowAt({...row,version:1,value:'見本',fallback_value:row.fallback_usable?'見本':null},row.var_key,new Date().toISOString());
      const usable = availability.ok && (availability.entry.source === 'primary' ? !!row.value_usable : !!row.fallback_usable);
      add({id:`${accountId}:var:${row.id}`,token:hq?interpolationDefinitionToken({kind:'common_var',definitionId:row.id,revision:row.version??1,key:row.var_key}):`{{var.${row.var_key}}}`,label:row.name,category:'common_var',
      type:row.type === 'image'?'attachment':row.type === 'url'?'url':row.type === 'number'?'number':row.type === 'date'?'date':row.type === 'datetime'?'datetime':'text',
      source:{kind:'common_var',accountId,definitionId:row.id},example:row.type === 'image'?null:'見本の共通情報',
      disabledReason:row.type === 'image'?{code:'attachment_only',message:'画像は文字に差し込めません'}:['reservation_datetime','course_name','guest_count'].includes(row.var_key)?{code:'context_required',message:'このキーは予約の旧記法と重なります。予約の項目を選ぶか共通情報の別キーを使ってください'}:!usable?{code:'unavailable',message:'今はこの共通情報を使えません。状態と有効期間を確認してください'}:null});
    }
  }
  if (access.forms && await available('forms')) {
    for (const form of await listFormAnswerDefinitions(db,accountId)) for (const block of formAnswerBlocks(form.layout)) {
      if (block.hidden || !parseFormAnswerInterpolation(`answer:${form.id}:${block.id}`)) continue;
      add({id:`${accountId}:answer:${form.id}:${block.id}`,token:formAnswerInterpolationToken(form.id,block.id),label:`${form.name}：${block.label}`,category:'form_answer',
        type:block.type === 'file'?'attachment':block.type === 'checkbox'?'multi_select':block.type === 'date'?'date':block.type === 'rating'?'number':'text',
        source:{kind:'form_block',accountId,formId:form.id,blockId:block.id},example:block.type === 'file'?null:'見本の回答',
        disabledReason:block.type === 'file'?{code:'private_attachment',message:'非公開の添付は文字や公開URLに変換できません'}:block.type === 'booking'?{code:'context_required',message:'予約の値は予約の種類から選んでください'}:SURFACE_CATEGORIES[surface].includes('form_answer')?null:{code:'unsupported_surface',message:UNSUPPORTED_REASON[surface] ?? '回答の差し込みは個別トークから送ってください。'}});
    }
  }
  if(hq) for(const candidate of candidates) {
    if(!candidate.source.definitionId || (candidate.disabledReason!==null&&candidate.disabledReason.code!=='resolver_pending'))continue;
    if(candidate.disabledReason?.code==='resolver_pending')candidate.disabledReason=null;
    candidate.targetSupport=await Promise.all((request.targetAccountIds??[accountId]).map(async target=>{
      try {await mapHqInterpolationReferences(db,access.tenantId,target,candidate.token,request.interpolationMappings);return {accountId:target,supported:true,reason:null};}
      catch {return {accountId:target,supported:false,reason:'この店に対応する有効な項目がありません。所属・種類・版を確認してください'};}
    }));
    if(candidate.targetSupport.some(target=>!target.supported))candidate.disabledReason={code:'mapping_required',message:'配布先に未対応の店があります。項目の対応を設定するか、その店を外してください'};
  }
  return {accountId,surface,media,targetAccountIds:request.targetAccountIds??[accountId],candidates,capabilities:{dateOffset:media==='line'&&(surface!=='reminder'&&SURFACE_CATEGORIES[surface].includes('date')),daysUntil:media==='line'&&(surface!=='reminder'&&SURFACE_CATEGORIES[surface].includes('date'))}};
}
