import {FolderWriteFailure} from '../lib/folder-write-failure.js';
import {tagDefinitionError} from './tag-definition-error.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono, type Context } from 'hono';
import {
  restoreTag,
  ArchiveRestoreError,
  getTags,
  getTagsWithUsage,
  getTagDeleteImpact,
  createTag,
  assertTagNameAvailable,
  createTagsBulk,
  deleteTag,
  updateTagMileageSettings,
  getTagRetroactiveMileagePreview,
  type TagRetroactiveMileagePreview,
  getTagGroups,
  getFolderById,
  deleteFolder,
  createTagGroup,
  updateTagGroup,
  assignTagToGroup,
  reorderTags,
  normalizeTagNameForCleanup,
  createTagDefinition,
  getScopedTagDeleteImpact,
  getTagDefinition,
  TagDefinitionError,
  updateTagDefinition,
  archiveTag,
  TagArchiveError,
} from '@line-crm/db';
import type { Tag as DbTag, TagGroup as DbTagGroup, TagWithUsage } from '@line-crm/db';
import { fail } from '../lib/fail.js';

import type {
  TagCsvImportInputRow,
  TagCsvImportPreview,
  TagCsvImportResult,
  TagCsvImportRowResult,
  TagCsvImportSummary,
} from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { requireRole, denyReadOnly } from '../middleware/role-guard.js';
import { getVisibleLineAccountScope } from '../services/account-access.js';
import { listResponse } from '../lib/list-etag.js';
import {
  CommonActionValidationError,
  validateActionShape,
  validateTagAddedActionResources,
} from '../services/common-actions.js';

const tags = new Hono<Env>();

/**
 * 色を持たないタグ・色を付けていないフォルダのタグに出す灰色。
 *
 * 画面側の `--color-ink-faint` と同じ値。ここで確定した色を返さないと、
 * 受け取る側それぞれで「色が無いときどうするか」を決めることになり、
 * 画面ごとに違う灰色が出る。
 */
const TAG_NEUTRAL_COLOR = '#8b938d';

function serializeTag(row: DbTag & Partial<TagWithUsage>) {
  return {
    id: row.id,
    name: row.name,
    /*
     * 印はフォルダの色を使い、tags.color は読まない。
     * 作成・更新の戻りなどフォルダを JOIN しない経路は灰色とし、一覧の再取得で所属フォルダの色を反映する。
     */
    color: row.folder_color ?? TAG_NEUTRAL_COLOR,
    // 099以降はfoldersが正本。group_idは旧tag_groups時代の互換列で、
    // 新しい分類操作では更新されないため参照しない。
    groupId: row.folder_id ?? null,
    mileageReward: Number(row.mileage_reward ?? 0),
    referralMileageReward: Number(row.referral_mileage_reward ?? 0),
    mileageMultiplierBps: row.mileage_multiplier_bps == null
      ? null
      : Number(row.mileage_multiplier_bps),
    mileageMultiplierPriority: Number(row.mileage_multiplier_priority ?? 0),
    // 友だち一覧の「★つきタグ」列に出すか。列が無い環境でも 0 として返す。
    isStarred: Number(row.is_starred ?? 0) === 1,
    displayOrder: Number(row.display_order ?? 0),
    lineAccountId: row.line_account_id ?? null,
    description: row.description ?? null,
    manualAssignmentAllowed: Number(row.manual_assignment_allowed ?? 1) === 1,
    reapplyPolicy: row.reapply_policy ?? 'first_only',
    linkedEnabled: Number(row.linked_enabled ?? 0) === 1,
    status: row.status ?? 'active',
    version: Number(row.version ?? 1),
    updatedAt: row.updated_at ?? row.created_at,
    createdAt: row.created_at,
    ...(row.friend_count !== undefined ? { friendCount: row.friend_count } : {}),
    ...(row.assign_source ? { assignSource: row.assign_source } : {}),
    ...((row.used_in_broadcasts ?? 0) > 0
      || (row.used_in_forms ?? 0) > 0
      || (row.used_in_scenarios ?? 0) > 0
      || (row.used_in_auto_replies ?? 0) > 0
      || (row.used_in_saved_searches ?? 0) > 0
      ? {
          usedIn: {
            ...((row.used_in_broadcasts ?? 0) > 0
              ? { broadcasts: Number(row.used_in_broadcasts) } : {}),
            ...((row.used_in_forms ?? 0) > 0
              ? { forms: Number(row.used_in_forms) } : {}),
            ...((row.used_in_scenarios ?? 0) > 0
              ? { scenarios: Number(row.used_in_scenarios) } : {}),
            ...((row.used_in_auto_replies ?? 0) > 0
              ? { autoReplies: Number(row.used_in_auto_replies) } : {}),
            ...((row.used_in_saved_searches ?? 0) > 0
              ? { savedSearches: Number(row.used_in_saved_searches) } : {}),
          },
        }
      : {}),
    ...((row.other_action_count ?? 0) > 0
      ? { otherActionCount: Number(row.other_action_count) }
      : {}),
    ...(row.cleanup_reasons !== undefined
      ? { cleanupReasons: row.cleanup_reasons }
      : {}),
  };
}

function requestedLineAccountId(c: Context<Env>, body?: Record<string, unknown>): string | null {
  const value = body?.lineAccountId
    ?? body?.accountId
    ?? c.req.query('lineAccountId')
    ?? c.req.query('account_id');
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function requireVisibleLineAccount(c: Context<Env>, id: string): Promise<Response | null> {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  if (!scope.ids.includes(id)) {
    return c.json({ success: false, error: '対象のLINE公式アカウントが見つかりません' }, 404);
  }
  return null;
}

async function visibleTag(c: Context<Env>, id: string): Promise<DbTag | Response> {
  const tag = await c.env.DB.prepare('SELECT * FROM tags WHERE id = ?').bind(id).first<DbTag>();
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  const requested = requestedLineAccountId(c);
  if (!tag || (tag.line_account_id == null ? !scope.canSeeUnassigned
    : !scope.allowedAccountIds.includes(tag.line_account_id) || Boolean(requested && tag.line_account_id !== requested))) {
    return c.json({ success: false, error: 'Not found' }, 404);
  }
  return tag;
}

/**
 * 旧作成・CSV一括の作り先所属を決める。
 *
 * 要求の自己申告だけを信じない。明示IDは許可scopeで検証し、指定なしは
 * 割当が1件に絞れるときだけ自動確定する。所属なし・既定統括への補完は作らない。
 */
async function resolveLegacyTagAccount(
  c: Context<Env>,
  body?: Record<string, unknown>,
): Promise<{ accountId: string } | { error: Response }> {
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  const explicit = requestedLineAccountId(c, body);
  if (explicit) {
    const denied = await requireVisibleLineAccount(c, explicit);
    if (denied) return { error: denied };
    return { accountId: explicit };
  }
  if (scope.allowedAccountIds.length === 1) {
    return { accountId: scope.allowedAccountIds[0] };
  }
  return { error: fail(c, 400, 'ACCOUNT_ID_REQUIRED', {}, ["lineAccountId"]) };
}

async function visibleTagFolder(c: Context<Env>, id: string, accountId?: string | null): Promise<Response | null> {
  const folder = await getFolderById(c.env.DB, id);
  const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
  if (!folder || folder.kind !== 'tag' || (folder.account_id == null ? !scope.canSeeUnassigned
    : !scope.allowedAccountIds.includes(folder.account_id))
    || (accountId !== undefined && (folder.account_id ?? null) !== accountId)) {
    return c.json({ success: false, error: 'Not found' }, 404);
  }
  return null;
}


function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

function nullableText(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === 'string' ? value.trim() || null : undefined;
}

function integer(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  field: string,
): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new CommonActionValidationError(
      'value_invalid',
      `${field}は${minimum}〜${maximum}の整数で指定してください`,
      field,
    );
  }
  return parsed;
}

