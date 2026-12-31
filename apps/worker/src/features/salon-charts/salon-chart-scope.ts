import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Context } from 'hono';
import { inputError, validatedInputBody } from '../../lib/input-errors.js';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { canAccessAllLineAccounts } from '../../services/account-access.js';
import type { Env } from '../../worker-env.js';

export const SALON_ACCOUNT_SPEC_KEYS = [
  'accountId',
  'lineAccountId',
  'targetAccountId',
  'noteAccountId',
  'chartAccountId',
  'photoAccountId',
  'fromAccountId',
  'toAccountId',
  'storeId',
  'storeAccountId',
  'account_id',
  'line_account_id',
  'target_account_id',
  'note_account_id',
  'chart_account_id',
  'photo_account_id',
  'from_account_id',
  'to_account_id',
  'store_id',
  'store_account_id',
  'account',
] as const;

const SALON_ACCOUNT_KEY_LOWER_TO_CANONICAL = new Map<string, string>(
  SALON_ACCOUNT_SPEC_KEYS.map((key) => [key.toLowerCase(), key]),
);

export interface ResolvedSalonFriendScope {
  friendId: string;
  currentAccountId: string;
  currentAccountName: string;
  tenantId: string;
}

export interface ParsedSalonScopeBody {
  body: Record<string, unknown>;
  rawJsonText: string | null;
}

interface CollectedAccountSpecs {
  ids: string[];
  hasDuplicate: boolean;
  hasInvalidFormat: boolean;
}

function skipJsonWhitespace(text: string, start: number): number {
  let idx = start;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      idx += 1;
    } else {
      break;
    }
  }
  return idx;
}

function readJsonStringEnd(text: string, openQuoteIdx: number): number {
  let idx = openQuoteIdx + 1;
  while (idx < text.length) {
    const ch = text.charCodeAt(idx);
    if (ch === 0x5c) {
      idx += 2;
      continue;
    }
    if (ch === 0x22) {
      return idx + 1;
    }
    idx += 1;
  }
  return -1;
}

function skipJsonValue(text: string, start: number): number {
  const idx = skipJsonWhitespace(text, start);
  if (idx >= text.length) return idx;
  const first = text.charCodeAt(idx);
  if (first === 0x22) {
    const end = readJsonStringEnd(text, idx);
    return end === -1 ? text.length : end;
  }
  if (first === 0x7b || first === 0x5b) {
    let depth = 0;
    let pos = idx;
    while (pos < text.length) {
      const ch = text.charCodeAt(pos);
      if (ch === 0x22) {
        const strEnd = readJsonStringEnd(text, pos);
        if (strEnd === -1) return text.length;
        pos = strEnd;
        continue;
      }
      if (ch === 0x7b || ch === 0x5b) {
        depth += 1;
      } else if (ch === 0x7d || ch === 0x5d) {
        depth -= 1;
        if (depth === 0) return pos + 1;
      }
      pos += 1;
    }
    return text.length;
  }
  let pos = idx;
  while (pos < text.length) {
    const ch = text.charCodeAt(pos);
    if (ch === 0x2c || ch === 0x7d || ch === 0x5d || ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      break;
    }
    pos += 1;
  }
  return pos;
}

/**
 * 生の JSON 文字列のトップレベルを走査し、JSON.parse では後勝ちで消えてしまう
 * 同一プロパティ名の重複指定や別名指定もすべて収集する。
 */
