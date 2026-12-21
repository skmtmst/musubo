import type { Context } from 'hono';
import { getLineAccountById, getRichMenuGroupById, jstNow } from '@line-crm/db';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import type { Env } from '../worker-env.js';

// 現在のページにIDが無いだけでは証拠にならない。失敗した公開やテストも
// LINE成功・記録前の停止があり得るため、履歴があるものはこの救済から除外する。
const untouchedDraft = `status = 'draft' AND is_default_for_all = 1
  AND publishing_at IS NULL AND publishing_owner IS NULL AND publishing_expires_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM rich_menu_pages WHERE group_id = rich_menu_groups.id AND line_richmenu_id IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM rich_menu_manual_publish_requests WHERE group_id = rich_menu_groups.id)
  AND NOT EXISTS (SELECT 1 FROM rich_menu_publish_runs WHERE group_id = rich_menu_groups.id)
  AND NOT EXISTS (SELECT 1 FROM rich_menu_test_applies WHERE group_id = rich_menu_groups.id)
  AND NOT EXISTS (SELECT 1 FROM rich_menu_schedules WHERE group_id = rich_menu_groups.id OR restore_group_id = rich_menu_groups.id)
  AND NOT EXISTS (SELECT 1 FROM rich_menu_assignments WHERE group_id = rich_menu_groups.id)`;

type Draft = { id: string; account_id: string; version: number; publishing_generation: number; confirmation_revision: number };
async function candidate(db: D1Database, id: string) {
  return db.prepare(`SELECT id, account_id, version, publishing_generation, confirmation_revision FROM rich_menu_groups WHERE id = ? AND ${untouchedDraft}`)
    .bind(id).first<Draft>();
}

async function confirmNoLineResources(db: D1Database, draft: Draft): Promise<boolean> {
  const account = await getLineAccountById(db, draft.account_id);
  if (!account?.channel_access_token) throw new Error('line_state_unavailable');
  // 欠けた配列や壊れた行を空として扱わない。既存の寛容な一覧パーサーとは分ける。
  const read = async (path: string, key: string, fields: string[]) => {
    const response = await fetch(`https://api.line.me/v2/bot/richmenu/${path}`, {
      headers: { Authorization: `Bearer ${account.channel_access_token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('line_state_unavailable');
    const body: unknown = await response.json();
    const rows = body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : null;
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object'
      || fields.some(field => typeof row[field] !== 'string' || !row[field]))) throw new Error('line_state_unavailable');
    return rows as Array<Record<string, string>>;
  };
  const [menus, aliases] = await Promise.all([
    read('list', 'richmenus', ['richMenuId', 'name']),
    read('alias/list', 'aliases', ['richMenuAliasId', 'richMenuId']),
  ]);
  const prefix = draft.id.slice(0, 8);
  return !menus.some(menu => menu.name.startsWith(`${prefix} - `))
    && !aliases.some(alias => alias.richMenuAliasId.startsWith(`lhx-${prefix}-`));
}

/** 不明は false。既存の削除判定や他のblockerは緩めない。 */
export async function canClearDraftDefault(db: D1Database, id: string): Promise<boolean> {
  try {
    const draft = await candidate(db, id);
    return !!draft && await confirmNoLineResources(db, draft);
  } catch { return false; }
}

export async function clearDraftDefault(c: Context<Env, "/api/rich-menu-groups/:groupId/clear-draft-default">) {
  const id = c.req.param('groupId');
  const group = await getRichMenuGroupById(c.env.DB, id);
  if (!group || !await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [group.account_id])) {
    return c.json({ success: false, error: '見つかりません' }, 404);
  }
  let body: { expectedVersion?: unknown; expectedPublishGeneration?: unknown };
  try { body = await c.req.json(); } catch { return c.json({success:false,error:'版を確認できません'},400); }
  if (!body || !Number.isSafeInteger(body.expectedVersion) || Number(body.expectedVersion) < 1
    || !Number.isSafeInteger(body.expectedPublishGeneration) || Number(body.expectedPublishGeneration) < 0) {
    return c.json({success:false,error:'版を確認できません'},400);
  }
  const blocked = () => c.json({success:false,error:'未公開でLINEに登録されていないことを確認できません。読み直してください。'},409);
  const draft = await candidate(c.env.DB, id);
  if (!draft || draft.version !== body.expectedVersion || draft.publishing_generation !== body.expectedPublishGeneration) return blocked();
  try {
    if (!await confirmNoLineResources(c.env.DB, draft)) return blocked();
  } catch { return c.json({success:false,error:'LINE側の状態を確認できません。時間をおいてお試しください。'},503); }
  // LINEの照合中に保存・公開・画像更新があれば、原子的な条件付き更新で止める。
  const result = await c.env.DB.prepare(`UPDATE rich_menu_groups
    SET is_default_for_all = 0, version = version + 1, confirmation_revision = confirmation_revision + 1, updated_at = ?
    WHERE id = ? AND version = ? AND publishing_generation = ? AND confirmation_revision = ? AND ${untouchedDraft}`)
    .bind(jstNow(), id, draft.version, draft.publishing_generation, draft.confirmation_revision).run();
  if ((result.meta?.changes ?? 0) !== 1) return blocked();
  return c.json({ success: true, data: { version: draft.version + 1 } });
}