function parseMileage(value: unknown, required: boolean) {
  if (value === undefined && !required) return undefined;
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const multiplierRaw = source.multiplier;
  const multiplier = multiplierRaw === undefined || multiplierRaw === null || multiplierRaw === ''
    ? null
    : integer(multiplierRaw, 0, 1000, 100000, 'mileage.multiplier');
  return {
    self: integer(source.self, 0, 0, 1_000_000, 'mileage.self'),
    referrer: integer(source.referrer, 0, 0, 1_000_000, 'mileage.referrer'),
    multiplier,
    priority: integer(source.priority, 0, 0, 1000, 'mileage.priority'),
  };
}

function parseActions(value: unknown) {
  if (value === undefined) return undefined;
  if (Array.isArray(value) && value.length === 0) return [];
  return validateActionShape(value);
}

function tagDefinitionResponse(detail: Awaited<ReturnType<typeof getTagDefinition>>) {
  if (!detail) return null;
  const tag = serializeTag(detail.tag);
  return {
    // 旧画面は data.id を読む。新契約は data.tag.id を読むため両方を返す。
    ...tag,
    tag,
    automation: detail.automation,
  };
}

// ─── 既存友だちへの遡及マイル：事前計算と照合──────────────
//
// 「既存の友だちにも適用する」を付けて保存するとき、クライアントが数えた
// 人数・合計マイルではなくサーバー側で数えた結果を画面に出し、その結果と
// 引き換えの previewToken を発行する。実行時に同じ計算をやり直して、
// 対象やマイルがズレていたら 409 で止め、もう一度確認させる。
const RETROACTIVE_PREVIEW_TTL_MS = 15 * 60 * 1000;
const RETROACTIVE_TOKEN_PREFIX = 'rtv1';

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function retroactiveSnapshot(
  preview: TagRetroactiveMileagePreview,
  self: number,
  referrer: number,
  expiresAtMs: number,
): string {
  return [
    RETROACTIVE_TOKEN_PREFIX,
    preview.tagId,
    self,
    referrer,
    expiresAtMs,
    [...preview.selfTargetIds].sort().join(','),
    [...preview.referralTargetIds].sort().join(','),
  ].join('|');
}

async function issueRetroactivePreviewToken(
  preview: TagRetroactiveMileagePreview,
  self: number,
  referrer: number,
): Promise<{ token: string; expiresAtMs: number }> {
  const expiresAtMs = Date.now() + RETROACTIVE_PREVIEW_TTL_MS;
  const token = `${RETROACTIVE_TOKEN_PREFIX}.${expiresAtMs}.${await sha256Hex(
    retroactiveSnapshot(preview, self, referrer, expiresAtMs),
  )}`;
  return { token, expiresAtMs };
}

/**
 * applyToExisting の実行を previewToken で守る。
 * 返すのは「止めるための Response」。null なら続けてよい。
 */
async function requireRetroactivePreviewMatch(
  c: Context<Env>,
  tagId: string,
  mileage: { self: number; referrer: number },
  token: unknown,
): Promise<Response | null> {
  if (typeof token !== 'string' || token.trim() === '') {
    return inputError(c, {
      success: false,
      code: 'RETROACTIVE_PREVIEW_REQUIRED',
      error: '遡及の前に対象と合計マイルを再計算して確認してください。',
    }, 422, ["retroactivePreviewToken"]);
  }
  const parts = token.split('.');
  const expiresAtMs = Number(parts[1]);
  if (parts.length !== 3 || parts[0] !== RETROACTIVE_TOKEN_PREFIX || !Number.isFinite(expiresAtMs)) {
    return inputError(c, {
      success: false,
      code: 'RETROACTIVE_PREVIEW_REQUIRED',
      error: '遡及の前に対象と合計マイルを再計算して確認してください。',
    }, 422, ["retroactivePreviewToken"]);
  }
  if (expiresAtMs < Date.now()) {
    return c.json({
      success: false,
      code: 'RETROACTIVE_PREVIEW_STALE',
      error: '確認してから時間が経ちました。もう一度対象と合計を確認してください。',
    }, 409);
  }
  const preview = await getTagRetroactiveMileagePreview(c.env.DB, tagId);
  if (!preview) return c.json({ success: false, error: 'タグが見つかりません' }, 404);
  const expected = await sha256Hex(retroactiveSnapshot(preview, mileage.self, mileage.referrer, expiresAtMs));
  if (expected !== parts[2]) {
    return c.json({
      success: false,
      code: 'RETROACTIVE_PREVIEW_STALE',
      error: '確認した時点から対象や条件が変わりました。もう一度対象と合計を確認してください。',
    }, 409);
  }
  return null;
}

function serializeTagGroup(row: DbTagGroup) {
  return {
    id: row.id,
    accountId: row.account_id ?? null,
    name: row.name,
    sortOrder: Number(row.sort_order ?? 0),
    // 色はフォルダに付く。属するタグの印にこの色を出す。
    color: row.color ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 色は #RRGGBB だけ。名前付きの色を混ぜると画面での見た目が揃わない。 */
const GROUP_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const TAG_IMPORT_MAX_ROWS = 500;
const TAG_NAME_MAX_LENGTH = 60;
const TAG_NAME_CONTROL_CHARACTER_PATTERN = /[\u0000-\u001F\u007F]/u;

type PlannedTagImportRow = TagCsvImportRowResult & { groupId?: string | null };

function importSummary(rows: TagCsvImportRowResult[]): TagCsvImportSummary {
  return {
    total: rows.length,
    ready: rows.filter((row) => row.status === 'ready').length,
    created: rows.filter((row) => row.status === 'created').length,
    skipped: rows.filter((row) => row.status === 'skipped').length,
    invalid: rows.filter((row) => row.status === 'invalid').length,
    failed: rows.filter((row) => row.status === 'failed').length,
  };
}

function importOutcome(summary: TagCsvImportSummary): TagCsvImportResult['outcome'] {
  const rejected = summary.invalid + summary.failed;
  if (summary.created > 0 && rejected > 0) return 'partial';
  if (summary.created === 0 && rejected > 0) return 'failed';
  return 'success';
}

function parseImportRows(body: unknown):
  | { ok: true; rows: TagCsvImportInputRow[] }
  | { ok: false; status: 400 | 422; error: string } {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { rows?: unknown }).rows)) {
    return { ok: false, status: 400, error: 'rows is required' };
  }
  const rows = (body as { rows: unknown[] }).rows;
  if (rows.length === 0) {
    return { ok: false, status: 400, error: 'rows must not be empty' };
  }
  if (rows.length > TAG_IMPORT_MAX_ROWS) {
    return {
      ok: false,
      status: 422,
      error: `一度に登録できるのは${TAG_IMPORT_MAX_ROWS}件までです`,
    };
  }
  return {
    ok: true,
    rows: rows.map((raw, index) => {
      const source = raw && typeof raw === 'object'
        ? raw as { line?: unknown; name?: unknown; folderName?: unknown }
        : {};
      const line = Number(source.line);
      return {
        line: Number.isInteger(line) && line > 0 ? line : index + 2,
        name: typeof source.name === 'string' ? source.name : '',
        folderName: typeof source.folderName === 'string' ? source.folderName : '',
      };
    }),
  };
}

