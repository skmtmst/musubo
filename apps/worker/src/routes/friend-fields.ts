import { isDeletedCustomerId } from '@line-crm/db';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono';
import {
  getFriendFields,
  getFriendFieldsForScope,
  getFriendFieldByIdForScope,
  createFriendFieldIdempotent,
  FriendFieldCreateError,
  updateFriendField,
  reorderFriendFields,
  deleteFriendField,
  countFriendFieldValuesForScope,
  countFriendFieldValuesForScopes,
  getFriendFieldListSummary,
  getFriendFieldUsageForScope,
  getFriendFieldValuesForMigration,
  createFieldMigrationPreview,
  getFieldMigrationRun,
  getFieldMigrationRunByToken,
  getFieldMigrationRunByIdempotencyKey,
  getFieldMigrationItems,
  queueFieldMigration,
  markFieldMigrationStale,
  executeFieldMigration,
  getFriendFieldsWithValues,
  getFriendById,
  setFriendFieldValuesBulk,
  setFriendFieldValuesForFriend,
  jstNow,
  validateFieldKey,
  validateFriendFieldValue,
  FRIEND_FIELD_TYPES,
  getFolderById,
  type FriendField,
  type FriendFieldScope,
  type FriendFieldType,
} from '@line-crm/db';
import { recordLoginAudit } from '@line-crm/db';
import { fail } from '../lib/fail.js';

import type { Env } from '../worker-env.js';
import { hasStaffPermission, requireRole } from '../middleware/role-guard.js';
import { requireVisibleFriend } from './friends.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { accountAllergyOptions } from '../services/allergy-options.js';
import { DEFAULT_TENANT_ID, allergyValues, validateAllergyValues } from '@line-crm/shared';

const friendFields = new Hono<Env>();

function serialize(row: FriendField & { value?: string | null; updated_by?: string | null; is_inherited?: number }) {
  let rawOptions: unknown[] | null = null;
  try {
    const parsed = row.options_json ? JSON.parse(row.options_json) as unknown : null;
    rawOptions = Array.isArray(parsed) ? parsed : null;
  } catch { rawOptions = null; }
  const optionDefinitions = rawOptions?.map((option, index) => typeof option === 'string'
    ? { id: option, label: option, color: null, status: 'active', displayOrder: index }
    : option);
  return {
    id: row.id,
    folderId: row.folder_id,
    name: row.name,
    fieldKey: row.field_key,
    type: row.type,
    options: rawOptions?.map((option) => typeof option === 'string'
      ? option
      : option && typeof option === 'object' && typeof (option as { label?: unknown }).label === 'string'
        ? String((option as { label: string }).label)
        : '').filter(Boolean) ?? null,
    optionDefinitions: optionDefinitions ?? null,
    defaultValue: row.default_value,
    source: row.source,
    ecFieldPath: row.ec_field_path,
    ecIsMaster: Boolean(row.ec_is_master),
    isPersonal: Boolean(row.is_personal),
    isStarred: Boolean(row.is_starred),
    displayOrder: row.display_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status ?? 'active',
    version: row.version ?? 1,
    fixedKey: row.fixed_key ?? null,
    valueUpdatedAt: row.value_updated_at ?? null,
    valueSource: row.source_type ? { type: row.source_type, id: row.source_id ?? null, name: row.source_name ?? null } : null,
    canInsertText: row.type !== 'image' && row.type !== 'pdf',
    ...(row.is_inherited !== undefined ? { isInherited: Boolean(row.is_inherited) } : {}),
    ...(row.value !== undefined ? { value: row.value, updatedBy: row.updated_by ?? null } : {}),
  };
}

async function friendFieldAccess(c: Context<Env>): Promise<FriendFieldScope | Response> {
  const lineAccountId = c.req.query('lineAccountId');
  if (!lineAccountId) {
    return inputError(c, { success: false, error: 'LINE公式アカウントを選んでください' }, 400, ["lineAccountId"]);
  }
  const staff = c.get('staff');
  if (!staff.tenantId) {
    return c.json({ success: false, error: '所属を確認できません' }, 403);
  }
  const accountScope = await getVisibleLineAccountScope(c.env.DB, staff);
  if (!accountScope.allowedAccountIds.includes(lineAccountId)) {
    return c.json({ success: false, error: '友だち情報欄が見つかりません' }, 404);
  }
  return { tenantId: staff.tenantId, lineAccountId };
}

type FieldOption = {
  id: string;
  label: string;
  color: string | null;
  status: 'active' | 'archived';
  displayOrder: number;
};

/** 表示名とは別に不変IDを持たせ、名称変更で保存済み値を壊さない。 */
function parseOptions(raw: unknown, existingRaw?: string | null): { ok: true; value: string | null; items: FieldOption[] } | { ok: false } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null, items: [] };
  if (!Array.isArray(raw)) return { ok: false };
  let existing: FieldOption[] = [];
  try {
    const parsed = existingRaw ? JSON.parse(existingRaw) as unknown : [];
    if (Array.isArray(parsed)) existing = parsed.filter((item): item is FieldOption =>
      !!item && typeof item === 'object' && typeof (item as FieldOption).id === 'string');
  } catch { existing = []; }
  const items: FieldOption[] = [];
  for (const [index, item] of raw.entries()) {
    const label = typeof item === 'string'
      ? item.trim()
      : item && typeof item === 'object' && typeof (item as { label?: unknown }).label === 'string'
        ? String((item as { label: string }).label).trim()
        : '';
    if (!label || label.length > 100) return { ok: false };
    const requestedId = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    const retained = existing.find((option) => option.id === requestedId)
      ?? existing.find((option) => option.label === label);
    const status = item && typeof item === 'object' && (item as { status?: unknown }).status === 'archived'
      ? 'archived' as const
      : retained?.status ?? 'active' as const;
    items.push({
      id: retained?.id ?? crypto.randomUUID(),
      label,
      color: item && typeof item === 'object' && typeof (item as { color?: unknown }).color === 'string'
        ? String((item as { color: string }).color)
        : retained?.color ?? null,
      status,
      displayOrder: item && typeof item === 'object' && Number.isInteger((item as { displayOrder?: unknown }).displayOrder)
        ? Number((item as { displayOrder: number }).displayOrder)
        : retained?.displayOrder ?? index,
    });
  }
  if (new Set(items.map((item) => item.label)).size !== items.length) return { ok: false };
  return { ok: true, value: JSON.stringify(items), items };
}

