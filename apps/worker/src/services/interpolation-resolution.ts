import {parseInterpolationDefinitionReference,listInterpolations,parseFormAnswerInterpolation,isRecipientReservationInterpolation} from '@line-crm/shared';
import {renderMessageContent,type BroadcastRenderContext} from './render-message.js';

/** 実値を再走査せず、元の札と解決文脈だけで未解決を判定する。 */
export function unresolvedInterpolationNames(content:string,context:BroadcastRenderContext):string[] {
  return listInterpolations(content).filter(name=>{
    const ref=parseInterpolationDefinitionReference(name);
    if(ref)return ref.kind==='friend_field'?context.fields===undefined:!context.vars||!Object.hasOwn(context.vars,ref.key)||typeof context.vars[ref.key]!=='string'||(['store_phone','reservation_url'].includes(ref.key)&&!context.vars[ref.key].trim());
    if(name==='name')return !context.displayName;
    if(name==='account.name')return context.accountName==null;
    if(name==='liff_id')return !context.liffId;
    if(/^field\.[a-z][a-z0-9_]*$/.test(name))return context.fields===undefined;
    if(/^var\.[a-z][a-z0-9_]*$/.test(name)) {
      const key=name.slice(4);
      return !context.vars||!Object.hasOwn(context.vars,key)||typeof context.vars[key]!=='string'
        ||(['store_phone','reservation_url'].includes(key)&&!context.vars[key].trim());
    }
    if(parseFormAnswerInterpolation(name))return !context.answers||!Object.hasOwn(context.answers,name);
    if(name.startsWith('reservation.')&&isRecipientReservationInterpolation(name))return !context.reservationVars||!Object.hasOwn(context.reservationVars,name.slice(12));
    if(name.startsWith('date')||name.startsWith('days_until:'))return renderMessageContent(`{{${name}}}`,context)===`{{${name}}}`;
    return true;
  });
}

// 描画結果の値や状態をJSONへ混ぜず、その呼出内だけで元の札との照合を保つ。
const renderingState=new WeakMap<object,readonly string[]>();
export function rememberInterpolationResolution<T extends object>(part:T,source:string,context:BroadcastRenderContext):T {
  renderingState.set(part,unresolvedInterpolationNames(source,context));
  return part;
}
export function rememberedInterpolationFailures(part:object):readonly string[]|undefined {
  return renderingState.get(part);
}