function planTagImport(
  inputRows: TagCsvImportInputRow[],
  existingTags: DbTag[],
  groups: DbTagGroup[],
): PlannedTagImportRow[] {
  const existingNames = new Set(
    existingTags.map((tag) => normalizeTagNameForCleanup(tag.name)).filter(Boolean),
  );
  const groupsByName = new Map<string, DbTagGroup[]>();
  for (const group of groups) {
    const key = normalizeTagNameForCleanup(group.name);
    groupsByName.set(key, [...(groupsByName.get(key) ?? []), group]);
  }
  const acceptedNames = new Set<string>();

  return inputRows.map((input, index) => {
    const line = input.line ?? index + 2;
    const name = input.name.trim();
    const folderName = (input.folderName ?? '').trim();
    const base = { line, name, folderName };
    if (!name) {
      return { ...base, status: 'invalid', code: 'name_required', message: 'タグ名を入力してください' };
    }
    const nameCharacters = Array.from(name);
    if (nameCharacters.length > TAG_NAME_MAX_LENGTH) {
      return {
        ...base,
        status: 'invalid',
        code: 'name_too_long',
        message: `タグ名は${TAG_NAME_MAX_LENGTH}文字以内にしてください`,
      };
    }
    const invalidCharacterIndex = nameCharacters.findIndex((character) =>
      TAG_NAME_CONTROL_CHARACTER_PATTERN.test(character));
    if (invalidCharacterIndex >= 0) {
      return {
        ...base,
        status: 'invalid',
        code: 'invalid_character',
        message: `改行や制御文字はタグ名に使えません（${invalidCharacterIndex + 1}文字目）`,
      };
    }

    const normalizedName = normalizeTagNameForCleanup(name);
    if (existingNames.has(normalizedName)) {
      return {
        ...base,
        status: 'skipped',
        code: 'already_exists',
        message: '同じ名前のタグがすでにあります',
      };
    }
    if (acceptedNames.has(normalizedName)) {
      return {
        ...base,
        status: 'skipped',
        code: 'duplicate_in_file',
        message: 'CSV内で同じタグ名が重複しています',
      };
    }

    let groupId: string | null = null;
    if (folderName) {
      const matches = groupsByName.get(normalizeTagNameForCleanup(folderName)) ?? [];
      if (matches.length === 0) {
        acceptedNames.add(normalizedName);
        return {
          ...base,
          status: 'ready',
          code: 'folder_not_found',
          message: 'フォルダが見つからないため、未分類として登録します',
          groupId: null,
        };
      }
      if (matches.length > 1) {
        return {
          ...base,
          status: 'invalid',
          code: 'folder_ambiguous',
          message: '同じ名前のフォルダが複数あるため選べません',
        };
      }
      groupId = matches[0].id;
    }

    acceptedNames.add(normalizedName);
    return { ...base, status: 'ready', groupId };
  });
}

async function loadTagImportPlan(
  db: D1Database,
  inputRows: TagCsvImportInputRow[],
  lineAccountId: string,
): Promise<PlannedTagImportRow[]> {
  const [allTags, groups] = await Promise.all([
    getTags(db, { allowedAccountIds: [lineAccountId], canSeeUnassigned: true }),
    getTagGroups(db, { allowedAccountIds: [lineAccountId], canSeeUnassigned: false }),
  ]);
  // 同名の衝突先は作り先所属と所属なし(全体一意のため)だけを見る。
  const existingTags = allTags.filter(
    (tag) => tag.line_account_id == null || tag.line_account_id === lineAccountId,
  );
  return planTagImport(inputRows, existingTags, groups);
}

function publicImportRow(row: PlannedTagImportRow): TagCsvImportRowResult {
  const { groupId: _groupId, ...result } = row;
  return result;
}

async function readImportRows(c: Context<Env>): Promise<
  | { ok: true; rows: TagCsvImportInputRow[] }
  | { ok: false; status: 400 | 422; error: string }
> {
  try {
    return parseImportRows(await c.req.json<unknown>());
  } catch {
    return { ok: false, status: 400, error: 'JSON形式のrowsを送ってください' };
  }
}

// --- タグの親分類 ---------------------------------------------------------
//
// 分類そのものの読み書き。個々のタグの所属は PATCH /api/tags/:id/group で扱う。
// 経路を /api/tag-groups にしているのは、/api/tags/:id と衝突させないため
// （Hono は先に登録した方が勝つので、/api/tags/groups だと :id に食われる）。

// GET /api/tag-groups
tags.get('/api/tag-groups', async (c) => {
  try {
    const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
    const requested = requestedLineAccountId(c);
    if (requested && !scope.allowedAccountIds.includes(requested)) return c.json({ success: false, error: 'Not found' }, 404);
    const items = await getTagGroups(c.env.DB, {
      ...scope,
      allowedAccountIds: requested ? [requested] : scope.allowedAccountIds,
    });
    return c.json({ success: true, data: items.map(serializeTagGroup) });
  } catch (err) {
    throw err;
  }
});

// POST /api/tag-groups
tags.post('/api/tag-groups', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<{ name?: unknown; sortOrder?: unknown; color?: unknown }>();
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return inputError(c, { success: false, error: 'name is required' }, 400, ["name"]);
    let color: string | null = null;
    if (body.color !== undefined && body.color !== null && body.color !== '') {
      const raw = String(body.color);
      if (!GROUP_COLOR_PATTERN.test(raw)) {
        return inputError(c, { success: false, error: '色は #RRGGBB の形で指定してください' }, 400, ["color"]);
      }
      color = raw;
    }
    if (name.length > 60) {
      return inputError(c, { success: false, error: 'name must be 60 characters or fewer' }, 400, ["name"]);
    }
    const sortOrder = body.sortOrder === undefined ? 0 : Number(body.sortOrder);
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10_000) {
      return inputError(c, { success: false, error: 'sortOrder must be an integer between 0 and 10000' }, 400, ["sortOrder"]);
    }
    const accountId = requestedLineAccountId(c, body as Record<string, unknown>);
    const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
    if (accountId ? !scope.allowedAccountIds.includes(accountId) : !scope.canSeeUnassigned) {
      return c.json({ success: false, error: 'Not found' }, 404);
    }
    const group = await createTagGroup(c.env.DB, { name, sortOrder, color, ...(accountId ? { accountId } : {}) });
    return c.json({ success: true, data: serializeTagGroup(group) }, 201);
  } catch (err) {
    throw err;
  }
});


