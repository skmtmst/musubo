import { definitionReferences, validateLocalDefinitionReferences } from './interpolation-definition-references.js';
import { RecipientInterpolationError } from '../lib/recipient-interpolation-error.js';
export { RecipientInterpolationError } from '../lib/recipient-interpolation-error.js';
import { listInterpolations, parseFormAnswerInterpolation, isRecipientReservationInterpolation } from '@line-crm/shared';
import { resolveFormAnswerInterpolation, FormAnswerResolutionError } from '@line-crm/db';
import { resolveRecipientReservationVariables, ReservationInterpolationError } from './recipient-reservation-variables.js';
import { accountFeatureAvailability } from './feature-enforcement.js';

export interface RecipientInterpolationSource {
  fixedCommonVars?:{entries?:Array<{id:string;version:number;varKey:string}>};
  triggerSubmissionId?:string;
  triggerFormId?:string;
  expectedAccountId?:string|null;
  legacyReservationAliases?:boolean;
  reservation?:{kind:'restaurant'|'booking'|'event'|'calendar'|'meet';id:string};
  /** 予約通知の検証済み文脈。HTTP入力をそのまま渡さない。 */
  reservationValues?:Readonly<Record<string,string>>;
  reservationFeature?:'booking'|'events'|'restaurant_test';
}
export interface RecipientInterpolationValues {
  answers?:Record<string,string>;
  reservationVars?:Record<string,string>;
  /** 予約の旧記法だけを解決する。共通情報とは別に扱う。 */
  reservationAliases?:Record<string,string>;
  commonContent:string;
}
/** 候補取得では使わない。店・本人・送信契機を確かめたサーバー内の解決口。 */
export async function resolveRecipientInterpolationValues(db:D1Database,friendId:string,content:string,source:RecipientInterpolationSource={},executionAt=new Date().toISOString()):Promise<RecipientInterpolationValues> {
  const names=listInterpolations(content);
  const answers=names.flatMap(token=>{const ref=parseFormAnswerInterpolation(token);return ref?[{token,...ref}]:[];});
  const reservationTokens=names.filter(token=>isRecipientReservationInterpolation(token)&&(token.startsWith('reservation.')||source.legacyReservationAliases===true));
  if(!answers.length&&!reservationTokens.length&&!definitionReferences(content).length)return {commonContent:content};
  const account=await db.prepare('SELECT line_account_id FROM friends WHERE id=?').bind(friendId).first<{line_account_id:string|null}>();
  if(!account?.line_account_id)throw new RecipientInterpolationError([...answers.map(ref=>({token:ref.token,reason:'form_unavailable'})),...reservationTokens.map(token=>({token,reason:'context_required'})),...definitionReferences(content).map(ref=>({token:ref.token,reason:'account_changed'}))]);
  const accountId=account.line_account_id;
  if(source.expectedAccountId!==undefined&&source.expectedAccountId!==accountId)throw new RecipientInterpolationError([...answers.map(ref=>ref.token),...reservationTokens,...definitionReferences(content).map(ref=>ref.token)].map(token=>({token,reason:'account_changed'})));
  await validateLocalDefinitionReferences(db,accountId,content,source.fixedCommonVars);
  const out:RecipientInterpolationValues={commonContent:content};
  if(answers.length) {
    if(source.triggerSubmissionId&&!source.triggerFormId)throw new RecipientInterpolationError(answers.map(ref=>({token:ref.token,reason:'invalid_trigger_context'})));
    if(!(await accountFeatureAvailability(db,accountId,'forms')).effectiveEnabled)throw new RecipientInterpolationError(answers.map(ref=>({token:ref.token,reason:'feature_disabled'})));
    out.answers={};
    for(const ref of answers) {
      try {
        out.answers[ref.token]=await resolveFormAnswerInterpolation(db,{accountId,friendId,formId:ref.formId,blockId:ref.blockId,
          ...(source.triggerSubmissionId&&source.triggerFormId===ref.formId?{triggerSubmissionId:source.triggerSubmissionId}:{})});
      } catch(error) {
        if(error instanceof FormAnswerResolutionError)throw new RecipientInterpolationError([{token:ref.token,reason:error.reason}]);
        throw error;
      }
    }
  }
  if(reservationTokens.length) {
    const legacy=new Set(['reservation_datetime','course_name','guest_count']);
    const newAliases=reservationTokens.filter(token=>token.startsWith('var.')&&!legacy.has(token.slice(4)));
    const commonAliases=new Set<string>();
    if(newAliases.length) {
      const rows=await db.prepare(`SELECT var_key FROM common_vars WHERE line_account_id=? AND archived_at IS NULL AND var_key IN (SELECT value FROM json_each(?))`)
        .bind(accountId,JSON.stringify(newAliases.map(token=>token.slice(4)))).all<{var_key:string}>();
      for(const row of rows.results)commonAliases.add(row.var_key);
    }
    const requested=reservationTokens.filter(token=>!token.startsWith('var.')||!commonAliases.has(token.slice(4)));
    if(requested.length) {
      const keys=[...new Set(requested.map(token=>token.startsWith('reservation.')?token.slice(12):token.startsWith('var.')?token.slice(4):token))];
      try {
        if(source.reservationValues) {
          if(source.reservationFeature&&!(await accountFeatureAvailability(db,accountId,source.reservationFeature)).effectiveEnabled)throw new RecipientInterpolationError(requested.map(token=>({token,reason:'feature_disabled'})));
          const missing=keys.filter(key=>!source.reservationValues![key]?.trim());
          if(missing.length)throw new RecipientInterpolationError(requested.filter(token=>missing.includes(token.startsWith('reservation.')?token.slice(12):token.startsWith('var.')?token.slice(4):token)).map(token=>({token,reason:'reservation_unavailable'})));
          out.reservationVars={...source.reservationValues};
        } else {
          const kinds:Array<'booking'|'calendar'|'meet'|'event'|'restaurant'>=[];
          if((await accountFeatureAvailability(db,accountId,'booking')).effectiveEnabled)kinds.push('booking','calendar','meet');
          if((await accountFeatureAvailability(db,accountId,'events')).effectiveEnabled)kinds.push('event');
          if((await accountFeatureAvailability(db,accountId,'restaurant_test')).effectiveEnabled)kinds.push('restaurant');
          if(!kinds.length)throw new RecipientInterpolationError(requested.map(token=>({token,reason:'feature_disabled'})));
          out.reservationVars=await resolveRecipientReservationVariables(db,{accountId,friendId,at:new Date(executionAt),allowedKinds:kinds,...(source.reservation?{reservation:source.reservation}:{})},keys);
        }
      }
      catch(error) {
        if(error instanceof ReservationInterpolationError) {
          const failed=requested.filter(token=>error.keys.includes(token.startsWith('reservation.')?token.slice(12):token.startsWith('var.')?token.slice(4):token));
          throw new RecipientInterpolationError((failed.length?failed:requested).map(token=>({token,reason:'reservation_unavailable'})));
        }
        throw error;
      }
      out.reservationAliases=Object.fromEntries(requested.filter(token=>!token.startsWith('reservation.')).map(token=>[token.startsWith('var.')?token.slice(4):token,out.reservationVars![token.startsWith('var.')?token.slice(4):token]]));
      const used=new Set(requested);
      out.commonContent=content.replace(/\{\{\s*([^{}]+?)\s*\}\}/g,(original,token:string)=>used.has(token.trim())?'':original);
    }
  }
  return out;
}
