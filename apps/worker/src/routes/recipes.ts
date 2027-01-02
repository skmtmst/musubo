import { UnexpectedRouteError } from '../lib/unhandled-error.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import { Hono } from 'hono';
import {
  cloneCounts,
  finishCloneRun,
  findRunByKey,
  getCloneRun,
  createRecipe,
  getRecipeById,
  listCloneItems,
  listRecipes,
  missingFeatures,
  parseFeatures,
  parseItems,
  prefixedName,
  findTagByNormalizedName,
  normalizeTagNameForCleanup,
  startCloneRun,
  type RecipeRow,
  type RecipeItem,
} from '@line-crm/db';
import { getVersionedAccountSetting } from '@line-crm/db';


import type { Env } from '../worker-env.js';

/** 機能設定の保存キー。`routes/feature-settings.ts` と同じ値。 */
const FEATURE_SETTINGS_BUNDLE_KEY = 'feature.settings_bundle_v1';
import { requireRole } from '../middleware/role-guard.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { sha256Hex } from '../middleware/auth.js';
import { type AuthenticatedStaff } from '../middleware/auth/principal/auth.js';

/**
 * レシピ。設計 ★34-2（`y0P0Qx`）/ 34-3（`D5UaX`）。台帳。
 *
 * **複製の途中失敗は全部戻す**（要件 -34 §7-3）。部分的に作らない。
 * 半分だけできた状態は、運用者が何を消せばよいか分からない。
 */
const recipes = new Hono<Env>();

type CloneKind = 'tag' | 'template' | 'scenario' | 'reminder' | 'auto_reply' | 'friend_add_rule';
type PreparedCloneItem = RecipeItem & { kind: CloneKind; id: string; name: string };

const KIND_ALIASES: Record<string, CloneKind> = {
  tag: 'tag',
  'タグ': 'tag',
  template: 'template',
  'テンプレート': 'template',
  scenario: 'scenario',
  'シナリオ': 'scenario',
  reminder: 'reminder',
  'リマインダ': 'reminder',
  auto_reply: 'auto_reply',
  '自動応答': 'auto_reply',
  friend_add_rule: 'friend_add_rule',
  '友だち追加URLの決まり': 'friend_add_rule',
  '友だち追加時のルール': 'friend_add_rule',
};

const FEATURE_EDIT_PERMISSIONS: Partial<Record<CloneKind, string[]>> = {
  tag: ['/tags', 'tag.definition.edit'],
  template: ['/templates', 'template.definition.edit'],
  scenario: ['/scenarios', 'scenario.definition.edit'],
  reminder: ['/reminders', 'reminder.definition.edit'],
  auto_reply: ['/auto-replies', 'auto_reply.definition.edit'],
  friend_add_rule: ['/friend-add-settings', 'friend_add.definition.edit'],
};

function missingEditPermissions(
  staff: AuthenticatedStaff | undefined,
  items: PreparedCloneItem[],
): string[] {
  if (staff?.role === 'owner' || staff?.role === 'admin') return [];
  if (!staff?.permissionKeys?.includes('recipe.definition.clone')) return ['recipe.definition.clone'];
  return [...new Set(items.flatMap((item) => {
    const aliases = FEATURE_EDIT_PERMISSIONS[item.kind] ?? [];
    return aliases.some((permission) => staff.permissionKeys?.includes(permission))
      ? []
      : [aliases.at(-1) ?? item.kind];
  }))];
}

function prepareItems(items: RecipeItem[], prefix: string | null | undefined):
  | { ok: true; items: PreparedCloneItem[] }
  | { ok: false; unsupported: string[] } {
  const unsupported = [...new Set(items.map((item) => item.kind).filter((kind) => !KIND_ALIASES[kind]))];
  if (unsupported.length > 0) return { ok: false, unsupported };
  return {
    ok: true,
    items: items.map((item) => ({
      ...item,
      id: crypto.randomUUID(),
      kind: KIND_ALIASES[item.kind]!,
      name: prefixedName(prefix, item.name),
    })),
  };
}