tags.patch('/api/tag-groups/:id', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<{ name?: unknown; sortOrder?: unknown; color?: unknown }>();
    const patch: { name?: string; sortOrder?: number; color?: string | null } = {};
    if ('color' in body) {
      const raw = body.color;
      if (raw === null || raw === '') {
        patch.color = null;
      } else {
        const value = String(raw);
        if (!GROUP_COLOR_PATTERN.test(value)) {
          return inputError(c, { success: false, error: '色は #RRGGBB の形で指定してください' }, 400, ["color"]);
        }
        patch.color = value;
      }
    }
    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) return inputError(c, { success: false, error: 'name must not be empty' }, 400, ["name"]);
      if (name.length > 60) {
        return inputError(c, { success: false, error: 'name must be 60 characters or fewer' }, 400, ["name"]);
      }
      patch.name = name;
    }
    if (body.sortOrder !== undefined) {
      const sortOrder = Number(body.sortOrder);
      if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10_000) {
        return inputError(c, { success: false, error: 'sortOrder must be an integer between 0 and 10000' }, 400, ["sortOrder"]);
      }
      patch.sortOrder = sortOrder;
    }
    const denied = await visibleTagFolder(c, c.req.param('id'), requestedLineAccountId(c, body as Record<string, unknown>) ?? undefined);
    if (denied) return denied;
    const group = await updateTagGroup(c.env.DB, c.req.param('id'), patch);
    if (!group) return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({ success: true, data: serializeTagGroup(group) });
  } catch (err) {
    throw new FolderWriteFailure(err,'tag_group_update');
  }
});

// フォルダを消してもタグは残り、ON DELETE SET NULL で未分類へ戻る。
tags.delete('/api/tag-groups/:id', requireRole('owner', 'admin'), async (c) => {
  try {
    const denied = await visibleTagFolder(c, c.req.param('id'), requestedLineAccountId(c) ?? undefined);
    if (denied) return denied;
    if (!(await deleteFolder(c.env.DB, c.req.param('id')))) return c.json({ success: false, error: 'folder_scope_conflict' }, 409);
    return c.json({ success: true, data: null });
  } catch (err) {
    throw err;
  }
});

// PATCH /api/tags/:id/group - move one tag into a group (null = 未分類)
tags.patch('/api/tags/:id/group', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<{ groupId?: unknown }>();
    const raw = body.groupId;
    const groupId = raw === null || raw === '' || raw === undefined ? null : String(raw);
    const current = await visibleTag(c, c.req.param('id'));
    if (current instanceof Response) return current;
    if (groupId) {
      const denied = await visibleTagFolder(c, groupId, current.line_account_id ?? null);
      if (denied) return denied;
    }
    const tag = await assignTagToGroup(c.env.DB, c.req.param('id'), groupId);
    if (!tag) return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({ success: true, data: serializeTag(tag) });
  } catch (err) {
    // 存在しない分類を指定した場合。500 にすると原因が分からない。
    if (err instanceof Error && err.message.includes('FOREIGN KEY constraint')) {
      return fail(c, 400, 'GROUP_NOT_FOUND', {}, ["groupId"]);
    }
    throw err;
  }
});

// 件数と利用集計は管理画面の withCounts=1 だけで取得し、多数の選択欄や絞込は軽い一覧のままにする。
tags.get('/api/tags', async (c) => {
  try {
    const scope = await getVisibleLineAccountScope(c.env.DB, c.get('staff'));
    const requestedAccountId = requestedLineAccountId(c);
    if (requestedAccountId && !scope.allowedAccountIds.includes(requestedAccountId)) {
      return c.json({ success: false, error: '対象のLINE公式アカウントが見つかりません' }, 404);
    }
    const withCounts = c.req.query('withCounts') === '1';
    const readScope = {
      allowedAccountIds: requestedAccountId ? [requestedAccountId] : scope.allowedAccountIds,
      canSeeUnassigned: !requestedAccountId && scope.canSeeUnassigned,
    };
    const items = withCounts
      ? await getTagsWithUsage(c.env.DB, readScope)
      : await getTags(c.env.DB, readScope);
    const allowedIds = requestedAccountId ? [requestedAccountId] : scope.allowedAccountIds;
    const visibleItems = items.filter((item) => item.line_account_id == null
      ? !requestedAccountId && scope.canSeeUnassigned
      : allowedIds.includes(item.line_account_id));
    // 同じ中身なら304（list-etag）。
    return listResponse(c, { success: true, data: visibleItems.map(serializeTag) });
  } catch (err) {
    throw err;
  }
});

// POST /api/tags/import/preview - CSVから読み取った行を保存せずに検査する
tags.post('/api/tags/import/preview', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    // 確認だけでも作り先所属を確定し、所属なし行の計画を作らない。
    const resolved = await resolveLegacyTagAccount(c);
    if ('error' in resolved) return resolved.error;
    const input = await readImportRows(c);
    if (!input.ok) {
      return inputError(c, { success: false, error: input.error }, input.status, []);
    }
    const planned = await loadTagImportPlan(c.env.DB, input.rows, resolved.accountId);
    const rows = planned.map(publicImportRow);
    const data: TagCsvImportPreview = { summary: importSummary(rows), rows };
    return c.json({ success: true, data });
  } catch (err) {
    throw err;
  }
});