function collectAccountSpecsFromRawJson(rawJsonText: string): {
  parsedTopLevel: boolean;
  ids: string[];
  keyCount: number;
  hasSameKeyDuplicate: boolean;
  hasInvalidFormat: boolean;
} {
  const ids: string[] = [];
  const seenCanonicalKeys = new Set<string>();
  let keyCount = 0;
  let hasSameKeyDuplicate = false;
  let hasInvalidFormat = false;

  let pos = skipJsonWhitespace(rawJsonText, 0);
  if (pos >= rawJsonText.length || rawJsonText.charCodeAt(pos) !== 0x7b) {
    return { parsedTopLevel: false, ids, keyCount: 0, hasSameKeyDuplicate: false, hasInvalidFormat: false };
  }
  pos = skipJsonWhitespace(rawJsonText, pos + 1);
  if (pos < rawJsonText.length && rawJsonText.charCodeAt(pos) === 0x7d) {
    return { parsedTopLevel: true, ids, keyCount: 0, hasSameKeyDuplicate: false, hasInvalidFormat: false };
  }

  while (pos < rawJsonText.length) {
    pos = skipJsonWhitespace(rawJsonText, pos);
    if (pos >= rawJsonText.length || rawJsonText.charCodeAt(pos) !== 0x22) {
      return { parsedTopLevel: false, ids, keyCount, hasSameKeyDuplicate, hasInvalidFormat };
    }
    const keyEnd = readJsonStringEnd(rawJsonText, pos);
    if (keyEnd === -1) {
      return { parsedTopLevel: false, ids, keyCount, hasSameKeyDuplicate, hasInvalidFormat };
    }
    let keyName: string;
    try {
      keyName = JSON.parse(rawJsonText.slice(pos, keyEnd)) as string;
    } catch {
      return { parsedTopLevel: false, ids, keyCount, hasSameKeyDuplicate, hasInvalidFormat };
    }
    pos = skipJsonWhitespace(rawJsonText, keyEnd);
    if (pos >= rawJsonText.length || rawJsonText.charCodeAt(pos) !== 0x3a) {
      return { parsedTopLevel: false, ids, keyCount, hasSameKeyDuplicate, hasInvalidFormat };
    }
    const valStart = skipJsonWhitespace(rawJsonText, pos + 1);
    const valEnd = skipJsonValue(rawJsonText, valStart);
    const rawValueSlice = rawJsonText.slice(valStart, valEnd).trim();

    const canonical = SALON_ACCOUNT_KEY_LOWER_TO_CANONICAL.get(keyName.toLowerCase());
    if (canonical) {
      if (seenCanonicalKeys.has(canonical)) {
        hasSameKeyDuplicate = true;
      }
      seenCanonicalKeys.add(canonical);
      if (rawValueSlice !== 'null') {
        keyCount += 1;
        if (rawValueSlice.startsWith('"')) {
          try {
            const decoded = JSON.parse(rawValueSlice) as unknown;
            if (typeof decoded === 'string') {
              const trimmed = decoded.trim();
              if (!trimmed) {
                hasInvalidFormat = true;
              } else {
                ids.push(trimmed);
              }
            } else {
              hasInvalidFormat = true;
            }
          } catch {
            hasInvalidFormat = true;
          }
        } else {
          hasInvalidFormat = true;
        }
      }
    }

    pos = skipJsonWhitespace(rawJsonText, valEnd);
    if (pos >= rawJsonText.length) break;
    const sep = rawJsonText.charCodeAt(pos);
    if (sep === 0x2c) {
      pos += 1;
      continue;
    }
    if (sep === 0x7d) {
      break;
    }
    return { parsedTopLevel: false, ids, keyCount, hasSameKeyDuplicate, hasInvalidFormat };
  }

  return { parsedTopLevel: true, ids, keyCount, hasSameKeyDuplicate, hasInvalidFormat };
}

/**
 * クエリ・X-Line-Account-Id ヘッダ・JSON 本文（生テキストを含む）から
 * 店舗の指定になり得るすべての別名と重複を漏らさず収集する。
 */
