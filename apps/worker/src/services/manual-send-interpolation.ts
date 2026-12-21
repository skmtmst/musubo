import { resolveRecipientInterpolationValues, RecipientInterpolationError } from './recipient-interpolation-context.js';
import { parseInterpolationDefinitionReference, isRecipientReservationInterpolation, parseFormAnswerInterpolation, findUnsupportedInterpolations, listInterpolations, normalizeStoreInterpolations } from '@line-crm/shared';
import {
  renderBroadcastMessageContent,
  type BroadcastRenderContext,
} from './render-message.js';
import { getFriendFieldMap, getLineAccountById } from '@line-crm/db';
import {
  resolveSendCommonVars,
  CommonVarResolutionFailedError,
  contentNeedsFriendFields,
  type CommonVarSendSource,
} from './interpolation-context.js';
import { commonVarKeysInContent } from './common-var-snapshot.js';
import { resolveMusuboCommonVarsAt } from './google-common-vars.js';

/*
 * 1対1トーク(手動返信・送信予約・プレビュー)の差し込み解決。
 *
 * 受信箱ではテンプレートの `{{name}}` がそのままLINEへ届いていた。
 * 一斉配信と同じ解決器 `renderBroadcastMessageContent` を使い、
 * 解決しきれなかった `{{…}}` は送信側が構造化して拒否する
 * (LINE呼出0・messages_log書込0)。
 *
 * 解決しない型(image等のJSON)には差し込みを展開しない。JSON本文を
 * 文字列置換すると値に `"` が混ざったときJSONが壊れるため、残った
 * `{{…}}` は未解決として拒否側に回す。
 */

const RENDERABLE_TYPES = new Set(['text', 'flex']);

export interface ChatRenderTarget {
  id: string;
  display_name: string | null;
  line_account_id: string | null;
}

export interface ChatRenderResult {
  /** 解決後の本文。unresolved が空でも送ってよい本文。 */
  content: string;
  /** 解決できなかった差し込み名(重複なし)。空なら全部解決済み。 */
  unresolved: string[];
  failures?:ReadonlyArray<{token:string;reason:string}>;
}