// POST /api/tags/import - 検査をやり直し、登録可能な行だけを登録する
tags.post('/api/tags/import', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    // 作り先所属を確定し、所属なし行を作らない。
    const resolved = await resolveLegacyTagAccount(c);
    if ('error' in resolved) return resolved.error;
    const importAccountId = resolved.accountId;
    const input = await readImportRows(c);
    if (!input.ok) {
      return inputError(c, { success: false, error: input.error }, input.status, []);
    }
    const planned = await loadTagImportPlan(c.env.DB, input.rows, importAccountId);
    const readyRows = planned.filter((row) => row.status === 'ready');
    const created = readyRows.length > 0
      ? await createTagsBulk(
          c.env.DB,
          readyRows.map((row) => ({ name: row.name, groupId: row.groupId ?? null })),
        )
      : [];
    const createdTagIds: string[] = [];
    let createIndex = 0;
    const rows: TagCsvImportRowResult[] = planned.map((row) => {
      if (row.status !== 'ready') return publicImportRow(row);
      const result = created[createIndex++];
      if (result?.status === 'created' && result.tagId) {
        createdTagIds.push(result.tagId);
        return { ...publicImportRow(row), status: 'created', tagId: result.tagId };
      }
      if (result?.status === 'skipped') {
        return {
          ...publicImportRow(row),
          status: 'skipped',
          code: 'already_exists',
          message: '同じ名前のタグが先に登録されたため見送りました',
        };
      }
      return {
        ...publicImportRow(row),
        status: 'failed',
        code: 'create_failed',
        message: 'タグを登録できませんでした',
      };
    });

    // 一括作成は所属なしで入るため、確定した所属を付け直す(D1の100バインド上限に収める)。
    // 付け直しに失敗したら所属なし行を残さず消してから500にする。
    const deleteCreatedTags = async () => {
      for (let offset = 0; offset < createdTagIds.length; offset += 90) {
        const chunk = createdTagIds.slice(offset, offset + 90);
        await c.env.DB.prepare(
          `DELETE FROM tags WHERE id IN (${chunk.map(() => '?').join(',')})`,
        ).bind(...chunk).run();
      }
    };
    try {
      for (let offset = 0; offset < createdTagIds.length; offset += 90) {
        const chunk = createdTagIds.slice(offset, offset + 90);
        await c.env.DB.prepare(
          `UPDATE tags SET line_account_id = ? WHERE id IN (${chunk.map(() => '?').join(',')})`,
        ).bind(importAccountId, ...chunk).run();
      }
    } catch (updateError) {
      await deleteCreatedTags();
      throw updateError;
    }

    const summary = importSummary(rows);
    const data: TagCsvImportResult = { summary, rows, outcome: importOutcome(summary) };
    return c.json({ success: true, data });
  } catch (err) {
    throw err;
  }
});

// GET /api/tags/:id/delete-impact - 削除前に失われる付与と設定を確認する
tags.get(
  '/api/tags/:id/delete-impact',
  requireRole('owner', 'admin'),
  async (c) => {
    try {
      const current = await visibleTag(c, c.req.param('id'));
      if (current instanceof Response) return current;
      const lineAccountId = requestedLineAccountId(c);
      if (lineAccountId) {
        const denied = await requireVisibleLineAccount(c, lineAccountId);
        if (denied) return denied;
      }
      // 保管済み(archived)タグも削除影響は確認できる必要がある。
      const impact = lineAccountId
        ? await getScopedTagDeleteImpact(c.env.DB, c.req.param('id'), lineAccountId, { includeArchived: true })
        : await getTagDeleteImpact(c.env.DB, c.req.param('id'));
      if (!impact) return c.json({ success: false, error: 'Not found' }, 404);
      return c.json({ success: true, data: impact });
    } catch (err) {
      throw err;
    }
  },
);

// 正本名。旧画面の delete-impact は件数オブジェクトを維持し、こちらは明細配列を返す。
tags.get('/api/tags/:id/dependencies', requireRole('owner', 'admin'), async (c) => {
  try {
    const lineAccountId = requestedLineAccountId(c);
    if (!lineAccountId) {
      return fail(c, 400, 'ACCOUNT_ID_REQUIRED');
    }
    const denied = await requireVisibleLineAccount(c, lineAccountId);
    if (denied) return denied;
    // 編集画面(archived タグでも開く。)がここを読むため、除外しない。
    const impact = await getScopedTagDeleteImpact(c.env.DB, c.req.param('id'), lineAccountId, { includeArchived: true });
    if (!impact) return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({
      success: true,
      data: {
        ...impact,
        referenceCounts: impact.references,
        references: impact.referenceItems,
      },
    });
  } catch (error) {
    throw error;
  }
});

// GET /api/tags/:id?withActions=1 - タグ設定と共通アクション下書きを同時に読む
tags.get('/api/tags/:id', requireRole('owner', 'admin'), async (c) => {
  try {
    const lineAccountId = requestedLineAccountId(c);
    if (!lineAccountId) {
      return fail(c, 400, 'ACCOUNT_ID_REQUIRED');
    }
    const denied = await requireVisibleLineAccount(c, lineAccountId);
    if (denied) return denied;
    // 編集画面が保管済みタグでも開けるよう、除外しない。
    const detail = await getTagDefinition(c.env.DB, c.req.param('id'), lineAccountId, { includeArchived: true });
    if (!detail) return fail(c, 404, 'TAG_NOT_FOUND');
    return c.json({
      success: true,
      data: c.req.query('withActions') === '1'
        ? tagDefinitionResponse(detail)
        : serializeTag(detail.tag),
    });
  } catch (error) {
    throw error;
  }
});

/**
 * PATCH /api/tags/reorder — 並び順をまとめて書く。
 *
 * 経路が /api/tags/:id より前にあるのは、:id に "reorder" として
 * 食われないようにするため。/api/tag-groups を分けているのと同じ理由。
 */
tags.patch('/api/tags/reorder', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<{ ids?: unknown }>();
    if (!Array.isArray(body.ids) || body.ids.some((v) => typeof v !== 'string')) {
      return inputError(c, { success: false, error: 'ids must be an array of tag ids' }, 400, ["ids"]);
    }
    // 画面に出ている数より極端に多い並びは受けない。取り違えか壊れた要求。
    if (body.ids.length > 500) {
      return inputError(c, { success: false, error: 'too many ids' }, 400, ["ids"]);
    }
    if (new Set(body.ids).size !== body.ids.length) {
      return inputError(c, { success: false, error: 'ids must not contain duplicates' }, 400, ["ids"]);
    }
    for (const id of body.ids as string[]) {
      const current = await visibleTag(c, id);
      if (current instanceof Response) return current;
    }
    await reorderTags(c.env.DB, body.ids as string[], await getVisibleLineAccountScope(c.env.DB, c.get('staff')));
    return c.json({ success: true, data: { updated: body.ids.length } });
  } catch (err) {
    throw err;
  }
});

/**
 * POST /api/tags/:id/retroactive-preview — 遡及実行の前に対象を数える。
 *
 * 「既存の友だちにも適用」を付ける前に、対象人数・付与済み除外・
 * 紹介者対象・合計マイルをサーバー側で計算して返す。返す previewToken は
 * PATCH /api/tags/:id や /mileage で applyToExisting を実行するときの
 * 引き換え券で、実行時に同じ計算をやり直して一致しないと止める。
 */