/*
 * 存在しない日付や不正な電話番号を既定値だけで受け付けないよう、validateFriendFieldValue と同じ検証を使う。選択肢は ID と表示名の両方で照合する。
 */
function validateDefaultValue(
  raw: unknown,
  type: FriendFieldType,
  options: FieldOption[],
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  if (type === 'image' || type === 'pdf') return { ok: false, error: '画像・PDFには既定値を設定できません' };
  return validateFriendFieldValue(
    { type, options_json: options.length > 0 ? JSON.stringify(options) : null },
    raw,
  );
}

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * 一括更新のIdempotency-Key検査。サーバ状態を持たず、
 * key自体へ内容を束縛する。作り方は `ffbulk_<sha256hex>`、正準形は
 * `v1\n<lineAccountId>\n<fieldId>\n<friendIds昇順,区切り>\n<JSON.stringify(value)>`。
 *
 * なし→素通し（既存互換・原子性はbatchで担保）。形式違い→400。
 * 同一key＋同一内容→素通し（SET再実行で収束し同じ結果）。同一key＋別内容→409。
 * account違いの流用は正準形が変わるため必ず409になり、keyを共有しない。
 */
async function checkBulkIdempotencyKey(
  c: Context<Env>,
  input: { accountId: string; fieldId: string; friendIds: string[]; value: string | null },
): Promise<Response | null> {
  const raw = c.req.header('Idempotency-Key')?.trim();
  if (!raw) return null;
  if (!/^ffbulk_[0-9a-f]{64}$/.test(raw)) {
    return c.json({ success: false, code: 'INVALID_IDEMPOTENCY_KEY', error: '有効なIdempotency-Keyが必要です' }, 400);
  }
  const canonical = ['v1', input.accountId, input.fieldId, [...input.friendIds].sort().join(','), JSON.stringify(input.value)].join('\n');
  if (raw !== `ffbulk_${await sha256(canonical)}`) {
    return c.json({ success: false, code: 'IDEMPOTENCY_CONFLICT', error: '同じ送信キーを別の内容には使用できません' }, 409);
  }
  return null;
}

function migrationSnapshot(
  source: FriendField,
  target: FriendField,
  values: Array<{ friend_id: string; value: string }>,
  usages: Array<{ kind: string; id: string; switchable: boolean }>,
): string {
  return JSON.stringify({
    source: [source.id, source.version ?? 1, source.updated_at],
    target: [target.id, target.version ?? 1, target.updated_at],
    values: values.map((item) => [item.friend_id, item.value]),
    usages: usages.map((item) => [item.kind, item.id, item.switchable]),
  });
}

function serializeMigrationRun(run: Awaited<ReturnType<typeof getFieldMigrationRun>>, rows: Awaited<ReturnType<typeof getFieldMigrationItems>>) {
  if (!run) return null;
  return {
    runId: run.id,
    sourceFieldId: run.source_field_id,
    targetFieldId: run.target_field_id,
    status: run.status,
    summary: {
      total: Number(run.total_count),
      convertible: Number(run.convertible_count),
      review: Number(run.review_count),
      invalid: Number(run.invalid_count),
      processed: Number(run.processed_count),
      succeeded: Number(run.succeeded_count),
      failed: Number(run.failed_count),
    },
    usageTargets: JSON.parse(run.usage_targets_json) as unknown,
    rows: rows.map((row) => ({
      friendId: row.friend_id,
      sourceValue: row.source_value,
      convertedValue: row.converted_value,
      status: row.status,
      reason: row.reason,
    })),
    previewExpiresAt: run.preview_expires_at,
    rollbackDeadline: run.rollback_deadline,
    error: run.error_message,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
  };
}

type MigrationPreviewRow = {
  friendId: string;
  sourceValue: string;
  convertedValue: string | null;
  status: 'convertible' | 'review' | 'invalid';
  reason: string | null;
};

