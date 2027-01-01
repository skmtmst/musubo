import { definitionReferences, validateLocalDefinitionReferences } from './interpolation-definition-references.js';
import { assertResolvedRecipientMessage } from './template-message-validation.js';
import { assertRecipientInterpolationPlacement, hasRecipientReference } from './interpolation-placement.js';
import { expandVariables } from './message-interpolation.js';
import { resolveRecipientInterpolationValues, RecipientInterpolationError, type RecipientInterpolationSource } from './recipient-interpolation-context.js';
import { logger } from '@line-crm/shared/server';
import { parseInterpolationDefinitionReference, normalizeStoreInterpolations, isBroadcastAssetKind, listInterpolations, isSupportedInterpolation } from '@line-crm/shared';
import {
  getFriendFieldMap,
  type CommonVarResolutionFailureReason,
} from '@line-crm/db';

import { commonVarValueAt, messagePropertyName } from './common-var-placement.js';
import { commonVarKeysInContent } from './common-var-snapshot.js';
import { resolveMusuboCommonVarsAt } from './google-common-vars.js';

/**
 * 差し込みに使う値をまとめて用意する。
 *
 * 友だち情報欄と共通情報の2つを引く。送信の経路が4か所（シナリオ・
 * 自動応答・フォームの返信・初回配信）あるので、それぞれで2本ずつ
 * クエリを書くと必ずどこかがずれる。
 *
 * 本文に差し込みが1つも書かれていなければ引かない。差し込みを使わない
 * テンプレートの送信で、毎回2クエリ増えるのは無駄。
 */
export interface InterpolationExtra {
  fields?: Record<string, string>;
  vars?: Record<string, string>;
  answers?: Record<string,string>;
  reservationVars?: Record<string,string>;
  reservationAliases?: Record<string,string>;
  accountName?:string|null;
  liffId?:string|null;
}

