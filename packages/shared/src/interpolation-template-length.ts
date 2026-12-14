import { INTERPOLATION_RE, isSupportedInterpolation } from './interpolation.js';
import { parseFormAnswerInterpolation, isRecipientReservationInterpolation } from './interpolation-catalog.js';

/** 保存する参照コードの長さと、相手に届く文字数を混同しない。札は1文字として数える。 */
export function maskInterpolationTokensForValidation(value:string):string {
  return value.replace(INTERPOLATION_RE,(original,name:string)=>
    isSupportedInterpolation(name.trim())||parseFormAnswerInterpolation(name.trim())||isRecipientReservationInterpolation(name.trim())?'x':original);
}
export function countInterpolationTemplateCharacters(value:string):number {
  return [...maskInterpolationTokensForValidation(value)].length;
}

/** JSONの検査コピーだけを作る。識別子・URL・押下データは置き換えない。 */
export function maskInterpolationTextPropertiesForValidation(value:unknown,property=''):unknown {
  const properties=new Set(['text','title','label','altText','description','actionLabel','actionText','instructions']);
  if(typeof value==='string')return properties.has(property)?maskInterpolationTokensForValidation(value):value;
  if(Array.isArray(value))return value.map(item=>maskInterpolationTextPropertiesForValidation(item,property));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,maskInterpolationTextPropertiesForValidation(item,key)]));
  return value;
}