function convertMigrationValue(value: string, targetType: FriendFieldType): Omit<MigrationPreviewRow, 'friendId' | 'sourceValue'> {
  const trimmed = value.trim();
  if (!trimmed) return { convertedValue: null, status: 'invalid', reason: '空欄です' };
  if (targetType === 'number') {
    /*
     * 移行可能件数と保存結果がずれないよう、validateFriendFieldValue と同じ基準で判定する。0x10 や1e5も数値変換だけで許さず、カンマ区切りの処理を一致させる。
     */
    const normalized = trimmed.replace(/,/g, '');
    return /^[-+]?(\d+(\.\d+)?|\.\d+)$/.test(normalized) && Number.isFinite(Number(normalized))
      ? { convertedValue: normalized, status: 'convertible', reason: null }
      : { convertedValue: null, status: 'review', reason: '数値として確認できません' };
  }
  if (targetType === 'date') {
    const normalized = trimmed.replace(/[./年]/g, '-').replace(/月/g, '-').replace(/日/g, '');
    const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!match) return { convertedValue: null, status: 'review', reason: '日付の形を確認してください' };
    const result = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
    const date = new Date(`${result}T00:00:00Z`);
    const isExactDate = !Number.isNaN(date.getTime())
      && date.getUTCFullYear() === Number(match[1])
      && date.getUTCMonth() + 1 === Number(match[2])
      && date.getUTCDate() === Number(match[3]);
    return !isExactDate
      ? { convertedValue: null, status: 'review', reason: '存在する日付か確認してください' }
      : { convertedValue: result, status: 'convertible', reason: null };
  }
  if (targetType === 'time') {
    const checked = validateFriendFieldValue({ type: 'time', options_json: null }, trimmed);
    return checked.ok
      ? { convertedValue: checked.value, status: 'convertible', reason: null }
      : { convertedValue: null, status: 'review', reason: checked.error };
  }
  if (targetType === 'datetime') {
    const date = new Date(trimmed);
    return Number.isNaN(date.getTime())
      ? { convertedValue: null, status: 'review', reason: '日時の形を確認してください' }
      : { convertedValue: date.toISOString(), status: 'convertible', reason: null };
  }
  if (targetType === 'tel') {
    const normalized = trimmed.replace(/[^0-9+]/g, '');
    return /^\+?\d{10,15}$/.test(normalized)
      ? { convertedValue: normalized, status: 'convertible', reason: null }
      : { convertedValue: null, status: 'review', reason: '電話番号の桁数を確認してください' };
  }
  if (targetType === 'email') {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
      ? { convertedValue: trimmed.toLowerCase(), status: 'convertible', reason: null }
      : { convertedValue: null, status: 'review', reason: 'メールアドレスの形を確認してください' };
  }
  if (targetType === 'url') {
    try {
      const parsed = new URL(trimmed);
      return ['http:', 'https:'].includes(parsed.protocol)
        ? { convertedValue: parsed.toString(), status: 'convertible', reason: null }
        : { convertedValue: null, status: 'review', reason: 'httpまたはhttpsのURLではありません' };
    } catch {
      return { convertedValue: null, status: 'review', reason: 'URLの形を確認してください' };
    }
  }
  if (targetType === 'checkbox') {
    const yes = new Set(['1', 'true', 'yes', 'on', 'はい']);
    const no = new Set(['0', 'false', 'no', 'off', 'いいえ']);
    const lowered = trimmed.toLowerCase();
    if (yes.has(lowered)) return { convertedValue: '1', status: 'convertible', reason: null };
    if (no.has(lowered)) return { convertedValue: '0', status: 'convertible', reason: null };
    return { convertedValue: null, status: 'review', reason: 'はい・いいえを確認してください' };
  }
  if (targetType === 'select' || targetType === 'multi_select') {
    return { convertedValue: trimmed, status: 'review', reason: '新しい選択肢との対応を確認してください' };
  }
  if (targetType === 'image' || targetType === 'pdf') {
    return { convertedValue: null, status: 'review', reason: '登録メディアを選び直してください' };
  }
  return { convertedValue: trimmed, status: 'convertible', reason: null };
}

// GET /api/friend-fields
friendFields.get('/api/friend-fields', async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    const folderId = c.req.query('folderId') || undefined;
    const status = c.req.query('status') || undefined;
    if (status && !['active', 'read_only', 'archived'].includes(status)) {
      return c.json({ success: false, error: '状態の指定が正しくありません' }, 422);
    }
    const items = await getFriendFieldsForScope(c.env.DB, scope, {
      folderId,
      status: status as 'active' | 'read_only' | 'archived' | undefined,
    });

    // ?withUsage=1 で「何人に値が入っているか」を付ける。削除の前に見る画面用。
    // 件数は1クエリで一括集計する(項目ごとの count は N+1 になるため)。
    if (c.req.query('withUsage') === '1') {
      const usageTargets = await getFriendFieldUsageForScope(c.env.DB, items.map((item) => item.id), scope);
      const usageCounts = await countFriendFieldValuesForScopes(c.env.DB, items.map((item) => item.id), scope);
      const withUsage = items.map((item) => {
        const ownTargets = usageTargets.filter((target) => target.fieldId === item.id);
        return {
          ...serialize(item),
          usageCount: usageCounts.get(item.id) ?? 0,
          formUsageCount: ownTargets.filter((target) => target.kind === 'form').length,
          displayTargets: ownTargets.map((target) => target.name),
        };
      });
      return c.json({ success: true, data: withUsage });
    }
    return c.json({ success: true, data: items.map(serialize) });
  } catch (err) {
    throw err;
  }
});

// GET /api/friend-fields-stats
//
// 一覧上部の数を選択中アカウントだけで返す。フォーム定義はまだアカウント
// 所属を持たないため、その件数だけは null（未取得）として返す。
friendFields.get('/api/friend-fields-stats', async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    return c.json({ success: true, data: await getFriendFieldListSummary(c.env.DB, scope) });
  } catch (err) {
    throw err;
  }
});

// POST /api/friend-fields/:id/migration-preview
//
// 値を1件も変更せず、変換可能・要確認・変換不可を返す。型の違う自由入力を
// 黙って捨てないため、確認が要る行は友だちIDと理由まで残す。
friendFields.post('/api/friend-fields/:id/migration-preview', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    const source = await getFriendFieldByIdForScope(c.env.DB, c.req.param('id'), scope);
    if (!source) return c.json({ success: false, error: '項目が見つかりません' }, 404);
    const body = await c.req.json<{ targetType?: unknown; targetFieldId?: unknown }>();
    const target = body.targetFieldId
      ? await getFriendFieldByIdForScope(c.env.DB, String(body.targetFieldId), scope)
      : null;
    if (body.targetFieldId && !target) {
      return c.json({ success: false, code: 'TARGET_NOT_FOUND', error: '移行先の項目が見つかりません' }, 404);
    }
    if (target?.id === source.id) {
      return inputError(c, { success: false, code: 'SAME_FIELD', error: '移行元と移行先には別の項目を指定してください' }, 422, ["targetFieldId"]);
    }
    const targetType = target?.type ?? String(body.targetType ?? '');
    if (!(FRIEND_FIELD_TYPES as readonly string[]).includes(targetType)) {
      return inputError(c, { success: false, error: '移行先の種類が正しくありません' }, 422, ["targetFieldId","targetType"]);
    }
    const values = await getFriendFieldValuesForMigration(c.env.DB, source.id, scope);
    const rows: MigrationPreviewRow[] = values.map((item) => ({
      friendId: item.friend_id,
      sourceValue: item.value,
      ...convertMigrationValue(item.value, targetType as FriendFieldType),
    }));
    const count = (status: MigrationPreviewRow['status']) => rows.filter((row) => row.status === status).length;
    const usageTargets = await getFriendFieldUsageForScope(c.env.DB, [source.id], scope);
    let previewToken: string | null = null;
    let runId: string | null = null;
    let previewExpiresAt: string | null = null;
    if (target) {
      previewToken = crypto.randomUUID();
      runId = crypto.randomUUID();
      previewExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const snapshotHash = await sha256(migrationSnapshot(source, target, values, usageTargets));
      await createFieldMigrationPreview(c.env.DB, {
        runId,
        scope,
        sourceFieldId: source.id,
        targetFieldId: target.id,
        sourceVersion: source.version ?? 1,
        targetVersion: target.version ?? 1,
        previewTokenHash: await sha256(previewToken),
        snapshotHash,
        expiresAt: previewExpiresAt,
        usageTargets,
        items: rows,
        createdBy: c.get('staff').id,
      });
    }
    return c.json({ success: true, data: {
      source: serialize(source),
      ...(target ? { target: serialize(target) } : {}),
      summary: { total: rows.length, convertible: count('convertible'), review: count('review'), invalid: count('invalid') },
      rows: rows.filter((row) => row.status !== 'convertible').slice(0, 100),
      usageTargets,
      runId,
      previewToken,
      previewExpiresAt,
    } });
  } catch (err) {
    throw err;
  }
});