tags.post('/api/tags/:id/retroactive-preview', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const detail = await visibleTag(c, c.req.param('id'));
    if (detail instanceof Response) return detail;
    // 所属をbodyで送った場合も、タグの所属と一致しなければ404で伏せる。
    const requested = requestedLineAccountId(c, body);
    if (requested && detail.line_account_id !== requested) {
      return c.json({ success: false, error: 'Not found' }, 404);
    }
    // マイルを送らなければ保存済みの値で数える。画面は入力中の値を送る。
    const mileage = parseMileage(body.mileage, false);
    const self = mileage?.self ?? Number(detail.mileage_reward ?? 0);
    const referrer = mileage?.referrer ?? Number(detail.referral_mileage_reward ?? 0);
    const preview = await getTagRetroactiveMileagePreview(c.env.DB, detail.id);
    if (!preview) return c.json({ success: false, error: 'タグが見つかりません' }, 404);
    const { token, expiresAtMs } = await issueRetroactivePreviewToken(preview, self, referrer);
    return c.json({
      success: true,
      data: {
        tagId: preview.tagId,
        lineAccountId: preview.lineAccountId,
        friendCount: preview.friendIds.length,
        selfTargets: preview.selfTargetIds.length,
        selfExcluded: preview.selfExcludedIds.length,
        referralTargets: preview.referralTargetIds.length,
        referralExcluded: preview.referralExcludedIds.length,
        selfMiles: preview.selfTargetIds.length * self,
        referralMiles: preview.referralTargetIds.length * referrer,
        totalMiles:
          preview.selfTargetIds.length * self
          + preview.referralTargetIds.length * referrer,
        expiresAt: new Date(expiresAtMs).toISOString(),
        previewToken: token,
      },
    });
  } catch (err) {
    // mileage の値が不正なら422で返す（PATCHと同じ扱い）。
    const handled = tagDefinitionError(c, err);
    if (handled) return handled;
    throw err;
  }
});

/**
 * PATCH /api/tags/:id — 名前と色を変える。
 *
 * 一覧の表からマイルの列を外して編集画面へ移したときに要るようになった。
 * それまでは作るときにしか決められず、打ち間違えたタグは消して作り直す
 * しかなかった。作り直すと、付いていた友だちの分がすべて外れる。
 *
 * 分類の付け替えは /group、マイルは /mileage が持っている。ここでは
 * 触らない。
 */
tags.patch('/api/tags/:id', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    // タグ自身は色を持たない(115以前の名残)。受けて保存すると読む側は無視するので
    // 「保存したのに出ない」になる。版の有無にかかわらず400で案内する（従来どおり）。
    if (body.color !== undefined && body.color !== null) {
      return inputError(c, { success: false, error: 'tag color is not supported; set the folder color instead' }, 400, ["color"]);
    }
    // expectedVersion は必須。無し・不正は400、古い版は409。
    // 保管済み(archived)タグの保護は updateTagDefinition 側（変更なし）。
    // 順序は秘匿が先(差し戻し)。範囲外・不在は404で伏せ、許可対象にだけ
    // 版の400を返す。版を先にすると範囲外のIDの有無が400/404で見分けられる。
    {
      const lineAccountId = requestedLineAccountId(c, body);
      if (lineAccountId) {
        const denied = await requireVisibleLineAccount(c, lineAccountId);
        if (denied) return denied;
      } else {
        const current = await visibleTag(c, c.req.param('id'));
        if (current instanceof Response) return current;
      }
      if (body.expectedVersion === undefined) {
        return inputError(c, { success: false, error: 'expectedVersion is required' }, 400, ["expectedVersion"]);
      }
      const expectedVersion = Number(body.expectedVersion);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        return inputError(c, { success: false, error: 'expectedVersion must be a positive integer' }, 400, ["expectedVersion"]);
      }
      // 版付き経路は従来どおり担当必須。ここへ来るのは範囲内の対象だけ。
      if (!lineAccountId) {
        return fail(c, 400, 'ACCOUNT_ID_REQUIRED', {}, ["lineAccountId"]);
      }
      const name = text(body.name);
      if (body.name !== undefined && (!name || name.length > 80)) {
        return inputError(c, { success: false, error: 'name must be between 1 and 80 characters' }, 400, ["name"]);
      }
      // レガシー分岐の廃止で落とさない。改行入りタグが一覧・CSVの表示を崩す。
      if (name !== undefined && TAG_NAME_CONTROL_CHARACTER_PATTERN.test(name)) {
        return inputError(c, { success: false, error: 'name must not contain control characters' }, 400, ["name"]);
      }
      if(body.manualAssignmentAllowed===true&&await c.env.DB.prepare('SELECT id FROM member_rank_tiers WHERE tag_id=?').bind(c.req.param('id')).first())return c.json({success:false,error:'rank_tag_managed'},403);
      const reapplyPolicy = body.reapplyPolicy;
      if (reapplyPolicy !== undefined
        && reapplyPolicy !== 'first_only'
        && reapplyPolicy !== 'every_time') {
        return inputError(c, { success: false, error: 'reapplyPolicy is invalid' }, 400, ["reapplyPolicy"]);
      }
      const actions = parseActions(
        body.actions ?? (body.automationDraft as Record<string, unknown> | undefined)?.actions,
      );
      if (actions) await validateTagAddedActionResources(c.env.DB, lineAccountId, actions);
      // 遡及実行は事前計算の照合を必須にする。確認画面で出した
      // 対象・合計とズレていれば保存も遡及もせず409で止める。
      const applyToExisting = body.applyToExisting === true;
      const mileage = body.mileage === undefined ? null : parseMileage(body.mileage, true)!;
      if (applyToExisting && mileage && (mileage.self > 0 || mileage.referrer > 0)) {
        const blocked = await requireRetroactivePreviewMatch(
          c, c.req.param('id'), { self: mileage.self, referrer: mileage.referrer },
          body.previewToken,
        );
        if (blocked) return blocked;
      }
      // 応答消失後の再送に備え、要求キーがあれば保存済みの結果を返す。
      // 任意（付けない呼び出しは従来どおり版だけで守る）。空・長すぎは400。
      const idempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? '';
      if (idempotencyKey.length > 128) {
        return inputError(c, { success: false, code: 'INVALID_IDEMPOTENCY_KEY', error: 'Idempotency-Keyは128文字以内で指定してください' }, 400, []);
      }
      const enqueueRetroactive = applyToExisting && mileage !== null
        && (mileage.self > 0 || mileage.referrer > 0);
      // タグの保存と遡及キューの投入は同じバッチで確定する。
      // 投入だけ落ちたら保存も巻き戻り、同版での再送でやり直せる。
      const saved = await updateTagDefinition(c.env.DB, {
        tagId: c.req.param('id'),
        lineAccountId,
        expectedVersion,
        ...(body.name !== undefined ? { name } : {}),
        ...(body.description !== undefined ? { description: nullableText(body.description) } : {}),
        ...(body.groupId !== undefined
          ? { groupId: body.groupId === null || body.groupId === '' ? null : String(body.groupId) }
          : {}),
        ...(body.isStarred !== undefined ? { isStarred: body.isStarred === true } : {}),
        ...(body.manualAssignmentAllowed !== undefined
          ? { manualAssignmentAllowed: body.manualAssignmentAllowed === true }
          : {}),
        ...(reapplyPolicy !== undefined ? { reapplyPolicy } : {}),
        ...(body.linkedEnabled !== undefined ? { linkedEnabled: body.linkedEnabled === true } : {}),
        ...(body.mileage !== undefined ? { mileage: parseMileage(body.mileage, true)! } : {}),
        automationId: body.automationId === undefined
          ? undefined
          : body.automationId === null ? null : String(body.automationId),
        automationDraftVersion: body.automationDraftVersion === undefined
          ? undefined
          : body.automationDraftVersion === null ? null : String(body.automationDraftVersion),
        actions,
        actorId: c.get('staff')?.id ?? null,
      }, {
        enqueueRetroactive,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return c.json({
        success: true,
        data: { ...tagDefinitionResponse(saved.detail), queued: saved.queued, replayed: saved.replayed },
      });
    }
  } catch (err) {
    const handled = tagDefinitionError(c, err);
    if (handled) return handled;
    // 未所属のname・店舗別のnormalized_name一意制約違反は409で返す。
    if (err instanceof Error && err.message.includes('UNIQUE constraint')) {
      return c.json({ success: false, error: 'tag name already exists' }, 409);
    }
    throw err;
  }
});