export function collectRequestedSalonAccountSpecs(
  c: Context<Env>,
  options: {
    body?: Record<string, unknown> | null;
    rawJsonText?: string | null;
  } = {},
): CollectedAccountSpecs {
  const ids: string[] = [];
  let hasDuplicate = false;
  let hasInvalidFormat = false;

  const searchParams = new URL(c.req.url).searchParams;
  const seenQueryKeys = new Set<string>();
  for (const [rawKey, rawVal] of searchParams.entries()) {
    const canonical = SALON_ACCOUNT_KEY_LOWER_TO_CANONICAL.get(rawKey.toLowerCase());
    if (!canonical) continue;
    if (seenQueryKeys.has(canonical)) {
      hasDuplicate = true;
    }
    seenQueryKeys.add(canonical);
    const trimmed = rawVal.trim();
    if (!trimmed) {
      hasInvalidFormat = true;
    } else {
      ids.push(trimmed);
    }
  }

  const rawHeader = c.req.raw.headers.get('x-line-account-id');
  if (rawHeader !== null) {
    const parts = rawHeader.split(',');
    if (parts.length > 1) {
      hasDuplicate = true;
    }
    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) {
        hasInvalidFormat = true;
      } else {
        ids.push(trimmed);
      }
    }
  }

  let handledBodyViaRaw = false;
  if (typeof options.rawJsonText === 'string' && options.rawJsonText.trim() !== '') {
    const fromRaw = collectAccountSpecsFromRawJson(options.rawJsonText);
    if (fromRaw.parsedTopLevel) {
      handledBodyViaRaw = true;
      ids.push(...fromRaw.ids);
      if (fromRaw.hasSameKeyDuplicate) {
        hasDuplicate = true;
      }
      if (fromRaw.hasInvalidFormat) {
        hasInvalidFormat = true;
      }
    }
  }

  if (!handledBodyViaRaw && options.body) {
    const seenBodyKeys = new Set<string>();
    for (const [rawKey, rawVal] of Object.entries(options.body)) {
      const canonical = SALON_ACCOUNT_KEY_LOWER_TO_CANONICAL.get(rawKey.toLowerCase());
      if (!canonical) continue;
      if (seenBodyKeys.has(canonical)) {
        hasDuplicate = true;
      }
      seenBodyKeys.add(canonical);
      if (rawVal === undefined || rawVal === null) continue;
      if (typeof rawVal !== 'string') {
        hasInvalidFormat = true;
      } else {
        const trimmed = rawVal.trim();
        if (!trimmed) {
          hasInvalidFormat = true;
        } else {
          ids.push(trimmed);
        }
      }
    }
  }

  return { ids, hasDuplicate, hasInvalidFormat };
}

/**
 * JSON を受け取る口（inputJsonBoundary 通過後、または任意 JSON 本文つきの DELETE/GET 等）から
 * パース済みオブジェクトと生 JSON 文字列を安全に取り出す。
 * バイナリ画像アップロード口では Content-Type が JSON のときだけ読むことで画像ストリームを保護する。
 */
export async function readSalonScopeJsonPayload(
  c: Context<Env>,
  options: { binaryBodyUnlessJson?: boolean } = {},
): Promise<{ ok: true; value: ParsedSalonScopeBody } | { ok: false; response: Response }> {
  const preValidated = validatedInputBody(c);
  if (preValidated !== undefined) {
    let rawJsonText: string | null = null;
    try {
      rawJsonText = await c.req.raw.clone().text();
    } catch {
      rawJsonText = null;
    }
    return { ok: true, value: { body: preValidated, rawJsonText } };
  }

  const contentType = (c.req.header('content-type') ?? '').toLowerCase();
  const isJsonContentType = /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(contentType);
  if (options.binaryBodyUnlessJson && !isJsonContentType) {
    return { ok: true, value: { body: {}, rawJsonText: null } };
  }
  if (!isJsonContentType && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
    return { ok: true, value: { body: {}, rawJsonText: null } };
  }
  if (!isJsonContentType && c.req.raw.body === null) {
    return { ok: true, value: { body: {}, rawJsonText: null } };
  }
  if (!isJsonContentType) {
    return { ok: true, value: { body: {}, rawJsonText: null } };
  }

  let rawText = '';
  try {
    rawText = await c.req.raw.clone().text();
  } catch {
    return {
      ok: false,
      response: c.json({ success: false, code: 'INVALID_JSON', error: '送信内容のJSONが正しくありません' }, 400),
    };
  }
  if (rawText.trim() === '') {
    return { ok: true, value: { body: {}, rawJsonText: rawText } };
  }
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: c.json({ success: false, error: '入力内容はJSONのオブジェクトで指定してください' }, 400),
      };
    }
    return { ok: true, value: { body: parsed as Record<string, unknown>, rawJsonText: rawText } };
  } catch {
    return {
      ok: false,
      response: c.json({ success: false, code: 'INVALID_JSON', error: '送信内容のJSONが正しくありません' }, 400),
    };
  }
}

