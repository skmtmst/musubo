import { commonVarValueAt } from './common-var-placement.js';
import { assertResolvedRecipientMessage } from './template-message-validation.js';
import { parseInterpolationDefinitionReference, INTERPOLATION_RE, normalizeStoreInterpolations } from '@line-crm/shared';
import { expandDateVariables } from './interpolation-date.js';
import { assertRecipientInterpolationPlacement, assertRecipientReferencesResolved, isInterpolationStructuredMessage } from './interpolation-placement.js';

/** 条件は値の挿入前に評価し、値を1回だけ展開する。顧客の値をテンプレートとして再実行しない。 */
export function expandVariables(
  content:string,
  friend:{id:string;display_name:string|null;user_id:string|null;ref_code?:string|null;metadata?:Record<string,unknown>|string|null},
  apiOrigin?:string,
  messageType?:string,
  extra?:{
    fields?:Record<string,string>;vars?:Record<string,string>;answers?:Record<string,string>;
    reservationVars?:Record<string,string>;reservationAliases?:Record<string,string>;
    accountName?:string|null;liffId?:string|null;deliveredAt?:Date;
    /** 値ごとに渡す時の、メッセージの中の項目名。 */
    property?:string;
  },
):string {
  let result=expandDateVariables(normalizeStoreInterpolations(content),extra?.deliveredAt??new Date());
  const fields=extra?.fields??{};
  const vars=extra?.vars??{};
  const meta=friend.metadata?(typeof friend.metadata==='string'?JSON.parse(friend.metadata) as Record<string,unknown>:friend.metadata):{};
  result=result.replace(/\{\{#if_ref\}\}([\s\S]*?)\{\{\/if_ref\}\}/g,(_match,inner:string)=>friend.ref_code?inner:'');
  result=result.replace(/\{\{#if_metadata\.([^}]+)\}\}([\s\S]*?)\{\{\/if_metadata\.\1\}\}/g,(_match,key:string,inner:string)=>meta[key]==null||meta[key]===''?'':inner);
  result=result.replace(/\{\{#if_field\.([a-z][a-z0-9_]*)\}\}([\s\S]*?)\{\{\/if_field\.\1\}\}/g,(_match,key:string,inner:string)=>fields[key]==null||fields[key]===''?'':inner);
  if(messageType==='flex')result=result.replace(/,\s*,/g,',').replace(/\[\s*,/g,'[').replace(/,\s*\]/g,']');
  assertRecipientInterpolationPlacement(result,messageType);
  assertRecipientReferencesResolved(result,extra??{});
  const put=(value:string):string=>isInterpolationStructuredMessage(messageType)?JSON.stringify(value).slice(1,-1):value;
  const rendered = result.replace(INTERPOLATION_RE,(original,name:string,offset:number,source:string)=>{
    const key=name.trim();
    const ref=parseInterpolationDefinitionReference(key);
    if(ref){if(ref.kind==='friend_field')return put(fields[ref.key]??'');const value=commonVarValueAt(vars,ref.key,source,offset,extra?.property);return value===undefined||(['store_phone','reservation_url'].includes(ref.key)&&!value.trim())?original:put(value);}
    if(key==='name')return put(friend.display_name||'');
    if(key==='uid')return put(friend.user_id||'');
    if(key==='friend_id')return put(friend.id);
    if(key==='ref')return put(friend.ref_code||'');
    if(key==='account.name')return extra?.accountName==null?original:put(extra.accountName);
    if(key==='liff_id')return extra?.liffId?put(extra.liffId):original;
    if(key.startsWith('metadata.')) {
      const value=meta[key.slice(9)];return value==null?'':put(Array.isArray(value)?value.join(', '):String(value));
    }
    if(/^field\.[a-z][a-z0-9_]*$/.test(key))return put(fields[key.slice(6)]??'');
    if(/^var\.[a-z][a-z0-9_]*$/.test(key))return put(commonVarValueAt(vars,key.slice(4),source,offset,extra?.property)??'');
    if(key.startsWith('answer:'))return extra?.answers&&Object.hasOwn(extra.answers,key)?put(extra.answers[key]):original;
    if(key.startsWith('reservation.'))return extra?.reservationVars&&Object.hasOwn(extra.reservationVars,key.slice(12))?put(extra.reservationVars[key.slice(12)]):original;
    if(extra?.reservationAliases&&Object.hasOwn(extra.reservationAliases,key))return put(extra.reservationAliases[key]);
    if(key.startsWith('auth_url:')&&apiOrigin) {
      const params=new URLSearchParams({account:key.slice(9),ref:'cross-link'});if(friend.user_id)params.set('uid',friend.user_id);
      return put(`${apiOrigin}/auth/line?${params.toString()}`);
    }
    return original;
  });
  assertResolvedRecipientMessage(messageType,content,rendered);
  return rendered;
}
