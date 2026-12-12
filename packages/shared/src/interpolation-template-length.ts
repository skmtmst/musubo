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