/** 同一テナント内で、対象の友だちに引き継ぎまたはサロン記録の履歴がある前の店舗かを判定する。 */
export async function isPreviousHandoverStore(
  db: D1Database,
  friendId: string,
  accountId: string,
  tenantId?: string | null,
): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS matched
       FROM line_accounts la
      WHERE la.id = ?2
        AND (?3 IS NULL OR la.tenant_id IS NULL OR la.tenant_id = ?3)
        AND (
          EXISTS (
            SELECT 1 FROM account_handover_moves hm
             WHERE hm.friend_id = ?1
               AND (hm.from_account_id = ?2 OR hm.to_account_id = ?2)
          )
          OR EXISTS (
            SELECT 1 FROM salon_visit_charts c
             WHERE c.friend_id = ?1
               AND c.line_account_id = ?2
          )
          OR EXISTS (
            SELECT 1 FROM salon_friend_chart_notes n
             WHERE n.friend_id = ?1
               AND n.line_account_id = ?2
          )
          OR EXISTS (
            SELECT 1 FROM salon_visit_chart_photos p
             WHERE p.friend_id = ?1
               AND p.line_account_id = ?2
          )
        )
      LIMIT 1`,
  ).bind(friendId, accountId, tenantId ?? null).first();
  return Boolean(row);
}

/**
 * 全エンドポイント共通の店舗指定整合性検証。
 * 前提として友だちの現在の所属店舗に対するアクセス権が確認された後に呼び出し、以下の順序で判定する：
 * 1. 引き継ぎ履歴のある前の店舗が1つでも混じっていれば 409 chart_from_previous_store
 * 2. 見られない店舗やこの友だちと無関係な店舗が混じっていれば存在を漏らさず 404
 * 3. それ以外の重複指定（同名重複）や空文字・型不正の食い違いは 422
 */
export async function validateRequestedSalonAccountScope(
  c: Context<Env>,
  db: D1Database,
  friendId: string,
  currentAccountId: string,
  tenantId: string | null,
  options: {
    body?: Record<string, unknown> | null;
    rawJsonText?: string | null;
    previousStoreError?: string;
    notFoundError?: string;
  } = {},
): Promise<{ ok: true } | { ok: false; response: Response }> {
  const collected = collectRequestedSalonAccountSpecs(c, {
    body: options.body,
    rawJsonText: options.rawJsonText,
  });

  if (collected.ids.length === 0 && !collected.hasDuplicate && !collected.hasInvalidFormat) {
    return { ok: true };
  }

  const uniqueIds = [...new Set(collected.ids)];
  const foreignIds = uniqueIds.filter((id) => id !== currentAccountId);

  if (foreignIds.length > 0) {
    for (const candidateId of foreignIds) {
      if (await isPreviousHandoverStore(db, friendId, candidateId, tenantId)) {
        return {
          ok: false,
          response: c.json({
            success: false,
            code: 'chart_from_previous_store',
            error: options.previousStoreError ?? '引き継ぎ前の店舗の記録は変更できません',
          }, 409),
        };
      }
    }
    return {
      ok: false,
      response: c.json({
        success: false,
        error: options.notFoundError ?? '友だちが見つかりません',
      }, 404),
    };
  }

  if (collected.hasDuplicate || collected.hasInvalidFormat) {
    const message = '店舗の指定が重複または一致していません。画面を開き直してください';
    return {
      ok: false,
      response: inputError(
        c,
        {
          success: false,
          code: collected.hasDuplicate ? 'duplicate_account_scope' : 'invalid_account_scope',
          error: message,
          fields: { accountId: message },
        },
        422,
      ),
    };
  }

  return { ok: true };
}

/**
 * 友だちの現在の所属店舗を解決し、第1関門（現在店舗のアクセス権、範囲外は404）と
 * 全経路共通の店舗指定整合性検査を一括で実行する。
 */
export async function resolveSalonFriendScope(
  c: Context<Env>,
  options: {
    body?: Record<string, unknown> | null;
    rawJsonText?: string | null;
    previousStoreError?: string;
    notFoundError?: string;
  } = {},
): Promise<{ ok: true; scope: ResolvedSalonFriendScope } | { ok: false; response: Response }> {
  const db = c.env.DB;
  const staff = c.get('staff');
  const notFoundError = options.notFoundError ?? '友だちが見つかりません';
  const friendId = (c.req.param('friendId') ?? '').trim();
  if (!friendId) {
    return { ok: false, response: c.json({ success: false, error: notFoundError }, 404) };
  }

  const friend = await db.prepare(
    `SELECT f.id,
            f.line_account_id,
            la.name AS account_name,
            la.tenant_id
       FROM friends f
       JOIN line_accounts la ON la.id = f.line_account_id
      WHERE f.id = ?1`,
  ).bind(friendId).first<{
    id: string;
    line_account_id: string | null;
    account_name: string | null;
    tenant_id: string | null;
  }>();

  if (!friend?.line_account_id) {
    return { ok: false, response: c.json({ success: false, error: notFoundError }, 404) };
  }

  const currentAccountId = friend.line_account_id;
  if (!await canAccessAllLineAccounts(db, staff, [currentAccountId])) {
    return { ok: false, response: c.json({ success: false, error: notFoundError }, 404) };
  }

  const specCheck = await validateRequestedSalonAccountScope(
    c,
    db,
    friendId,
    currentAccountId,
    friend.tenant_id,
    {
      body: options.body,
      rawJsonText: options.rawJsonText,
      previousStoreError: options.previousStoreError,
      notFoundError,
    },
  );
  if (!specCheck.ok) return specCheck;

  const tenantId = c.get('impersonation')?.tenantId ?? friend.tenant_id ?? staff?.tenantId ?? DEFAULT_TENANT_ID;
  return {
    ok: true,
    scope: {
      friendId,
      currentAccountId,
      currentAccountName: friend.account_name ?? '',
      tenantId,
    },
  };
}

/**
 * 中身（注意・カルテ・写真・予約・担当の候補・前の店の記録）を読むすべての SQL に埋め込む条件句。
 * 友だちの現在の所属店舗が入口で認可した店舗と一致し、かつ本人削除が進行中でないことを同じ文の中で保証する。
 */
export function friendInAuthorizedStoreWhereSql(
  friendParam: string,
  accountParam: string,
): string {
  return `EXISTS (
    SELECT 1 FROM friends f_auth_guard
     WHERE f_auth_guard.id = ${friendParam}
       AND f_auth_guard.line_account_id = ${accountParam}
  )
    AND NOT EXISTS (
      SELECT 1 FROM operation_audit oa_id_guard
       WHERE oa_id_guard.id = 'customer-delete:friend_data:' || ${friendParam}
         AND oa_id_guard.action <> 'deleted'
    )
    AND NOT EXISTS (
      SELECT 1 FROM operation_audit oa_fk_guard
       WHERE oa_fk_guard.target_kind = 'customer_deletion'
         AND oa_fk_guard.friend_id = ${friendParam}
         AND oa_fk_guard.action <> 'deleted'
    )`;
}

export type AuthorizedFriendLiveState = 'ok' | 'moved' | 'missing' | 'deleting';

/**
 * 別々の問い合わせの結果を組み立てる直前や R2 読取前後・監査前後に、
 * 友だちが今も認可済みの店舗に在籍し削除されていないかを単一 PK 参照で再確認する。
 */
export async function verifyFriendInAuthorizedStore(
  db: D1Database,
  friendId: string,
  authorizedAccountId: string,
): Promise<AuthorizedFriendLiveState> {
  const row = await db.prepare(
    `SELECT f.line_account_id AS line_account_id,
            CASE
              WHEN EXISTS (
                SELECT 1 FROM operation_audit oa1
                 WHERE oa1.id = 'customer-delete:friend_data:' || ?1
                   AND oa1.action <> 'deleted'
              )
              OR EXISTS (
                SELECT 1 FROM operation_audit oa2
                 WHERE oa2.target_kind = 'customer_deletion'
                   AND oa2.friend_id = ?1
                   AND oa2.action <> 'deleted'
              )
              THEN 1 ELSE 0
            END AS is_deleting
       FROM friends f
      WHERE f.id = ?1`,
  ).bind(friendId).first<{ line_account_id: string | null; is_deleting: number }>();

  if (!row || !row.line_account_id) {
    return 'missing';
  }
  if (row.line_account_id !== authorizedAccountId) {
    return 'moved';
  }
  if (Number(row.is_deleting) === 1) {
    return 'deleting';
  }
  return 'ok';
}

/**
 * 応答を返す直前の再確認結果を HTTP エラー応答（移動・削除完了は 404、削除進行中は 409）へ変換する。
 * 問題なければ null を返す。
 */
export async function guardAuthorizedStoreBeforeRespond(
  c: Context<Env>,
  db: D1Database,
  friendId: string,
  authorizedAccountId: string,
  notFoundError = '友だちが見つかりません',
): Promise<Response | null> {
  const live = await verifyFriendInAuthorizedStore(db, friendId, authorizedAccountId);
  if (live === 'ok') return null;
  if (live === 'deleting') {
    return c.json({
      success: false,
      code: 'friend_deleting',
      error: 'この友だちのデータは削除中です',
    }, 409);
  }
  return c.json({ success: false, error: notFoundError }, 404);
}