// POST /api/friend-fields/:id/migrations
friendFields.post('/api/friend-fields/:id/migrations', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    const idempotencyKey = c.req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return inputError(c, { success: false, code: 'IDEMPOTENCY_KEY_REQUIRED', error: 'Idempotency-Keyを指定してください' }, 422, []);
    }
    const duplicate = await getFieldMigrationRunByIdempotencyKey(c.env.DB, idempotencyKey, scope);
    if (duplicate) return c.json({ success: true, data: { runId: duplicate.id } }, 202);

    const body = await c.req.json<{ previewToken?: unknown }>();
    const previewToken = typeof body.previewToken === 'string' ? body.previewToken : '';
    if (!previewToken) {
      return inputError(c, { success: false, code: 'PREVIEW_TOKEN_REQUIRED', error: '事前確認をやり直してください' }, 422, ["previewToken"]);
    }
    const run = await getFieldMigrationRunByToken(c.env.DB, await sha256(previewToken), scope);
    if (!run || run.source_field_id !== c.req.param('id')) {
      return c.json({ success: false, code: 'PREVIEW_NOT_FOUND', error: '事前確認が見つかりません。やり直してください' }, 404);
    }
    if (Date.parse(run.preview_expires_at) <= Date.now()) {
      return c.json({ success: false, code: 'PREVIEW_EXPIRED', error: '事前確認の有効期限が切れました。やり直してください' }, 409);
    }
    const source = await getFriendFieldByIdForScope(c.env.DB, run.source_field_id, scope);
    const target = await getFriendFieldByIdForScope(c.env.DB, run.target_field_id, scope);
    if (!source || !target) {
      return c.json({ success: false, code: 'FIELD_CHANGED', error: '項目が変更されたため事前確認をやり直してください' }, 409);
    }
    const values = await getFriendFieldValuesForMigration(c.env.DB, source.id, scope);
    const usageTargets = await getFriendFieldUsageForScope(c.env.DB, [source.id], scope);
    const currentHash = await sha256(migrationSnapshot(source, target, values, usageTargets));
    if (currentHash !== run.preview_snapshot_hash
      || (source.version ?? 1) !== Number(run.source_version)
      || (target.version ?? 1) !== Number(run.target_version)) {
      await markFieldMigrationStale(c.env.DB, run.id);
      return c.json({ success: false, code: 'PREVIEW_STALE', error: '事前確認後に値または使用先が変わりました。やり直してください' }, 409);
    }
    if (!await queueFieldMigration(c.env.DB, run.id, idempotencyKey)) {
      /*
       * D036: 前の試しが途中で止まった分は続けられる。実行は「まだの行だけ」を
       * 拾い直し、件数は表から数え直すため、値を二重に書かない。
       * 終わった分・止めた分は今までどおり409で断る。
       */
      const current = await getFieldMigrationRun(c.env.DB, run.id, scope);
      if (current && (current.status === 'queued' || current.status === 'running')) {
        const resume = executeFieldMigration(c.env.DB, run.id, target.type as FriendFieldType, c.get('staff').id);
        try { c.executionCtx.waitUntil(resume); } catch { await resume; }
        return c.json({ success: true, data: { runId: run.id } }, 202);
      }
      return c.json({ success: false, code: 'RUN_STATE_CHANGED', error: '移行状態が変わりました。実行状況を確認してください' }, 409);
    }
    const execution = executeFieldMigration(c.env.DB, run.id, target.type as FriendFieldType, c.get('staff').id);
    try { c.executionCtx.waitUntil(execution); } catch { await execution; }
    return c.json({ success: true, data: { runId: run.id } }, 202);
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE constraint')) {
      return c.json({ success: false, code: 'IDEMPOTENCY_CONFLICT', error: '同じ操作はすでに受け付けています' }, 409);
    }
    throw err;
  }
});

// GET /api/field-migrations/:runId
friendFields.get('/api/field-migrations/:runId', async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    const run = await getFieldMigrationRun(c.env.DB, c.req.param('runId'), scope);
    if (!run) return c.json({ success: false, error: '移行履歴が見つかりません' }, 404);
    const rows = await getFieldMigrationItems(c.env.DB, run.id);
    return c.json({ success: true, data: serializeMigrationRun(run, rows) });
  } catch (err) {
    throw err;
  }
});

/** 名前を英字の差し込みの名前に直す。直せないときは空。 */
export function asciiFieldKey(name: string): string {
  const ascii = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!ascii || !/^[a-z]/.test(ascii)) return '';
  return ascii.slice(0, 32).replace(/_+$/, '');
}

/**
 * 差し込みの名前が送られないときに付ける名前。
 * 英字に直せるならその英字（重なれば _2, _3 …）、直せないなら f_ ＋英数字6文字。
 * 同じ要求キーの再送では、前に作った項目の名前をそのまま使う（作り直さない）。
 */