const FIELD_PATTERN = /\{\{\s*(?:(#if_)?field\.|field_ref:)/;

export async function resolveInterpolationExtra(
  db: D1Database,
  friendId: string,
  content: string,
  source: RecipientInterpolationSource = {},
): Promise<InterpolationExtra> {
  const needsFields = FIELD_PATTERN.test(content);
  const recipient = await resolveRecipientInterpolationValues(db,friendId,content,source);
  const commonContent = recipient.commonContent;
  const needsAccount = /\{\{\s*(account\.name|liff_id)\s*\}\}/.test(content);
  const needsVars = commonVarKeysInContent(commonContent).length>0;
  if (!needsFields && !needsVars && !needsAccount && !recipient.answers && !recipient.reservationVars) return {};

  const account = needsVars || needsAccount
    ? await db.prepare(`SELECT line_account_id FROM friends WHERE id = ?`)
      .bind(friendId)
      .first<{ line_account_id: string | null }>()
    : null;

  const varKeys = commonVarKeysInContent(commonContent);
  const [fields, resolution] = await Promise.all([
    needsFields ? getFriendFieldMap(db, friendId) : Promise.resolve(undefined),
    needsVars && account?.line_account_id ? resolveMusuboCommonVarsAt(db,account.line_account_id,varKeys,new Date().toISOString()) : Promise.resolve(undefined),
  ]);
  if(needsVars && (!resolution || !resolution.ok)) throw new RecipientInterpolationError(
    resolution&&!resolution.ok?resolution.failures.map(f=>({token:`var.${f.varKey}`,reason:f.reason})):varKeys.map(key=>({token:`var.${key}`,reason:'missing'})));
  const vars = resolution?.ok?resolution.values:undefined;
  const accountValues = needsAccount && account?.line_account_id
    ? await db.prepare('SELECT name,liff_id FROM line_accounts WHERE id=?').bind(account.line_account_id).first<{name:string;liff_id:string|null}>() : null;
  return { fields, vars:recipient.reservationAliases?{...vars,...recipient.reservationAliases}:vars,
    ...(recipient.answers?{answers:recipient.answers}:{}),...(recipient.reservationVars?{reservationVars:recipient.reservationVars,reservationAliases:recipient.reservationAliases}:{}),
    ...(accountValues?{accountName:accountValues.name,liffId:accountValues.liff_id}:{}) };
}

/*
 * 送信経路の共通情報解決（fail-closed）。
 *
 * resolveInterpolationExtra は画面のプレビューでも解決不能なら止める。
 * 送信では加えて台帳へ記録する——削除済み・未知・期限切れで
 * 代替なしの共通情報が1つでもあれば LINE 送信は0件にし、変数名と理由を
 * 共通情報解決失敗の台帳（common_var_resolution_failures）へ残す。
 * 台帳へ残すのは変数名と理由だけで、顧客本文や値は書かない。
 */
export type CommonVarSourceKind =
  | 'broadcast'
  | 'scenario'
  | 'first_step'
  | 'reminder'
  | 'form_reply'
  | 'auto_reply'
  | 'test_send'
  | 'chat'
  | 'automation'
  | 'friend_direct'
  | 'rich_menu_tap'
  | 'carousel_tap'
  | 'liff'
  | 'notification';

export interface CommonVarSendSource extends RecipientInterpolationSource {
  kind: CommonVarSourceKind;
  id: string;
}

export interface CommonVarResolutionFailure {
  varKey: string;
  reason: CommonVarResolutionFailureReason;
}

export class CommonVarResolutionFailedError extends Error {
  constructor(
    readonly failures: ReadonlyArray<CommonVarResolutionFailure>,
    readonly source: CommonVarSendSource,
    readonly lineAccountId?: string | null,
  ) {
    super(`common_var_unresolved:${failures.map((f) => f.varKey).join(',')}`);
    this.name = 'CommonVarResolutionFailedError';
  }
}

/**
 * アカウントが分かっている送信経路（一斉配信・テスト送信）向けの厳格解決。
 * 失敗時は台帳へ残して CommonVarResolutionFailedError を投げる。
 * 本文に {{var.…}} が無いときは undefined を返し、クエリを増やさない。
 */
export async function resolveSendCommonVars(
  db: D1Database,
  lineAccountId: string | null | undefined,
  content: string,
  source: CommonVarSendSource,
  executionAt = new Date().toISOString(),
): Promise<Record<string, string> | undefined> {
  await validateLocalDefinitionReferences(db,lineAccountId,content);
  const varKeys = commonVarKeysInContent(content);
  if (varKeys.length === 0) return undefined;
  if (!lineAccountId) {
    // 持ち主が分からないまま別アカウントの値で埋めることは絶対にしない。
    // 台帳は line_account_id 必須なので、ここでは送信拒否だけを返す。
    throw new CommonVarResolutionFailedError(
      varKeys.map((varKey) => ({ varKey, reason: 'missing' as const })),
      source,
    );
  }
  const resolved = await resolveMusuboCommonVarsAt(db, lineAccountId, varKeys, executionAt);
  if (!resolved.ok) {
    const now = new Date().toISOString();
    try {
      // retryable=1: 共通情報を直せば同じ送信を重複なく再試行できる失敗。
      // 台帳へ残すのは変数名・送信種別・理由・再試行可否だけで、
      // 顧客本文や共通情報の値は書かない。
      await db.batch(resolved.failures.map((failure) => db.prepare(
        `INSERT OR IGNORE INTO common_var_resolution_failures
           (id, line_account_id, source_kind, source_id, var_key, reason, retryable, execution_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).bind(
        crypto.randomUUID(), lineAccountId, source.kind, source.id,
        failure.varKey, failure.reason, executionAt, now,
      )));
    } catch (ledgerError) {
      // 台帳の書き込み失敗で送信拒否自体を潰さない。拒否は必ず成立させる。
      logger.error("interpolation_context.resolve_send_common_vars_failed");
    }
    throw new CommonVarResolutionFailedError(resolved.failures, source, lineAccountId);
  }
  return resolved.values;
}

/**
 * 友だち宛の送信経路（シナリオ・リマインド・自動応答・フォーム返信・
 * 初回配信・個別送信）向けの厳格解決。友だち情報欄は従来どおり
 * 未設定を空文字へ落とす（項目未設定はお客様側の入力差なので止めない）。
 */
export async function resolveSendInterpolationExtra(
  db: D1Database,
  friendId: string,
  content: string,
  source: CommonVarSendSource,
  executionAt?: string,
): Promise<InterpolationExtra> {
  const recipient = await resolveRecipientInterpolationValues(db,friendId,content,source,executionAt);
  const needsFields = FIELD_PATTERN.test(content);
  const varKeys = commonVarKeysInContent(recipient.commonContent);
  const needsAccount = /\{\{\s*(account\.name|liff_id)\s*\}\}/.test(content);
  if (!needsFields && varKeys.length === 0 && !needsAccount && !recipient.answers && !recipient.reservationVars) return {};
  const account = varKeys.length > 0 || needsAccount || definitionReferences(content).length>0
    ? await db.prepare('SELECT line_account_id FROM friends WHERE id = ?').bind(friendId).first<{ line_account_id: string | null }>() : null;
  const [fields, vars] = await Promise.all([
    needsFields ? getFriendFieldMap(db, friendId) : Promise.resolve(undefined),
    resolveSendCommonVars(db, account?.line_account_id, recipient.commonContent, source, executionAt),
  ]);
  const accountValues = needsAccount && account?.line_account_id
    ? await db.prepare('SELECT name,liff_id FROM line_accounts WHERE id=?').bind(account.line_account_id).first<{name:string;liff_id:string|null}>() : null;
  return {fields,vars:recipient.reservationAliases?{...vars,...recipient.reservationAliases}:vars,
    ...(recipient.answers?{answers:recipient.answers}:{}),...(recipient.reservationVars?{reservationVars:recipient.reservationVars,reservationAliases:recipient.reservationAliases}:{}),
    ...(accountValues?{accountName:accountValues.name,liffId:accountValues.liff_id}:{})};
}

/** 本文が友だち情報欄の差し込みを使うか。 */
export function contentNeedsFriendFields(content: string): boolean {
  return FIELD_PATTERN.test(content);
}

// 判別は送信側が指定する種別を使う。JSONらしいplain textを推測で変換しない。
const STRUCTURED_MESSAGE_TYPES = new Set(['flex', 'carousel', 'location', 'image', 'video', 'audio', 'sticker', 'imagemap']);
function isStructuredMessageType(messageType: string): boolean {
  return STRUCTURED_MESSAGE_TYPES.has(messageType) || isBroadcastAssetKind(messageType);
}

function mapStringValues(value: unknown, visit: (text: string, property: string) => string, property = ''): unknown {
  if (typeof value === 'string') return visit(value, property);
  if (Array.isArray(value)) return value.map((item) => mapStringValues(item, visit, property));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStringValues(item, visit, messagePropertyName(value, key))]));
  }
  return value;
}

function commonVarContentValues(content: string, messageType: string | undefined): string {
  if (!isStructuredMessageType(messageType ?? 'text')) return content;
  const values: string[] = [];
  mapStringValues(JSON.parse(content), (text) => { values.push(text); return text; });
  return values.join('\n');
}

/** 解決済みの共通情報を本文へ流し込む。描画側と同じ空白許容の表記で拾う。 */
export function substituteCommonVars(
  content: string,
  vars: Record<string, string>,
  messageType = 'text',
): string {
  const substitute = (text: string, property = '') => normalizeStoreInterpolations(text).replace(
    /\{\{\s*(?:var\.([a-z][a-z0-9_]*)|var_ref:[A-Za-z0-9_-]+:[1-9][0-9]*:([a-z][a-z0-9_]*))\s*\}\}/g,
    (_match, key: string, refKey: string, offset: number, source: string) => commonVarValueAt(vars, key ?? refKey, source, offset, property)!,
  );
  if (!isStructuredMessageType(messageType)) return substitute(content);
  return JSON.stringify(mapStringValues(JSON.parse(content), substitute));
}

/**
 * 差し込み描画の仕組みを持たない送信経路（オートメーション・イベント連携・
 * リッチメニュー・フォーム演出・カルーセル・LIFF・友だち詳細からの直接送信）
 * 向けの厳格展開。
 *
 * これらの経路はテンプレート本文をそのまま LINE へ送るので、{{var.*}} を
 * 含む本文は「未解決なら止める（fail-closed）・解決できたら値へ置き換える」
 * のどちらかでなければならない。生の差し込み名をそのまま届けない。
 * {{var.*}} を含まなければクエリを増やさずそのまま返す。
 */
export async function expandSendCommonVars(
  db: D1Database,
  content: string,
  source: CommonVarSendSource,
  target: { lineAccountId?: string | null; friendId?: string; messageType?: string },
  executionAt?: string,
): Promise<string> {
  const messageType=target.messageType??'text';
  const contentValues = commonVarContentValues(content, messageType);
  const names=listInterpolations(contentValues);
  const supported=names.filter(isSupportedInterpolation);
  const onlyCommon=supported.length>0&&supported.every(name=>/^var\.[a-z][a-z0-9_]*$/.test(name)||parseInterpolationDefinitionReference(name)?.kind==='common_var')&&!hasRecipientReference(content);
  assertRecipientInterpolationPlacement(content,messageType);
  if(onlyCommon) {
    let accountId=target.lineAccountId;
    if(!accountId&&target.friendId)accountId=(await db.prepare('SELECT line_account_id FROM friends WHERE id = ?').bind(target.friendId).first<{line_account_id:string|null}>())?.line_account_id;
    const vars=await resolveSendCommonVars(db,accountId,contentValues,source,executionAt);
    const rendered=substituteCommonVars(content,vars??{},messageType);
    assertResolvedRecipientMessage(messageType,content,rendered);
    return rendered;
  }
  const render=(friend:Parameters<typeof expandVariables>[1],extra:InterpolationExtra)=>{
    const missing=names.filter(name=>name==='liff_id'?!extra.liffId:name==='account.name'?extra.accountName==null:false);
    if(missing.length)throw new RecipientInterpolationError(missing.map(token=>({token,reason:'context_required'})));
    const context={...extra,deliveredAt:executionAt?new Date(executionAt):undefined};
    if(!isStructuredMessageType(messageType))return expandVariables(content,friend,undefined,messageType,context);
    assertRecipientInterpolationPlacement(content,messageType);
    const rendered=JSON.stringify(mapStringValues(JSON.parse(content),(value,property)=>expandVariables(value,friend,undefined,'text',{...context,property})));
    assertResolvedRecipientMessage(messageType,content,rendered);
    return rendered;
  };
  const identityRequired=[...new Set([...names.filter(name=>name==='name'||name.startsWith('field.')||parseInterpolationDefinitionReference(name)?.kind==='friend_field'),...listInterpolations(content).filter(name=>name.startsWith('answer:')||name.startsWith('reservation.'))])];
  if(target.friendId&&(supported.length||hasRecipientReference(content))) {
    const friend=await db.prepare('SELECT id,display_name,line_platform_user_id AS user_id,metadata,ref_code FROM friends WHERE id=? AND (? IS NULL OR line_account_id=?)')
      .bind(target.friendId,target.lineAccountId??null,target.lineAccountId??null).first<{id:string;display_name:string|null;user_id:string|null;metadata:string|null;ref_code:string|null}>();
    if(!friend)throw new RecipientInterpolationError((identityRequired.length?identityRequired:supported).map(token=>({token,reason:'account_changed'})));
    const extra=await resolveSendInterpolationExtra(db,friend.id,contentValues,source,executionAt);
    return render(friend,extra);
  }
  if(identityRequired.length||hasRecipientReference(content))throw new RecipientInterpolationError(identityRequired.map(token=>({token,reason:'identity_required'})));
  if(!supported.length)return content;
  const vars=await resolveSendCommonVars(db,target.lineAccountId,contentValues,source,executionAt);
  const account=target.lineAccountId&&names.some(name=>name==='account.name'||name==='liff_id')
    ?await db.prepare('SELECT name,liff_id FROM line_accounts WHERE id=?').bind(target.lineAccountId).first<{name:string;liff_id:string|null}>():null;
  return render({id:'',display_name:null,user_id:null},{vars,accountName:account?.name,liffId:account?.liff_id});

}

/**
 * 本文に書かれている差し込み名のうち、どこにも定義が無いものを拾う。
 *
 * 保存は止めない。テンプレートを先に書いて項目を後から足す、という
 * 順序は普通にあるので、そこで保存できないと作業が進まない。
 * 画面には注意として出す。
 */
export function findUnknownPlaceholders(
  content: string,
  known: { fields: Set<string>; vars: Set<string> },
): string[] {
  const unknown = new Set<string>();
  for (const match of content.matchAll(/\{\{(?:#if_)?field\.([a-z][a-z0-9_]*)\}\}/g)) {
    if (!known.fields.has(match[1])) unknown.add(`field.${match[1]}`);
  }
  for (const match of content.matchAll(/\{\{var\.([a-z][a-z0-9_]*)\}\}/g)) {
    if (!known.vars.has(match[1])) unknown.add(`var.${match[1]}`);
  }
  return [...unknown];
}