function stringConfig(item: PreparedCloneItem, key: string, fallback: string): string {
  const value = item.config?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function cloneStatements(
  db: D1Database,
  recipe: RecipeRow,
  runId: string,
  accountId: string,
  items: PreparedCloneItem[],
): D1PreparedStatement[] {
  const now = new Date().toISOString();
  const idsByRef = new Map(items.map((item, index) => [item.ref ?? `${item.kind}:${index}`, item.id]));
  const statements: D1PreparedStatement[] = [];
  for (const [index, item] of items.entries()) {
    if (item.kind === 'tag') {
      statements.push(db.prepare(
        `INSERT INTO tags
           (id, name, normalized_name, description, line_account_id, color, status, created_from_recipe_id,
            recipe_clone_run_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '#94a3b8', 'active', ?, ?, ?, ?)`,
      ).bind(item.id, item.name, normalizeTagNameForCleanup(item.name), item.note, accountId, recipe.id, runId, now, now));
    } else if (item.kind === 'template') {
      statements.push(db.prepare(
        `INSERT INTO templates
           (id, name, category, message_type, message_content, question_status,
            line_account_id, created_from_recipe_id, recipe_clone_run_id, created_at, updated_at)
         VALUES (?, ?, 'general', 'text', ?, 'draft', ?, ?, ?, ?, ?)`,
      ).bind(
        item.id,
        item.name,
        stringConfig(item, 'messageContent', item.note),
        accountId,
        recipe.id,
        runId,
        now,
        now,
      ));
    } else if (item.kind === 'scenario') {
      statements.push(db.prepare(
        `INSERT INTO scenarios
           (id, name, description, trigger_type, line_account_id, is_active,
            created_from_recipe_id, recipe_clone_run_id, created_at, updated_at)
         VALUES (?, ?, ?, 'manual', ?, 0, ?, ?, ?, ?)`,
      ).bind(item.id, item.name, item.note, accountId, recipe.id, runId, now, now));
    } else if (item.kind === 'reminder') {
      statements.push(db.prepare(
        `INSERT INTO reminders
           (id, name, description, is_active, line_account_id, trigger_type,
            lifecycle_status, created_from_recipe_id, recipe_clone_run_id, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, 'manual', 'draft', ?, ?, ?, ?)`,
      ).bind(item.id, item.name, item.note, accountId, recipe.id, runId, now, now));
    } else if (item.kind === 'auto_reply') {
      statements.push(db.prepare(
        `INSERT INTO auto_replies
           (id, name, keyword, match_type, response_type, response_content, line_account_id,
            is_active, lifecycle_status, created_from_recipe_id, recipe_clone_run_id, created_at)
         VALUES (?, ?, ?, 'exact', 'text', ?, ?, 0, 'draft', ?, ?, ?)`,
      ).bind(
        item.id,
        item.name,
        stringConfig(item, 'keyword', item.name),
        stringConfig(item, 'responseContent', item.note),
        accountId,
        recipe.id,
        runId,
        now,
      ));
    } else {
      const versionId = crypto.randomUUID();
      const scenarioRef = item.config?.scenarioRef;
      const scenarioId = typeof scenarioRef === 'string' ? idsByRef.get(scenarioRef) ?? null : null;
      const definition = {
        allRoutes: item.config?.allRoutes === true,
        routeIds: [],
        scenarioId,
        messageType: scenarioId ? 'scenario' : 'text',
        messageText: scenarioId ? '' : stringConfig(item, 'messageText', item.note),
        timing: 'immediate',
        actions: [],
        friendCondition: '',
        activeFrom: null,
        activeUntil: null,
      };
      statements.push(db.prepare(
        `INSERT INTO friend_add_rules
           (id, line_account_id, friend_kind, name, priority, is_unknown_route_fallback,
            status, current_version_id, created_from_recipe_id, recipe_clone_run_id,
            created_at, updated_at)
         VALUES (?, ?, 'first_time', ?, ?, 0, 'draft', ?, ?, ?, ?, ?)`,
      ).bind(item.id, accountId, item.name, index + 1, versionId, recipe.id, runId, now, now));
      statements.push(db.prepare(
        `INSERT INTO friend_add_rule_versions
           (id, rule_id, version_number, definition_snapshot, status, created_at, updated_at)
         VALUES (?, ?, 1, ?, 'draft', ?, ?)`,
      ).bind(versionId, item.id, JSON.stringify(definition), now, now));
    }
    statements.push(db.prepare(
      `INSERT INTO recipe_clone_items (id, run_id, kind, target_id, name, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), runId, item.kind, item.id, item.name, now));
  }
  statements.push(db.prepare(
    `UPDATE recipe_clone_runs
        SET status = 'succeeded', created_count = ?, failure_reason = NULL, finished_at = ?
      WHERE id = ? AND status = 'queued'`,
  ).bind(items.length, now, runId));
  return statements;
}

async function findNameConflicts(
  db: D1Database,
  accountId: string,
  items: PreparedCloneItem[],
): Promise<Array<{ kind: CloneKind; name: string }>> {
  const seen = new Set<string>();
  const conflicts: Array<{ kind: CloneKind; name: string }> = [];
  const tables: Record<CloneKind, { table: string; scoped: boolean }> = {
    tag: { table: 'tags', scoped: true },
    template: { table: 'templates', scoped: true },
    scenario: { table: 'scenarios', scoped: true },
    reminder: { table: 'reminders', scoped: true },
    auto_reply: { table: 'auto_replies', scoped: true },
    friend_add_rule: { table: 'friend_add_rules', scoped: true },
  };
  for (const item of items) {
    const comparisonName = item.kind === 'tag'
      ? normalizeTagNameForCleanup(item.name)
      : item.name;
    const duplicateKey = `${item.kind}:${comparisonName}`;
    if (seen.has(duplicateKey)) {
      conflicts.push({ kind: item.kind, name: item.name });
      continue;
    }
    seen.add(duplicateKey);
    const target = tables[item.kind];
    const row = item.kind === 'tag'
      ? await findTagByNormalizedName(db, item.name, accountId)
      : target.scoped
      ? await db.prepare(`SELECT 1 AS hit FROM ${target.table} WHERE line_account_id = ? AND name = ? LIMIT 1`)
        .bind(accountId, item.name).first<{ hit: number }>()
      : await db.prepare(`SELECT 1 AS hit FROM ${target.table} WHERE name = ? LIMIT 1`)
        .bind(item.name).first<{ hit: number }>();
    if (row) conflicts.push({ kind: item.kind, name: item.name });
  }
  return conflicts;
}

/**
 * 機能設定のオン・オフ。
 *
 * **保存が無いときを「全部オフ」と読まない。** 一度も触っていない組織は
 * 保存が無いだけで、既定はオンのものが多い。空を返し、
 * `missingFeatures` が「明示的に false のものだけ」を数える形にしてある。
 */
async function readFeatures(db: D1Database, accountId: string): Promise<Record<string, boolean>> {
  const saved = await getVersionedAccountSetting<{ features?: Record<string, boolean> }>(
    db,
    accountId,
    FEATURE_SETTINGS_BUNDLE_KEY,
  );
  return saved?.data.features ?? {};
}

function serialize(recipe: RecipeRow, counts: Record<string, number>, features: Record<string, boolean>) {
  const required = parseFeatures(recipe);
  const missing = missingFeatures(required, features);
  return {
    id: recipe.id,
    name: recipe.name,
    purpose: recipe.purpose,
    creates: recipe.creates_summary,
    version: recipe.version,
    origin: recipe.origin,
    requiredFeatures: required,
    /** オフの機能。**空配列は「全部オン」。** */
    missingFeatures: missing,
    /** 作られるものの内訳。**決まっていなければ null**（0 件の表を描かせない）。 */
    items: parseItems(recipe),
    itemCount: recipe.item_count,
    /**
 * 利用件数は作成記録から数え、表示できる値として返す。
 */
    cloneCount: counts[recipe.id] ?? 0,
  };
}

recipes.get('/api/recipes', requireRole('owner', 'admin', 'staff'), async (c) => {
  try {
    const accountId = c.req.query('account_id') ?? c.req.query('accountId') ?? null;
    if (accountId && !(await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [accountId]))) {
      return c.json({ success: false, error: 'Not found' }, 404);
    }
    /*
      **組織レシピは持ち主の範囲にだけ出す**（§7-5）。アカウントが
      決まっていなければ初期同梱だけ——別の組織のレシピをこぼさない。
    */
    const [rows, counts] = await Promise.all([listRecipes(c.env.DB, accountId), cloneCounts(c.env.DB)]);
    const features = accountId ? await readFeatures(c.env.DB, accountId) : {};
    return c.json({ success: true, data: rows.map((r) => serialize(r, counts, features)) });
  } catch (err) {
    throw err;
  }
});

/**
 * 組織レシピを作る（§7-5）。`recipe.definition.create` を持つ
 * owner/admin だけ。**レシピは静的な見本**——ここでは定義を作らない。
 */
recipes.post('/api/recipes', requireRole('owner', 'admin'), inputJsonBoundary({"name":["string"],"purpose":["string"],"createsSummary":["string"],"requiredFeatures":["array"],"items":["null","array"],"accountId":["string"]}), async (c) => {
  try {
    const staff = c.get('staff');
    const body = await c.req.json<{
      name?: string;
      purpose?: string;
      createsSummary?: string;
      requiredFeatures?: string[];
      items?: RecipeItem[] | null;
      accountId?: string;
    }>();
    const name = body.name?.trim();
    const purpose = body.purpose?.trim();
    const createsSummary = body.createsSummary?.trim();
    const accountId = body.accountId;
    if (!name || !purpose || !createsSummary || !accountId) {
      return inputError(c, {
        success: false,
        error: '名前・目的・作られるものの説明・対象アカウントが要ります',
        code: 'INVALID_INPUT',
      }, 400, ["name","purpose","createsSummary","accountId"]);
    }
    if (!(await canAccessAllLineAccounts(c.env.DB, staff, [accountId]))) {
      return c.json({ success: false, error: 'Not found' }, 404);
    }
    if (body.items != null && !Array.isArray(body.items)) {
      return inputError(c, { success: false, error: 'items は配列で渡してください', code: 'INVALID_INPUT' }, 400, ["items"]);
    }
    const recipe = await createRecipe(c.env.DB, {
      name,
      purpose,
      createsSummary,
      requiredFeatures: body.requiredFeatures ?? [],
      items: body.items ?? null,
      lineAccountId: accountId,
      createdByStaffId: staff?.id ?? null,
    });
    return c.json({ success: true, data: serialize(recipe, {}, {}) }, 201);
  } catch (err) {
    throw err;
  }
});

recipes.get('/api/recipes/:id', requireRole('owner', 'admin', 'staff'), async (c) => {
  try {
    const accountId = c.req.query('account_id') ?? c.req.query('accountId') ?? null;
    const recipe = await getRecipeById(c.env.DB, c.req.param('id'), accountId);
    if (!recipe) return c.json({ success: false, error: 'Not found' }, 404);
    if (accountId && !(await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [accountId]))) {
      return c.json({ success: false, error: 'Not found' }, 404);
    }
    const [counts, features] = await Promise.all([
      cloneCounts(c.env.DB),
      accountId ? readFeatures(c.env.DB, accountId) : Promise.resolve({}),
    ]);
    return c.json({ success: true, data: serialize(recipe, counts, features) });
  } catch (err) {
    throw err;
  }
});

/**
 * 複製する。
 *
 * **冪等キーが要る。** 同じキーで2回呼ばれても2回作らない。
 * 押し直しや再送で、下書きが二重にできるのを防ぐ。
 */
recipes.post('/api/recipes/:id/clone', requireRole('owner', 'admin', 'staff'), inputJsonBoundary({"accountId":["string"],"namePrefix":["null","string"],"expectedVersion":["number"]}), async (c) => {
  try {
    const idempotencyKey = c.req.header('Idempotency-Key');
    if (!idempotencyKey || idempotencyKey.length > 128) {
      return inputError(c, { success: false, error: 'Idempotency-Key が要ります', code: 'INVALID_INPUT' }, 400, []);
    }
    const body = await c.req.json<{
      accountId?: string;
      namePrefix?: string | null;
      expectedVersion?: number;
    }>();
    if (!body.accountId || !Number.isInteger(body.expectedVersion)) {
      return inputError(c, { success: false, error: 'accountId が要ります' }, 400, ["accountId","expectedVersion"]);
    }
    /*
      **組織レシピは持ち主のアカウントへだけ複製できる**（§7-5）。
      別アカウントへは無いものとして扱う（404）。
    */
    const recipe = await getRecipeById(c.env.DB, c.req.param('id'), body.accountId);
    if (!recipe) return c.json({ success: false, error: 'Not found' }, 404);
    if (!(await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [body.accountId]))) {
      return c.json({ success: false, error: 'Not found' }, 404);
    }
    if (body.expectedVersion !== recipe.version) {
      return c.json({
        success: false,
        error: 'レシピが更新されました。最新の内容を確認してください。',
        code: 'VERSION_CONFLICT',
      }, 409);
    }

    const fingerprint = await sha256Hex(JSON.stringify({
      recipeId: recipe.id,
      recipeVersion: recipe.version,
      accountId: body.accountId,
      namePrefix: body.namePrefix?.trim() || null,
    }));

    // 同じキーで来たら、前の結果をそのまま返す。2回作らない。
    const existing = await findRunByKey(c.env.DB, body.accountId, idempotencyKey);
    if (existing) {
      if (existing.request_fingerprint !== fingerprint) {
        return c.json({
          success: false,
          error: '同じ再送キーが別の内容に使われています。',
          code: 'IDEMPOTENCY_CONFLICT',
        }, 409);
      }
      return c.json({
        success: true,
        data: {
          runId: existing.id,
          status: existing.status,
          createdCount: existing.created_count,
          items: await listCloneItems(c.env.DB, existing.id),
        },
      });
    }

    /*
      **足りない機能があるまま作らせない**（要件 §7-3-1）。
      作ってから「使えません」と言われるより、作る前に断るほうがよい。
    */
    const features = await readFeatures(c.env.DB, body.accountId);
    const missing = missingFeatures(parseFeatures(recipe), features);
    if (missing.length > 0) {
      return inputError(c, { success: false, error: `${missing.join('と')}がオフです。機能設定でオンにしてください`, missingFeatures: missing }, 422, ["accountId"]);
    }

    /*
      **内訳が決まっていないレシピは作れない。** 何ができるか言えないものを
      作ると、運用者はあとから何を消せばよいか分からない。
    */
    const items = parseItems(recipe);
    if (!items || items.length === 0) {
      return inputError(c, { success: false, error: '作られるものの内訳が、まだ決まっていません' }, 422, ["accountId"]);
    }
    if (recipe.item_count !== null && recipe.item_count !== items.length) {
      return inputError(c, {
        success: false,
        error: '作られるものの内訳が、まだ全部そろっていません',
        code: 'RECIPE_ITEMS_INCOMPLETE',
      }, 422, ["accountId"]);
    }

    const prepared = prepareItems(items, body.namePrefix);
    if (!prepared.ok) {
      return inputError(c, {
        success: false,
        error: 'このレシピには、まだ複製できない種類が含まれています',
        code: 'UNSUPPORTED_RECIPE_ITEM',
        unsupportedKinds: prepared.unsupported,
      }, 422, ["accountId","namePrefix"]);
    }
    const missingPermissions = missingEditPermissions(c.get('staff'), prepared.items);
    if (missingPermissions.length > 0) {
      return c.json({
        success: false,
        error: 'このレシピを複製する権限がありません',
        code: 'FORBIDDEN',
        missingPermissions,
      }, 403);
    }
    const nameConflicts = await findNameConflicts(c.env.DB, body.accountId, prepared.items);
    if (nameConflicts.length > 0) {
      return c.json({
        success: false,
        error: '同じ名前の下書きがあります。名前のあたまを変えてください。',
        code: 'NAME_CONFLICT',
        conflicts: nameConflicts,
      }, 409);
    }

    let run;
    try {
      run = await startCloneRun(c.env.DB, {
        recipe,
        lineAccountId: body.accountId,
        namePrefix: body.namePrefix ?? null,
        idempotencyKey,
        requestFingerprint: fingerprint,
        createdBy: c.get('staff')?.id ?? null,
      });
    } catch (error) {
      const concurrent = await findRunByKey(c.env.DB, body.accountId, idempotencyKey);
      if (!concurrent) throw error;
      if (concurrent.request_fingerprint !== fingerprint) {
        return c.json({ success: false, error: '同じ再送キーが別の内容に使われています。', code: 'IDEMPOTENCY_CONFLICT' }, 409);
      }
      return c.json({ success: true, data: {
        runId: concurrent.id,
        status: concurrent.status,
        createdCount: concurrent.created_count,
        items: await listCloneItems(c.env.DB, concurrent.id),
      } });
    }

    try {
      await c.env.DB.batch(cloneStatements(
        c.env.DB,
        recipe,
        run.id,
        body.accountId,
        prepared.items,
      ));
      return c.json(
        {
          success: true,
          data: {
            runId: run.id,
            status: 'succeeded',
            createdCount: prepared.items.length,
            items: await listCloneItems(c.env.DB, run.id),
          },
        },
        202,
      );
    } catch (err) {
      await finishCloneRun(c.env.DB, run.id, {
        status: 'rolled_back',
        createdCount: 0,
        failureReason: 'CLONE_TRANSACTION_FAILED',
      });
      throw new UnexpectedRouteError(c, {
        success: false,
        error: '作れませんでした。何も作られていません',
        code: 'CLONE_TRANSACTION_FAILED',
        runId: run.id,
      });
    }
  } catch (err) {
    throw err;
  }
});

recipes.get('/api/recipes/clone-runs/:runId', requireRole('owner', 'admin', 'staff'), async (c) => {
  try {
    const run = await getCloneRun(c.env.DB, c.req.param('runId'));
    if (!run) return c.json({ success: false, error: 'Not found' }, 404);
    if (!(await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [run.line_account_id]))) {
      return c.json({ success: false, error: 'Not found' }, 404);
    }
    return c.json({
      success: true,
      data: {
        runId: run.id,
        recipeId: run.recipe_id,
        recipeVersion: run.recipe_version,
        accountId: run.line_account_id,
        namePrefix: run.name_prefix,
        status: run.status,
        createdCount: run.created_count,
        failureReason: run.failure_reason,
        createdAt: run.created_at,
        finishedAt: run.finished_at,
        items: await listCloneItems(c.env.DB, run.id),
      },
    });
  } catch (err) {
    throw err;
  }
});

export { recipes };
