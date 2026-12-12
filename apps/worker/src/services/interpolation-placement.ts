import { RecipientInterpolationError } from '../lib/recipient-interpolation-error.js';
import { parseInterpolationDefinitionReference, isBroadcastAssetKind, listInterpolations } from '@line-crm/shared';

const STRUCTURED_TYPES=new Set(['flex','carousel','location','image','video','audio','sticker','imagemap']);
const TEXT_PROPERTIES=new Set(['text','title','label','altText']);
export function isInterpolationStructuredMessage(messageType:string|undefined):boolean {
  return STRUCTURED_TYPES.has(messageType??'')||isBroadcastAssetKind(messageType??'');
}
export function hasRecipientReference(text:string):boolean {
  return listInterpolations(text).some(name=>name.startsWith('answer:')||name.startsWith('reservation.')||parseInterpolationDefinitionReference(name)?.kind==='friend_field');
}
const hasGuardedReference=(text:string)=>hasRecipientReference(text)||listInterpolations(text).some(name=>parseInterpolationDefinitionReference(name)!==null);
/** 新しい個人参照をJSONの構造・postback・URIへ流さない。旧いURL契約は保持する。 */
export function assertRecipientInterpolationPlacement(content:string,messageType:string|undefined):void {
  if(!hasGuardedReference(content)||!isInterpolationStructuredMessage(messageType))return;
  const allowed=new Set(TEXT_PROPERTIES);
  if(isBroadcastAssetKind(messageType))for(const key of ['description','actionLabel','actionText','instructions'])allowed.add(key);
  const failures=listInterpolations(content).filter(name=>name.startsWith('answer:')||name.startsWith('reservation.')||parseInterpolationDefinitionReference(name)!==null);
  const stop=():never=>{throw new RecipientInterpolationError(failures.map(token=>({token,reason:'unsupported_property'})));};
  const visit=(value:unknown,property=''):void=>{
    if(typeof value==='string') {
      if(hasGuardedReference(value)&&!allowed.has(property))stop();
    } else if(Array.isArray(value)) for(const item of value)visit(item,property);
    else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)) {
      if(hasGuardedReference(key))stop();
      visit(item,messageType==='rich_message'&&key==='value'&&(value as Record<string,unknown>).actionType==='message'?'text':key);
    }
  };
  let parsed:unknown;try{parsed=JSON.parse(content);}catch{throw new RecipientInterpolationError(failures.map(token=>({token,reason:'message_invalid'})));}
  visit(parsed);
}

/** 検査用の写しだけを作る。保存する本文や参照IDは書き換えない。 */
export function maskMessageTextPropertiesForValidation(value:unknown,mask:(text:string)=>string,property=''):unknown {
  if(typeof value==='string')return TEXT_PROPERTIES.has(property)?mask(value):value;
  if(Array.isArray(value))return value.map(item=>maskMessageTextPropertiesForValidation(item,mask,property));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,maskMessageTextPropertiesForValidation(item,mask,key)]));
  return value;
}

/** 展開後の文字を再走査せず、元の札に対応する値があることを確かめる。 */
export function assertRecipientReferencesResolved(content:string,values:{answers?:Record<string,string>;reservationVars?:Record<string,string>}):void {
  const missing=listInterpolations(content).filter(token=>
    token.startsWith('answer:') ? !values.answers||!Object.hasOwn(values.answers,token) :
    token.startsWith('reservation.') ? !values.reservationVars||!Object.hasOwn(values.reservationVars,token.slice(12)) : false);
  if(missing.length)throw new RecipientInterpolationError(missing.map(token=>({token,reason:'context_required'})));
}