tags.patch('/api/tags/:id/mileage', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<{
      rewardMiles?: unknown;
      referralRewardMiles?: unknown;
      multiplierBps?: unknown;
      multiplierPriority?: unknown;
      applyToExisting?: unknown;
      previewToken?: unknown;
    }>();
    const rewardMiles = Number(body.rewardMiles ?? 0);
    const referralRewardMiles = Number(body.referralRewardMiles ?? 0);
    const multiplierBps = body.multiplierBps === null || body.multiplierBps === ''
      ? null
      : Number(body.multiplierBps);
    const multiplierPriority = Number(body.multiplierPriority ?? 0);
    const applyToExisting = body.applyToExisting === true;
    if (!Number.isInteger(rewardMiles) || rewardMiles < 0 || rewardMiles > 1_000_000) {
      return inputError(c, { success: false, error: 'rewardMiles must be an integer between 0 and 1000000' }, 400, ["rewardMiles"]);
    }
    if (!Number.isInteger(referralRewardMiles) || referralRewardMiles < 0 || referralRewardMiles > 1_000_000) {
      return inputError(c, { success: false, error: 'referralRewardMiles must be an integer between 0 and 1000000' }, 400, ["referralRewardMiles"]);
    }
    if (multiplierBps !== null && (
      !Number.isInteger(multiplierBps) || multiplierBps < 1000 || multiplierBps > 100000
    )) {
      return inputError(c, { success: false, error: 'multiplierBps must be null or an integer between 1000 and 100000' }, 400, ["multiplierBps"]);
    }
    if (!Number.isInteger(multiplierPriority) || multiplierPriority < 0 || multiplierPriority > 1000) {
      return inputError(c, { success: false, error: 'multiplierPriority must be an integer between 0 and 1000' }, 400, ["multiplierPriority"]);
    }

    const current = await visibleTag(c, c.req.param('id'));
    if (current instanceof Response) return current;
    // 遡及実行は事前計算の照合を必須にする。確認画面で出した
    // 対象・合計とズレていれば保存も遡及もせず止める。
    if (applyToExisting && (rewardMiles > 0 || referralRewardMiles > 0)) {
      const blocked = await requireRetroactivePreviewMatch(
        c, c.req.param('id'), { self: rewardMiles, referrer: referralRewardMiles },
        body.previewToken,
      );
      if (blocked) return blocked;
    }
    // マイル設定の更新と遡及キューの投入は同じバッチで確定する。
    // 投入だけ落ちたら更新も巻き戻る。
    const { tag, queued } = await updateTagMileageSettings(c.env.DB, c.req.param('id'), {
      rewardMiles,
      referralRewardMiles,
      multiplierBps,
      multiplierPriority,
    }, {
      enqueueRetroactive: applyToExisting && (rewardMiles > 0 || referralRewardMiles > 0),
    });
    if (!tag) return c.json({ success: false, error: 'Not found' }, 404);
    // 保存しただけで既存ユーザーへ付与しない。運用中アカウントでは影響が
    // 大きいため、画面で遡及を明示したときだけキューへ積む。
    return c.json({ success: true, data: { tag: serializeTag(tag), queued } });
  } catch (err) {
    throw err;
  }
});

// POST /api/tags - create tag
tags.post('/api/tags', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();

    const lineAccountId = requestedLineAccountId(c, body);
    const usesV6Contract = lineAccountId !== null
      || body.reapplyPolicy !== undefined
      || body.linkedEnabled !== undefined
      || body.mileage !== undefined
      || body.automationDraft !== undefined;
    if (usesV6Contract) {
      if (!lineAccountId) {
        return fail(c, 400, 'ACCOUNT_ID_REQUIRED', {}, ["lineAccountId"]);
      }
      const denied = await requireVisibleLineAccount(c, lineAccountId);
      if (denied) return denied;
      const name = text(body.name) ?? '';
      if (!name || name.length > 80) {
        return inputError(c, { success: false, error: 'name must be between 1 and 80 characters' }, 400, ["name"]);
      }
      const reapplyPolicy = body.reapplyPolicy ?? 'first_only';
      if (reapplyPolicy !== 'first_only' && reapplyPolicy !== 'every_time') {
        return inputError(c, { success: false, error: 'reapplyPolicy is invalid' }, 400, ["reapplyPolicy"]);
      }
      if (body.applyToExisting === true) {
        return inputError(c, { success: false, error: 'new tags cannot be applied retroactively' }, 400, ["applyToExisting"]);
      }
      const automationDraft = body.automationDraft && typeof body.automationDraft === 'object'
        && !Array.isArray(body.automationDraft)
        ? body.automationDraft as Record<string, unknown>
        : {};
      const actions = parseActions(automationDraft.actions ?? body.actions) ?? [];
      await validateTagAddedActionResources(c.env.DB, lineAccountId, actions);
      const detail = await createTagDefinition(c.env.DB, {
        lineAccountId,
        name,
        description: nullableText(body.description),
        groupId: body.groupId === null || body.groupId === '' || body.groupId === undefined
          ? null
          : String(body.groupId),
        isStarred: body.isStarred === true,
        manualAssignmentAllowed: body.manualAssignmentAllowed !== false,
        reapplyPolicy,
        linkedEnabled: body.linkedEnabled === true,
        mileage: parseMileage(body.mileage, true)!,
        actions,
        actorId: c.get('staff')?.id ?? null,
      });
      return c.json({ success: true, data: { ...tagDefinitionResponse(detail), color: detail.tag.color } }, 201);
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return inputError(c, { success: false, error: 'name is required' }, 400, ["name"]);
    }
    // 経路と同じ決まり。長い・改行入りタグが一覧・CSV・他画面の表示を崩す。
    if (name.length > 80) {
      return inputError(c, { success: false, error: 'name must be between 1 and 80 characters' }, 400, ["name"]);
    }
    if (TAG_NAME_CONTROL_CHARACTER_PATTERN.test(name)) {
      return inputError(c, { success: false, error: 'name must not contain control characters' }, 400, ["name"]);
    }

    // タグ自身は色を持たない(115以前の名残)。受けて保存すると、
    // 読む側は無視するので「保存したのに出ない」になる。400で案内する。
    if (body.color !== undefined && body.color !== null) {
      return inputError(c, { success: false, error: 'tag color is not supported; set the folder color instead' }, 400, ["color"]);
    }

    // 所属はstaffの許可scopeから確定し、所属なし行を作らない。
    const resolved = await resolveLegacyTagAccount(c, body);
    if ('error' in resolved) return resolved.error;
    const legacyAccountId = resolved.accountId;
    if (body.groupId) {
      const denied = await visibleTagFolder(c, String(body.groupId), legacyAccountId);
      if (denied) return denied;
    }
    // 名前一意は所属ごと。作り先所属でも先に確かめないと、重複時に所属なし行が残る。
    await assertTagNameAvailable(c.env.DB, name, legacyAccountId);
    const createdTag = await createTag(c.env.DB, {
      name,
      groupId:
        body.groupId === null || body.groupId === '' || body.groupId === undefined
          ? null
          : String(body.groupId),
    });
    try {
      await c.env.DB.prepare('UPDATE tags SET line_account_id = ? WHERE id = ?')
        .bind(legacyAccountId, createdTag.id).run();
    } catch (updateError) {
      // 付け直しに失敗したら所属なし行を残さず消してから500にする。
      await c.env.DB.prepare('DELETE FROM tags WHERE id = ?').bind(createdTag.id).run();
      throw updateError;
    }
    const tag = await c.env.DB.prepare('SELECT * FROM tags WHERE id = ?')
      .bind(createdTag.id).first<DbTag>();
    if (!tag) {
      throw new Error('created_tag_missing');
    }

    return c.json({ success: true, data: { ...serializeTag(tag), color: tag.color } }, 201);
  } catch (err) {
    const handled = tagDefinitionError(c, err);
    if (handled) return handled;
    // 保存済みの名前と所属内の正規化名の一意制約は、どちらも409で返す。
    if (err instanceof Error && err.message.includes('UNIQUE constraint')) {
      return c.json({ success: false, error: 'tag name already exists' }, 409);
    }
    if (err instanceof Error && err.message.includes('FOREIGN KEY constraint')) {
      return fail(c, 400, 'GROUP_NOT_FOUND', {}, ["groupId"]);
    }
    throw err;
  }
});

