import { assertRecipientInterpolationPlacement, assertRecipientReferencesResolved } from './interpolation-placement.js';
import { commonVarValueAt, messagePropertyName } from './common-var-placement.js';
import { assertResolvedRecipientMessage } from './template-message-validation.js';
/*
 * 一斉配信の本文の差し込みを置き換える。
 *
 * LINE 側の textV2.substitution はメンションと絵文字しか置き換えられない
 * ので、送る前にこちらで置き換えてから渡す。
 *
 * どの差し込みを置き換えられるか・どれが相手ごとに変わるかは
 * `@line-crm/shared` に置いてある。画面と同じものを見ないと、
 * 画面では入れられるのに配信時刻になって初めて弾かれる、という壊れ方をする。
 */
import {
  parseInterpolationDefinitionReference,
  normalizeStoreInterpolations,
  findUnsupportedInterpolations,
  listInterpolations,
  needsPerRecipientDelivery,
} from '@line-crm/shared';
import { expandDateVariables } from './interpolation-date.js';

export function getBroadcastVariables(content: string): string[] {
  return listInterpolations(content);
}

export function getUnsupportedBroadcastVariables(content: string): string[] {
  return findUnsupportedInterpolations(content);
}

/** 1人ずつ送らないといけないか（相手ごとに変わる差し込みがあるか）。 */
export function hasRecipientVariables(content: string): boolean {
  return needsPerRecipientDelivery(content);
}

export interface BroadcastRenderContext {
  accountName?: string | null;
  liffId?: string | null;
  displayName?: string | null;
  /** 友だち情報欄。field_key => 値 */
  fields?: Record<string, string>;
  /** 共通情報。var_key => 値 */
  vars?: Record<string, string>;
  /** 予約専用の記法。共通情報の同名キーを上書きしない。 */
  reservationVars?: Record<string, string>;
  answers?:Record<string,string>;
  /** 未解決欄のある見本だけは、解決できた欄の表示を優先する。送信では指定しない。 */
  incompletePreview?:boolean;
  /** 一斉配信の既存の最大5通への分割はmessage-set側が検査する。 */
  allowTextSplit?:boolean;
  /** 配信日の起点。省略したら「いま」。 */
  deliveredAt?: Date;
}

export function renderMessageContent(
  content: string,
  liffIdOrContext: string | null | BroadcastRenderContext,
  property = '',
): string {
  const context: BroadcastRenderContext = typeof liffIdOrContext === 'object'
    ? liffIdOrContext ?? {}
    : { liffId: liffIdOrContext };

  /*
   * 日付を先に置き換える。
   *
   * 後にすると、友だち情報欄に入っていた値が偶然 `{{date}}` の形をして
   * いた場合に二重に置き換わる。利用者の入力値は差し込みとして再解釈しない。
   */
  let result = expandDateVariables(normalizeStoreInterpolations(content), context.deliveredAt ?? new Date());

  // 差し込み値を再び差し込みとして扱わない。店名・共通情報の文字はそのまま届ける。
  result = result.replace(/\{\{\s*(liff_id|name|account\.name|field\.[a-z][a-z0-9_]*|(?:var|reservation)\.[a-z][a-z0-9_]*|answer:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+|(?:field_ref|var_ref):[A-Za-z0-9_-]+:[1-9][0-9]*:[a-z][a-z0-9_]*)\s*\}\}/g, (original,key:string,offset:number,source:string)=>{
    const commonVar=(varKey:string)=>context.vars&&commonVarValueAt(context.vars,varKey,source,offset,property);
    const ref=parseInterpolationDefinitionReference(key);
    if(ref){if(ref.kind==='friend_field')return context.fields?.[ref.key]??'';const value=commonVar(ref.key);return ['store_phone','reservation_url'].includes(ref.key)&&!value?.trim()?original:value??original;}
    if(key==='liff_id')return context.liffId||original;
    if(key==='name')return context.displayName||original;
    if(key==='account.name')return context.accountName??original;
    if(key.startsWith('field.'))return context.fields?context.fields[key.slice(6)]??'':original;
    if(key.startsWith('answer:'))return context.answers?.[key]??original;
    if(key.startsWith('reservation.'))return context.reservationVars?.[key.slice(12)]??original;
    const value=commonVar(key.slice(4));
    if(context.incompletePreview&&value===undefined)return original;
    if(['var.store_phone','var.reservation_url'].includes(key)&&!value?.trim())return original;
    return context.vars?value??'':original;
  });

  return result;
}

function renderJsonValue(value: unknown, context: BroadcastRenderContext, property = ''): unknown {
  if (typeof value === 'string') return renderMessageContent(value, context, property);
  if (Array.isArray(value)) return value.map((item) => renderJsonValue(item, context, property));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        return [key,renderJsonValue(item, context, messagePropertyName(value, key))];
      }),
    );
  }
  return value;
}

/** Flex は解析した文字列値を置換して再直列化し、引用符・バックスラッシュ・改行で JSON を壊さない。通常の文は指定した変数以外を変えない。 */
export function renderBroadcastMessageContent(
  messageType: string,
  content: string,
  context: BroadcastRenderContext,
): string {
  assertRecipientInterpolationPlacement(content,messageType);
  if(!context.incompletePreview)assertRecipientReferencesResolved(content,context);
  if (['flex','imagemap','rich_message','coupon','card_message','research'].includes(messageType)) {
    const parsed = JSON.parse(content) as unknown;
    const rendered=JSON.stringify(renderJsonValue(parsed, context));
    if(!context.incompletePreview)assertResolvedRecipientMessage(messageType,content,rendered);return rendered;
  }
  // カルーセルも中身は JSON。名前の " で壊れて文字のまま届かないよう、同じく
  // 値ごとに置き換える。読めない中身は今までどおり文字として置き換える。
  if (messageType === 'carousel') {
    let parsed: unknown;
    try { parsed = JSON.parse(content); } catch { return renderMessageContent(content, context); }
    const rendered=JSON.stringify(renderJsonValue(parsed, context));
    if(!context.incompletePreview)assertResolvedRecipientMessage(messageType,content,rendered);return rendered;
  }
  const rendered=renderMessageContent(content, context);
  if(!context.incompletePreview&&!(messageType==='text'&&context.allowTextSplit))assertResolvedRecipientMessage(messageType,content,rendered);return rendered;
}

export function assertNoUnresolvedBroadcastVariables(content: string): void {
  const unresolved = getBroadcastVariables(content);
  if (unresolved.length > 0) {
    throw new Error(`Unresolved broadcast variables: ${unresolved.map((v) => `{{${v}}}`).join(', ')}`);
  }
}