async function autoFieldKey(db: D1Database, lineAccountId: string, idempotencyKey: string, name: string): Promise<string> {
  const previous = await db.prepare(
    `SELECT f.field_key FROM friend_field_create_requests r JOIN friend_fields f ON f.id = r.field_id
      WHERE r.line_account_id = ? AND r.idempotency_key = ?`,
  ).bind(lineAccountId, idempotencyKey).first<{ field_key: string }>();
  if (previous?.field_key) return previous.field_key;
  const taken = async (key: string) => !validateFieldKey(key).ok
    || Boolean(await db.prepare('SELECT 1 AS hit FROM friend_fields WHERE field_key = ? LIMIT 1').bind(key).first());
  const base = asciiFieldKey(name);
  if (base) {
    for (let n = 1; n <= 20; n += 1) {
      const suffix = n === 1 ? '' : `_${n}`;
      const key = `${base.slice(0, 32 - suffix.length).replace(/_+$/, '')}${suffix}`;
      if (!(await taken(key))) return key;
    }
  }
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const key = `f_${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')}`;
    if (!(await taken(key))) return key;
  }
  return `f_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

// POST /api/friend-fields
friendFields.post('/api/friend-fields', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    /*
     * 応答だけ失った再試行で二重に作らないため、要求キーを必須にする。
     * 同じキー・同じ内容の再送は保存済みの項目を返し、同じキーに
     * 異なる内容が来たら作らず409で止める（対応マークと同じ約束）。
     */
    const idempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? '';
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return inputError(c, { success: false, error: 'Idempotency-Keyを指定してください' }, 400, []);
    }
    const body = await c.req.json<Record<string, unknown>>();

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return inputError(c, { success: false, error: '項目名を入力してください' }, 400, ["name"]);

    // 差し込みの名前が空なら、ここで全体で重ならない名前を付ける。
    const requestedKey = typeof body.fieldKey === 'string' ? body.fieldKey.trim() : '';
    const fieldKey = requestedKey || await autoFieldKey(c.env.DB, scope.lineAccountId, idempotencyKey, name);
    const keyCheck = validateFieldKey(fieldKey);
    if (!keyCheck.ok) return inputError(c, { success: false, error: keyCheck.error }, 422, ["fieldKey"]);

    if (!(FRIEND_FIELD_TYPES as readonly string[]).includes(String(body.type))) {
      return inputError(c, { success: false, error: '項目の種類が正しくありません' }, 422, ["type"]);
    }
    const type = String(body.type) as FriendFieldType;
    const source = body.source ?? 'manual';
    if (!['manual', 'form', 'ec', 'automation'].includes(String(source))) {
      return inputError(c, { success: false, error: '登録元が正しくありません' }, 422, ["source"]);
    }
    const folderId = body.folderId ? String(body.folderId) : null;
    if (folderId) {
      const folder = await getFolderById(c.env.DB, folderId);
      if (!folder || folder.kind !== 'friend_field') {
        return inputError(c, { success: false, error: '友だち情報欄のフォルダが見つかりません' }, 422, ["folderId"]);
      }
    }

    const options = parseOptions(body.options);
    if (!options.ok) {
      return inputError(c, { success: false, error: '選択肢の名前・色・状態を確認してください' }, 422, ["options"]);
    }
    if (type !== 'select' && type !== 'multi_select' && options.items.length > 0) {
      return inputError(c, { success: false, error: '選択肢は選択式の項目だけに設定できます' }, 422, ["type","options"]);
    }
    if ((type === 'image' || type === 'pdf') && (body.mediaId != null || body.allowTextInsertion === true)) {
      return inputError(c, { success: false, error: '画像・PDFは既定値や本文差し込みに使えません' }, 422, ["type","mediaId","allowTextInsertion"]);
    }
    const defaultValue = validateDefaultValue(body.defaultValue, type, options.items);
    if (!defaultValue.ok) return inputError(c, { success: false, error: defaultValue.error }, 422, ["defaultValue","type","options"]);

    const { field, replayed } = await createFriendFieldIdempotent(c.env.DB, scope, {
      name,
      fieldKey,
      type,
      folderId,
      optionsJson: options.value,
      defaultValue: defaultValue.value,
      source: source as 'manual' | 'form' | 'ec' | 'automation',
      ecFieldPath: body.ecFieldPath ? String(body.ecFieldPath) : null,
      ecIsMaster: body.ecIsMaster === true,
      isPersonal: body.isPersonal === true,
      isStarred: body.isStarred === true,
      displayOrder: Number(body.displayOrder ?? 0),
    }, idempotencyKey);
    // 再送で保存済みを返したときは200、新しく作ったときは201。
    return c.json({ success: true, data: serialize(field) }, replayed ? 200 : 201);
  } catch (err) {
    if (err instanceof FriendFieldCreateError) {
      return c.json({ success: false, code: err.code, error: err.message }, 409);
    }
    if (err instanceof Error && err.message.includes('UNIQUE constraint')) {
      return c.json({ success: false, error: 'その差し込み名は既に使われています' }, 409);
    }
    throw err;
  }
});

// 種類変更は保存値の意味を変え、差し込み名の変更はテンプレートを空にするため、ここでは変更させず作り直す。
/**
 * PATCH /api/friend-fields/reorder — 並び順をまとめて書く。
 *
 * /api/friend-fields/:id より前に置く。:id に "reorder" として
 * 食われないようにするため（/api/tags/reorder と同じ並び）。
 * 画面は「動かせる行だけの新しい順」を送り、隠れた行と共通項目の
 * 位置はサーバー側で保つ。
 */
friendFields.patch('/api/friend-fields/reorder', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    const body = await c.req.json<{ ids?: unknown }>();
    if (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== 'string')) {
      return inputError(c, { success: false, error: 'ids must be an array of field ids' }, 400, ["ids"]);
    }
    if (body.ids.length > 500) {
      return inputError(c, { success: false, error: 'too many ids' }, 400, ["ids"]);
    }
    if (new Set(body.ids).size !== body.ids.length) {
      return inputError(c, { success: false, error: 'ids must not contain duplicates' }, 400, ["ids"]);
    }
    await reorderFriendFields(c.env.DB, scope, body.ids as string[]);
    return c.json({ success: true, data: { updated: body.ids.length } });
  } catch (err) {
    throw err;
  }
});

friendFields.patch('/api/friend-fields/:id', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    const id = c.req.param('id');
    const existing = await getFriendFieldByIdForScope(c.env.DB, id, scope);
    if (!existing) return c.json({ success: false, error: 'Not found' }, 404);
    if (existing.is_inherited === 1) {
      return c.json({
        success: false,
        error: '共通項目は直接変更できません。新しい項目へ安全に移行してください。',
      }, 409);
    }

    const body = await c.req.json<Record<string, unknown>>();

    if (body.type !== undefined && body.type !== existing.type) {
      return inputError(c, {
          success: false,
          error:
            '項目の種類は後から変えられません。すでに入っている値の意味が変わるためです。新しい項目を作ってください。',
        }, 422, ["type"]);
    }
    if (body.fieldKey !== undefined && body.fieldKey !== existing.field_key) {
      return inputError(c, {
          success: false,
          error:
            '差し込み名は後から変えられません。テンプレートの差し込みが空になるためです。新しい項目を作ってください。',
        }, 422, ["fieldKey"]);
    }

    const patch: Parameters<typeof updateFriendField>[2] = {};
    if (body.version !== undefined) {
      const version = Number(body.version);
      if (!Number.isInteger(version) || version < 1) {
        return inputError(c, { success: false, error: 'versionを正しく指定してください' }, 422, ["version"]);
      }
      patch.expectedVersion = version;
    }
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return inputError(c, { success: false, error: '項目名を入力してください' }, 400, ["name"]);
      patch.name = name;
    }
    if ('folderId' in body) {
      const folderId = body.folderId ? String(body.folderId) : null;
      if (folderId) {
        const folder = await getFolderById(c.env.DB, folderId);
        if (!folder || folder.kind !== 'friend_field') {
          return inputError(c, { success: false, error: '友だち情報欄のフォルダが見つかりません' }, 422, ["folderId"]);
        }
      }
      patch.folderId = folderId;
    }
    if ('options' in body) {
      const options = parseOptions(body.options, existing.options_json);
      if (!options.ok) {
        return inputError(c, { success: false, error: '選択肢の名前・色・状態を確認してください' }, 422, ["options"]);
      }
      if (existing.type !== 'select' && existing.type !== 'multi_select' && options.items.length > 0) {
        return inputError(c, { success: false, error: '選択肢は選択式の項目だけに設定できます' }, 422, ["options"]);
      }
      patch.optionsJson = options.value;
    }
    if ('defaultValue' in body) {
      const parsedOptions = parseOptions('options' in body ? body.options :
        (existing.options_json ? JSON.parse(existing.options_json) : []), existing.options_json);
      const checked = validateDefaultValue(body.defaultValue, existing.type as FriendFieldType,
        parsedOptions.ok ? parsedOptions.items : []);
      if (!checked.ok) return inputError(c, { success: false, error: checked.error }, 422, ["defaultValue","options"]);
      patch.defaultValue = checked.value;
    }
    if ('ecFieldPath' in body) {
      patch.ecFieldPath = body.ecFieldPath ? String(body.ecFieldPath) : null;
    }
    if (body.ecIsMaster !== undefined) patch.ecIsMaster = body.ecIsMaster === true;
    if (body.isPersonal !== undefined) patch.isPersonal = body.isPersonal === true;
    if (body.isStarred !== undefined) patch.isStarred = body.isStarred === true;
    if (body.displayOrder !== undefined) patch.displayOrder = Number(body.displayOrder);

    const field = await updateFriendField(c.env.DB, id, patch);
    if (!field) {
      /*
       * 版が合わない再試行は、最新の内容を付けて409で返す。
       * 画面は送った内容と比べ、保存済みか他人の変更かを案内する
       * （対応マークの SUPPORT_MARK_VERSION_CONFLICT と同じ約束）。
       */
      const latest = await getFriendFieldByIdForScope(c.env.DB, id, scope);
      if (!latest) return c.json({ success: false, error: '項目が見つかりません' }, 404);
      return c.json({
        success: false,
        code: 'VERSION_CONFLICT',
        error: 'ほかの変更が先に保存されました。最新の内容を確認してください',
        data: { latest: serialize(latest) },
      }, 409);
    }
    return c.json({ success: true, data: serialize(field!) });
  } catch (err) {
    throw err;
  }
});

// 値がある項目は削除件数を示して止め、データ損失を確認してから判断できるようにする。
friendFields.delete('/api/friend-fields/:id', requireRole('owner', 'admin'), async (c) => {
  try {
    const scope = await friendFieldAccess(c);
    if (scope instanceof Response) return scope;
    const id = c.req.param('id');
    const existing = await getFriendFieldByIdForScope(c.env.DB, id, scope);
    if (!existing) return c.json({ success: false, error: 'Not found' }, 404);
    if (existing.is_inherited === 1) {
      return c.json({ success: false, error: '共通項目は削除できません' }, 409);
    }

    const usage = await countFriendFieldValuesForScope(c.env.DB, id, scope);
    if (usage > 0) {
      return c.json(
        {
          success: false,
          error: `この項目は ${usage} 人に値が入っています。削除せず、新しい項目へ移行してください。`,
          code: 'IN_USE',
          usageCount: usage,
        },
        409,
      );
    }
    await deleteFriendField(c.env.DB, id);
    return c.json({ success: true, data: null });
  } catch (err) {
    throw err;
  }
});

// GET /api/friends/:id/fields
//
// 個人情報の項目は attribute.personal_info.view（またはedit）の個別権限で
// 絞る（。owner/adminは常に通る）。閲覧できる人が開いたときは記録を残す。
friendFields.get(
  '/api/friends/:id/fields',
  requireRole('owner', 'admin', 'staff'),
  requireVisibleFriend,
  async (c) => {
    try {
      const friendId = c.req.param('id');
      const staff = c.get('staff');
      // 編集キーだけを持つ人は「読めないのに書ける」にならないよう、
      // edit でも閲覧を認める。deny-by-defaultは鍵を持たないstaff。
      const canSeePersonal = !!staff
        && (hasStaffPermission(c, 'attribute.personal_info.view')
          || hasStaffPermission(c, 'attribute.personal_info.edit'));

      const friend = await getFriendById(c.env.DB, friendId);
      const allowed = await getFriendFieldsForScope(c.env.DB, {tenantId:staff?.tenantId ?? DEFAULT_TENANT_ID,lineAccountId:friend?.line_account_id ?? ''});
      const allowedIds = new Set(allowed.map(field => field.id));
      const rows = (await getFriendFieldsWithValues(c.env.DB, friendId)).filter(field => (allowedIds.has(field.id) || field.field_key.startsWith('fixed_')) && field.status !== 'archived');
      if (friend?.line_account_id && rows.some(field=>field.field_key==='fixed_allergy')) {
        const { options } = await accountAllergyOptions(c.env.DB, friend.line_account_id);
        for (const field of rows) if (field.field_key === 'fixed_allergy') field.options_json = JSON.stringify(options);
      }
      const visible = rows.filter((r) => r.is_personal === 0 || canSeePersonal);
      const hiddenCount = rows.length - visible.length;

    if (canSeePersonal && rows.some((r) => r.is_personal === 1 && r.value)) {
      // 個人情報保護法上の利用記録。値が入っている項目を実際に見たときだけ残す。
      // 「項目があること」を見ただけでは閲覧にあたらない。
      const audit = recordLoginAudit(c.env.DB, {
        adminUserId: staff?.id ?? null,
        lineAccountId: friend?.line_account_id ?? null,
        action: 'view_personal',
        screen: `/friends/${friendId}`,
      });
      // 応答を待たせずに書きたいが、記録が消えては意味がない。
      // waitUntil が使える場面ではそれに任せ、無ければ待つ。
      // c.executionCtx は無いときに例外を投げるので、参照自体を守る。
      let deferred = false;
      try {
        c.executionCtx.waitUntil(audit);
        deferred = true;
      } catch {
        deferred = false;
      }
      if (!deferred) await audit;
    }

      return c.json({
        success: true,
        data: {
          items: visible.map(serialize),
          // 「見えない項目がある」ことは伝える。何があるかは伝えない。
          hiddenPersonalCount: hiddenCount,
        },
      });
    } catch (err) {
      throw err;
    }
  },
);

/** 送られたアレルギーが、今の保存値と同じ品目の集まりか（整えた後の文字で比べる。並び順は見ない）。 */
async function allergyUnchanged(db: D1Database, friendId: string, fieldId: string, raw: unknown): Promise<boolean> {
  const current = ((await getFriendFieldsWithValues(db, friendId)) ?? []).find(field => field.id === fieldId);
  // 形の壊れた値は「同じ」にしない（ふだんの確かめで断る）。今の保存値の文字だけは長さで断らない。
  const checked = validateAllergyValues(raw, { keep: current?.value ?? null });
  if (!checked.ok) return false;
  const before = allergyValues(current?.value ?? null);
  return before.length === checked.values.length && checked.values.every(value => before.includes(value));
}

// PUT /api/friends/:id/fields
//
// まとめて更新する。EC を正としている項目は書き換えず、理由を warnings で返す。
// 黙って無視すると「保存したのに戻る」という形で表に出る。
//
// 個人情報の項目だけ attribute.personal_info.edit を持つ staff に
// 開ける。それ以外の項目は owner/admin のみ。staff が個人情報以外の項目を
// 送ってきた分は保存せず warnings で返す。
friendFields.put('/api/friends/:id/fields', requireRole('owner', 'admin', 'staff'), requireVisibleFriend, inputJsonBoundary({"values":["object"]}), async (c) => {
  try {
    const friendId = c.req.param('id');
    const staff = c.get('staff');
    if (!hasStaffPermission(c, 'attribute.personal_info.edit')) {
      return c.json(
        { success: false, error: 'この操作を実行する権限がありません' },
        403,
      );
    }
    const body = await c.req.json<{ values?: Record<string, unknown> }>();
    const values = body.values ?? {};

    const friend = await getFriendById(c.env.DB, friendId);
    const allFields = await getFriendFields(c.env.DB);
    const scopedFields = await getFriendFieldsForScope(c.env.DB, {tenantId:staff?.tenantId ?? DEFAULT_TENANT_ID,lineAccountId:friend?.line_account_id ?? ''});
    const allowedIds = new Set(scopedFields.map(field => field.id));
    const fields = allFields.filter(field => (allowedIds.has(field.id) || field.field_key.startsWith('fixed_')) && field.status !== 'archived');
    const byId = new Map(fields.map((f) => [f.id, f]));
    const warnings: string[] = [];
    const pending: Array<{ fieldId: string; value: string | null; field: FriendField }> = [];
    const errors: Array<{ fieldId: string; name: string; message: string }> = [];

    // 型に合わない値は1件も保存しない。先に全部を検証し、
    // 1つでも通らなければ422で返して書き込まない（部分保存なし）。
    for (const [fieldId, raw] of Object.entries(values)) {
      const field = byId.get(fieldId);
      if (!field) {
        if (allFields.some(field => field.id === fieldId)) return c.json({success:false,error:'この店で使える情報欄ではありません'},403);
        warnings.push(`知らない項目が含まれていたため無視しました（${fieldId}）`);
        continue;
      }
      if (staff?.role === 'staff' && field.is_personal !== 1) {
        warnings.push(`「${field.name}」は個人情報ではないため、スタッフ権限では変更できません`);
        continue;
      }
      if (field.ec_is_master === 1) {
        warnings.push(`「${field.name}」はEC側が正のため、管理画面からは変更できません`);
        continue;
      }
      // アレルギーが今の保存値と同じなら書かない（前の決まりで保存できた長い値を、ほかの項目の保存で断らない）。
      if (field.field_key === 'fixed_allergy' && await allergyUnchanged(c.env.DB, friendId, fieldId, raw)) continue;
      const checked = validateFriendFieldValue(field, raw);
      if (!checked.ok) {
        errors.push({ fieldId, name: field.name, message: checked.error });
        continue;
      }
      pending.push({ fieldId, value: checked.value, field });
    }
    if (errors.length > 0) {
      return inputError(c, { success: false, code: 'FIELD_VALUE_INVALID', error: '項目の値を確認してください', errors, fields: Object.fromEntries(errors.map(item => [`values.${item.fieldId}`, item.message])) }, 422, []);
    }

    /*
     * 複数項目の保存は同じ取引（1回のbatch）で確定する。
     * 1件ずつ書くと、途中失敗で500なのに先に書けた分が残る部分保存になる。
     * batchは原子的で、1文でも失敗したら永続変更は0件になる。
     * 値は上で validate済みの正規化ずみが pending に入っている。
     */
    if (pending.length > 0) {
      await setFriendFieldValuesForFriend(c.env.DB, {
        friendId,
        entries: pending.map((item) => ({ fieldId: item.fieldId, value: item.value })),
        updatedBy: staff?.id ?? 'unknown',
        now: jstNow(),
      });
    }

    return c.json({ success: true, data: { updated: pending.length }, warnings });
  } catch (err) {
    throw err;
  }
});

// POST /api/friend-fields/bulk
//
// 選んだ友だち全員に同じ値を入れる。人数が多いので、上限を置く。
// staff も個人情報の項目だけ、attribute.personal_info.edit を
// 持っていれば実行できる。個人情報以外の項目は従来どおり owner/admin のみ。
friendFields.post('/api/friend-fields/bulk', requireRole('owner', 'admin', 'staff'), inputJsonBoundary(), async (c) => {
  try {
    const staff = c.get('staff');
    const body = await c.req.json<{ friendIds?: unknown; fieldId?: unknown; value?: unknown; lineAccountId?: unknown }>();
    const lineAccountId = typeof body.lineAccountId === 'string' ? body.lineAccountId.trim() : '';
    if (!lineAccountId) {
      return inputError(c, { success: false, error: 'LINE公式アカウントを選んでください' }, 400, ["lineAccountId"]);
    }
    if (!staff?.tenantId) {
      return c.json({ success: false, error: '所属を確認できません' }, 403);
    }
    const accountScope = await getVisibleLineAccountScope(c.env.DB, staff);
    if (!accountScope.allowedAccountIds.includes(lineAccountId)) {
      return fail(c, 404, 'FRIEND_NOT_FOUND');
    }
    const scope = { tenantId: staff.tenantId, lineAccountId };
    const friendIds = Array.isArray(body.friendIds) ? body.friendIds.map(String) : [];
      if (friendIds.some(id=>isDeletedCustomerId(id.trim()))) return inputError(c, {success:false,code:'internal_customer',error:'削除済みのお客さまの記録は操作できません'},409,['friendIds']);
    if (friendIds.length === 0) {
      return inputError(c, { success: false, error: '対象の友だちが選ばれていません' }, 400, ["friendIds"]);
    }
    if (friendIds.length > 1000) {
      return inputError(c, { success: false, error: '一度に変更できるのは1000人までです' }, 422, ["friendIds"]);
    }
    const field = await getFriendFieldByIdForScope(c.env.DB, String(body.fieldId), scope);
    if (!field) return c.json({ success: false, error: '項目が見つかりません' }, 404);
    if (staff?.role === 'staff') {
      if (!hasStaffPermission(c, 'attribute.personal_info.edit')) {
        return c.json({ success: false, error: 'この操作を実行する権限がありません' }, 403);
      }
      if (field.is_personal !== 1) {
        return c.json({ success: false, error: 'この項目を変更する権限がありません' }, 403);
      }
    }
    if (field.ec_is_master === 1) {
      return c.json(
        { success: false, error: `「${field.name}」はEC側が正のため変更できません` },
        409,
      );
    }

    // 型に合わない値は誰にも保存しない。所属検査の前に検証し、
    // 通らなければ422で返して書き込まない（部分保存なし）。
    const checked = validateFriendFieldValue(field, body.value);
    if (!checked.ok) {
      return inputError(c, {
          success: false,
          code: 'FIELD_VALUE_INVALID',
          error: checked.error,
          errors: [{ fieldId: field.id, name: field.name, message: checked.error }],
        }, 422, ["value"]);
    }

    // 書込み前に全friendIdsの所属が要求lineAccountIdと完全一致するか検査する。
    // owner/adminが複数アカウントへアクセスできても、指定外の混在は部分更新せず404で拒否する。
    // 存在の有無・値が分からない汎用404を返す。
    for (const friendId of friendIds) {
      const friend = await getFriendById(c.env.DB, friendId);
      if (!friend || friend.line_account_id !== lineAccountId) {
        return fail(c, 404, 'FRIEND_NOT_FOUND');
      }
    }

    // 冪等keyは内容に束縛する。同じkey＋同じ内容は収束再実行、
    // 同じkey＋別内容は409、account違いの流用も409。keyなしは従来どおり。
    // keyの正準形はクライアントが送った値そのままで作る（正規化前で一致する）。
    const rawValue = typeof body.value === 'string' ? body.value : null;
    const idempotencyError = await checkBulkIdempotencyKey(c, {
      accountId: lineAccountId,
      fieldId: field.id,
      friendIds,
      value: rawValue,
    });
    if (idempotencyError) return idempotencyError;

    // 書き込みは1回のbatchで原子化する。途中で1文でも失敗したら
    // 永続変更は0件になる。値は事前validateずみの正規化ずみを使う。
    await setFriendFieldValuesBulk(c.env.DB, {
      fieldId: field.id,
      entries: friendIds.map((friendId) => ({ friendId, value: checked.value })),
      updatedBy: staff?.id ?? 'unknown',
      now: jstNow(),
    });
    return c.json({ success: true, data: { updated: friendIds.length } });
  } catch (err) {
    throw err;
  }
});

export { friendFields };