// 画面を通さなくても参照中のタグは削除させない。友だち付与は連動削除されるため件数を警告に出す。事前確認後の新しい参照や未対応の参照も、外部キーで二重に守る。
tags.delete('/api/tags/:id', requireRole('owner', 'admin'), async (c) => {
  try {
    const id = c.req.param('id');
    const current = await visibleTag(c, id);
    if (current instanceof Response) return current;
    const impact = await getTagDeleteImpact(c.env.DB, id);
    if (!impact) {
      return fail(c, 404, 'TAG_NOT_FOUND');
    }
    if (!impact.canDelete) {
      return c.json({
        success: false,
        code: 'TAG_IN_USE',
        error: 'tag is referenced by active settings',
        data: {
          blockingReferenceCount: impact.blockingReferenceCount,
          references: impact.references,
        },
      }, 409);
    }
    await deleteTag(c.env.DB, id);
    return c.json({ success: true, data: null });
  } catch (err) {
    if (err instanceof Error && err.message.includes('FOREIGN KEY constraint')) {
      return c.json(
        { success: false, error: 'tag is referenced by other records (e.g. affiliate offers)' },
        409,
      );
    }
    throw err;
  }
});

tags.post('/api/tags/:id/archive', requireRole('owner', 'admin'), inputJsonBoundary(), async (c) => {
  try {
    const body = await c.req.json<Record<string, unknown>>();
    const lineAccountId = requestedLineAccountId(c, body);
    if (!lineAccountId) return fail(c, 400, 'ACCOUNT_ID_REQUIRED', {}, ["lineAccountId"]);
    const denied = await requireVisibleLineAccount(c, lineAccountId);
    if (denied) return denied;
    const idempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? '';
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return inputError(c, { success: false, error: 'Idempotency-Key is required' }, 400, []);
    }
    /*
     * この Idempotency-Key は、**受け取って検査しているが、保存も照合もしていない。**
     * つまりこの口は冪等ではない。必須にしておきながら冪等でないのは、呼び出し側へ
     * 「ここは冪等だ」と言っているのと同じで、無いものを有るように見せてしまう。
     *  で扱う（別票）。
     */
    const expectedVersion = Number(body.expectedVersion);
    const impactRevision = typeof body.impactRevision === 'string' ? body.impactRevision.trim() : '';
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1 || !impactRevision) {
      return inputError(c, { success: false, error: 'expectedVersion and impactRevision are required' }, 400, ["expectedVersion","impactRevision"]);
    }
    const result = await archiveTag(c.env.DB, {
      tagId: c.req.param('id'),
      lineAccountId,
      expectedVersion,
      impactRevision,
      replacementTagId: typeof body.replacementTagId === 'string' && body.replacementTagId
        ? body.replacementTagId : null,
      actorId: c.get('staff')?.id ?? null,
    });
    return c.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof TagArchiveError) {
      /*
       * already_archived は「もう着いている」であって失敗ではない。画面は code で
       * 分岐して、赤い失敗ではなく成功と同じ通知にする（ の裁定）。
       * version_conflict / impact_changed と同じ 409 に混ぜると画面が「版が古い」と
       * 誤解するので、code は分けたまま返す。
       */
      const error = err.code === 'already_archived'
        ? 'このタグはすでに整理されています。'
        : err.message;
      return inputError(c, { success: false, code: err.code, error }, err.code === 'not_found' ? 404 : 409, []);
    }
    throw err;
  }
});

tags.post('/api/tags/:id/restore', requireRole('owner', 'admin'), denyReadOnly(), async (c) => {
  try {
    const accountId = requestedLineAccountId(c);
    if (!accountId) return fail(c, 400, 'ACCOUNT_ID_REQUIRED');
    const denied = await requireVisibleLineAccount(c, accountId);
    if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch((): Record<string, unknown> => ({}));
    const expectedVersion = body.expectedVersion;
    if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      return c.json({ success: false, error: 'expectedVersion is required', fields: { expectedVersion: '最新の版を読み込んでください' } }, 400);
    }
    return c.json({ success: true, data: await restoreTag(c.env.DB, { id: c.req.param('id'), lineAccountId: accountId, expectedVersion, actorId: c.get('staff').id }) });
  } catch (error) {
    if (error instanceof ArchiveRestoreError) return c.json({ success: false, code: error.code, error: error.code === 'not_found' ? '対象が見つかりません' : '状態が変わりました。もう一度読み込んでください' }, error.code === 'not_found' ? 404 : 409);
    throw error;
  }
});

export { tags };