export async function renderChatMessageContent(
  db: D1Database,
  friend: ChatRenderTarget,
  messageType: string,
  content: string,
  liffId?: string | null,
  // 送信経路から呼ぶときは必ず渡す。渡された場合、消えた共通情報は
  // 空文字にせず台帳へ残したうえで未解決として拒否側へ回す。
  source?: CommonVarSendSource,
): Promise<ChatRenderResult> {
  content = normalizeStoreInterpolations(content);
  // 差し込みを含まない本文は読み取りクエリを増やさずそのまま返す。
  if (!content.includes('{{')) {
    return { content, unresolved: [] };
  }

  const context: BroadcastRenderContext = {
    displayName: friend.display_name,
    deliveredAt: new Date(),
  };
  if (/\{\{\s*account\.name\s*\}\}/.test(content) && friend.line_account_id) {
    context.accountName = (await getLineAccountById(db, friend.line_account_id))?.name;
  }
  // liff_id は account 参照が必要なので、本文で使うときだけ呼び出し側から受け取る。
  if (liffId !== undefined) context.liffId = liffId;
  let recipient:Awaited<ReturnType<typeof resolveRecipientInterpolationValues>>={commonContent:content};
  const failures:Array<{token:string;reason:string}>=[];
  try {recipient = await resolveRecipientInterpolationValues(db,friend.id,content,{...source,legacyReservationAliases:true,expectedAccountId:friend.line_account_id});}
  catch(error) {
    if(!(error instanceof RecipientInterpolationError))throw error;
    failures.push(...error.failures);
    const failedTokens=new Set(error.failures.map(f=>f.token));
    recipient.commonContent=content.replace(/\{\{\s*([^{}]+?)\s*\}\}/g,(original,token:string)=>failedTokens.has(token.trim())?'':original);
  }
  context.answers=recipient.answers;
  context.reservationVars=recipient.reservationVars;
  const commonContent=recipient.commonContent;
  const unresolvedOriginal=new Set<string>(failures.map(f=>f.token));

  if (source) {
    // 送信経路: 共通情報は厳格resolverへ任せ、ここでは情報欄だけを引く。
    context.fields = contentNeedsFriendFields(content)
      ? await getFriendFieldMap(db, friend.id)
      : undefined;
    try {
      context.vars = await resolveSendCommonVars(db, friend.line_account_id, commonContent, source);
    } catch (error) {
      if (error instanceof CommonVarResolutionFailedError) {
        // 変数名は定義上の名前なので運用者へ見せてよい。値や本文は含めない。
        for(const failure of error.failures) {
          unresolvedOriginal.add(`var.${failure.varKey}`);
          failures.push({token:`var.${failure.varKey}`,reason:failure.reason});
        }
      } else throw error;
    }
  } else {
    // プレビューも送信時と同じ期限・代替値を使う。未解決の共通情報を
    // 空文字へ変えず残すことで、画面が「入りません」と表示できる。
    const normalized = normalizeStoreInterpolations(commonContent);
    context.fields = contentNeedsFriendFields(content) ? await getFriendFieldMap(db,friend.id) : undefined;
    const keys = commonVarKeysInContent(normalized);
    if (keys.length) {
      const vars:Record<string,string> = {};
      for(const key of keys)unresolvedOriginal.add(`var.${key}`);
      if (friend.line_account_id) {
        const at = new Date().toISOString();
        let remaining = keys;
        while (remaining.length) {
          const result = await resolveMusuboCommonVarsAt(db, friend.line_account_id, remaining, at);
          if (result.ok) {
            Object.assign(vars, result.values);
            for(const key of Object.keys(result.values))unresolvedOriginal.delete(`var.${key}`);
            break;
          }
          // 未解決だけを除き、有効な値は表示する。必ず件数を減らして終了する。
          const failures = new Set(result.failures.map(item => item.varKey));
          for(const key of failures)unresolvedOriginal.add(`var.${key}`);
          const next = remaining.filter(key => !failures.has(key));
          if (next.length === remaining.length) break;
          remaining = next;
        }
      }
      context.vars = vars;
    }
  }

  if(recipient.reservationAliases)context.vars={...context.vars,...recipient.reservationAliases};

  context.incompletePreview=!source&&unresolvedOriginal.size>0;
  let rendered = content;
  if (RENDERABLE_TYPES.has(messageType)&&(!source||unresolvedOriginal.size===0)) {
    try {
      rendered = renderBroadcastMessageContent(messageType, content, context);
    } catch (error) {
      if(error instanceof RecipientInterpolationError)return {content,unresolved:error.failures.map(f=>f.token),failures:error.failures};
      // flex の壊れたJSONは route 側の既存400に任せる。ここで握ると
      // 未解決差し込みの拒否(400)より先に500が出るので変えない。
      return {content,unresolved:listInterpolations(content),failures:listInterpolations(content).map(token=>({token,reason:'message_or_property_invalid'}))};
    }
  }
  if(!RENDERABLE_TYPES.has(messageType))return {content,unresolved:listInterpolations(content)};
  for(const name of listInterpolations(content)) {
    let resolved=false;
    const ref=parseInterpolationDefinitionReference(name);
    if(ref)resolved=ref.kind==='friend_field'?context.fields!==undefined:!!context.vars&&Object.hasOwn(context.vars,ref.key)&&!unresolvedOriginal.has(`var.${ref.key}`)&&(!['store_phone','reservation_url'].includes(ref.key)||!!context.vars[ref.key]?.trim());
    else if(name==='name')resolved=!!context.displayName;
    else if(name==='account.name')resolved=context.accountName!=null;
    else if(name==='liff_id')resolved=!!context.liffId;
    else if(/^field\.[a-z][a-z0-9_]*$/.test(name))resolved=context.fields!==undefined;
    else if(/^var\.[a-z][a-z0-9_]*$/.test(name))resolved=context.vars!==undefined&&Object.hasOwn(context.vars,name.slice(4))&&!unresolvedOriginal.has(name)&&(!['var.store_phone','var.reservation_url'].includes(name)||!!context.vars[name.slice(4)]?.trim());
    else if(name.startsWith('answer:'))resolved=!!context.answers&&Object.hasOwn(context.answers,name);
    else if(name.startsWith('reservation.'))resolved=!!context.reservationVars&&Object.hasOwn(context.reservationVars,name.slice(12));
    else if(name.startsWith('date')||name.startsWith('days_until:'))resolved=renderBroadcastMessageContent('text',`{{${name}}}`,context)!==`{{${name}}}`;
    if(!resolved)unresolvedOriginal.add(name);
  }
  for(const ref of listInterpolations(content).map(parseInterpolationDefinitionReference).filter(ref=>ref?.kind==='common_var'))if(ref&&!listInterpolations(content).includes(`var.${ref.key}`))unresolvedOriginal.delete(`var.${ref.key}`);
  return {content:rendered,unresolved:[...unresolvedOriginal],...(failures.length?{failures}:{})};
}

/** 拒否時に返す構造化応答。route と dispatcher で文言を揃える。 */
export function unresolvedVariablesPayload(unresolved: string[],failures?:ReadonlyArray<{token:string;reason:string}>): {
  error: string;
  code: 'UNRESOLVED_TEMPLATE_VARIABLES';
  data: { variables: string[]; failures?:ReadonlyArray<{token:string;reason:string}> };
} {
  return {
    error: `差し込みを解決できません: ${unresolved.map((v) => `{{${v}}}`).join(', ')}`,
    code: 'UNRESOLVED_TEMPLATE_VARIABLES',
    data: { variables: unresolved,...(failures?{failures}:{}) },
  };
}

/** 1対1の保存許可。未接続の一斉配信の共有許可はここでは広げない。 */
export function findUnsupportedChatInterpolations(content:string):string[] {
  return findUnsupportedInterpolations(content).filter(name=>!parseFormAnswerInterpolation(name)&&!(name.startsWith('reservation.')&&isRecipientReservationInterpolation(name)));
}
