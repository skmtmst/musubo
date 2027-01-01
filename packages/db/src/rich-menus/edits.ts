import { jstNow } from '../utils.js';
import { EDIT_MARK, editedRichMenuId, originalRichMenuId as original, richMenuEditId } from './edit-mark.js';
import { buildAreaInsert, buildRichMenuAliasId, getRichMenuGroupById, getRichMenuGroupWithPages } from './reads.js';
import { buildPageReplaceStatements } from './drafts-pages.js';
import { fenceBinds } from './publish.js';
export { RICH_MENU_NOT_EDIT_SQL, editedRichMenuId, richMenuEditId } from './edit-mark.js';
import { type PublishLeaseFence, type RichMenuAreaInput, type RichMenuAreaWithParsed, type RichMenuGroupWithPages } from './types.js';

const areaInput = (area: RichMenuAreaWithParsed, rename: (id: string) => string): RichMenuAreaInput => ({
  id: rename(area.id),
  boundsX: area.bounds_x, boundsY: area.bounds_y, boundsWidth: area.bounds_width, boundsHeight: area.bounds_height,
  actionType: area.action_type,
  actionData: area.action_type === 'richmenuswitch' && typeof area.actionData.targetPageId === 'string'
    ? { ...area.actionData, targetPageId: rename(area.actionData.targetPageId) } : area.actionData,
  intent: area.intent, label: area.label, tagIds: area.tagIds, scoreChange: area.score_change,
  templateId: area.template_id, formId: area.form_id, trackedLinkId: area.tracked_link_id,
});

/** 控えを開く。まだ無ければ、いまの公開の内容から作る。同じ内容を同時に開いた時は、先に作った方を返す。 */
export async function openRichMenuEdit(db: D1Database, source: RichMenuGroupWithPages): Promise<RichMenuGroupWithPages> {
  const id = richMenuEditId(source.id);
  const existing = await getRichMenuGroupWithPages(db, id);
  if (existing) return existing;
  const now = jstNow();
  try {
    await db.batch([
      db.prepare(`INSERT INTO rich_menu_groups
          (id, account_id, name, chat_bar_text, size, default_page_id, is_default_for_all, status, targeting_condition,
           targeting_priority, targeting_enabled, folder_id, display_order, default_open, created_at, updated_at)
        SELECT ?, account_id, name, chat_bar_text, size, '${EDIT_MARK}' || default_page_id, is_default_for_all, 'draft', targeting_condition,
           targeting_priority, targeting_enabled, folder_id, display_order, default_open, ?, ? FROM rich_menu_groups WHERE id = ?`)
        .bind(id, now, now, source.id),
      ...source.pages.flatMap((page) => [
        db.prepare(`INSERT INTO rich_menu_pages (id, group_id, order_index, name, alias_id, image_r2_key, image_content_type, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(EDIT_MARK + page.id, id, page.order_index, page.name, buildRichMenuAliasId(id, page.order_index), page.image_r2_key, page.image_content_type, now, now),
        ...page.areas.map((area) => {
          const input = areaInput(area, (value) => EDIT_MARK + value);
          return buildAreaInsert(db, input.id!, EDIT_MARK + page.id, input, now);
        }),
      ]),
    ]);
  } catch (error) {
    // 同時に開いた時は、先に作った方を使う。
    const raced = await getRichMenuGroupWithPages(db, id);
    if (raced) return raced;
    throw error;
  }
  return (await getRichMenuGroupWithPages(db, id))!;
}

/**
 * 公開する形。内容は控え、LINE の番号・公開の状態・公開の担当は元のメニュー。
 * version と publishing_generation は控えの物（画面が確かめた版と比べるため）。
 */
export async function readRichMenuEditForPublish(db: D1Database, editId: string): Promise<RichMenuGroupWithPages | null> {
  const sourceId = editedRichMenuId(editId);
  if (!sourceId) return null;
  const [source, edit] = await Promise.all([getRichMenuGroupWithPages(db, sourceId), getRichMenuGroupWithPages(db, editId)]);
  if (!source || !edit || source.account_id !== edit.account_id) return null;
  const live = new Map(source.pages.map((page) => [page.id, page]));
  return {
    ...edit, id: source.id, status: source.status, created_at: source.created_at, default_page_id: edit.default_page_id && original(edit.default_page_id),
    pages: edit.pages.map((page) => {
      const before = live.get(original(page.id));
      return {
        ...page, id: original(page.id), group_id: source.id, alias_id: buildRichMenuAliasId(source.id, page.order_index),
        line_richmenu_id: before?.line_richmenu_id ?? null, created_at: before?.created_at ?? page.created_at,
        areas: page.areas.map((area) => ({ ...area, id: original(area.id), page_id: original(page.id), actionData: areaInput(area, original).actionData })),
      };
    }),
  };
}

/** LINE の切り替えが終わった後に、控えの内容を元のメニューへ写し、控えを消す。担当か控えの版が変わっていたら false。 */
export async function applyRichMenuEdit(db: D1Database, input: {
  edit: RichMenuGroupWithPages; lineRichMenuIds: Map<string, string>; fence: PublishLeaseFence;
}): Promise<boolean> {
  const { edit, fence } = input;
  const editId = richMenuEditId(edit.id);
  const now = jstNow();
  const keep = {
    existingMap: new Map(edit.pages.map((page) => [page.id, {
      id: page.id, image_r2_key: page.image_r2_key, image_content_type: page.image_content_type,
      line_richmenu_id: input.lineRichMenuIds.get(page.id) ?? null, created_at: page.created_at,
    }])),
    existingAreaIds: new Set(edit.pages.flatMap((page) => page.areas.map((area) => area.id))),
  };
  try {
    await db.batch([
      db.prepare(`SELECT json('__RICH_MENU_EDIT_GUARD_TRIPPED__') WHERE NOT EXISTS
        (SELECT 1 FROM rich_menu_groups g JOIN rich_menu_groups e ON e.id = ? WHERE g.id = ? AND e.version = ? AND g.publishing_owner = ? AND g.publishing_generation = ?)`)
        .bind(editId, edit.id, edit.version ?? 1, ...fenceBinds(fence)),
      // 自分の LINE で試している人の「元に戻す」が、控えと一緒に消えないようにする。
      db.prepare('UPDATE rich_menu_test_applies SET group_id = ? WHERE group_id = ?').bind(edit.id, editId),
      db.prepare(`UPDATE rich_menu_groups SET name = ?, chat_bar_text = ?, is_default_for_all = ?, targeting_condition = ?, targeting_priority = ?,
          targeting_enabled = ?, folder_id = ?, default_open = ?, version = version + 1, confirmation_revision = confirmation_revision + 1, updated_at = ? WHERE id = ?`)
        .bind(edit.name, edit.chat_bar_text, edit.is_default_for_all, edit.targeting_condition, edit.targeting_priority,
          edit.targeting_enabled, edit.folder_id, edit.default_open, now, edit.id),
      db.prepare('DELETE FROM rich_menu_groups WHERE id = ?').bind(editId),
      ...buildPageReplaceStatements(db, edit.id, edit.pages.map((page) => ({
        id: page.id, orderIndex: page.order_index, name: page.name, areas: page.areas.map((area) => areaInput(area, (id) => id)),
      })), keep, now),
    ]);
  } catch (error) {
    if (/malformed JSON/i.test(error instanceof Error ? error.message : String(error))) return false;
    throw error;
  }
  return true;
}

/** 直している内容をやめて、公開中の内容に戻す。 */
export async function discardRichMenuEdit(db: D1Database, groupId: string): Promise<boolean> {
  const editId = richMenuEditId(groupId);
  // 自分の LINE で試している人の「元に戻す」が、控えと一緒に消えないようにする。
  await db.prepare('UPDATE rich_menu_test_applies SET group_id = ? WHERE group_id = ?').bind(groupId, editId).run();
  const deleted = await db.prepare('DELETE FROM rich_menu_groups WHERE id = ?').bind(editId).run();
  return (deleted.meta?.changes ?? 0) > 0;
}

/** 1人ずつ割り当てた友だちと、いま割り当てている LINE の番号（タブごとに違う）。 */
export async function listRichMenuIndividualLinks(db: D1Database, accountId: string, groupId: string): Promise<Array<{ lineUserId: string; lineRichMenuId: string }>> {
  const rows = await db.prepare(`SELECT f.line_platform_user_id AS line_user_id, a.line_richmenu_id AS line_richmenu_id
      FROM rich_menu_assignments a JOIN friends f ON f.id = a.friend_id AND f.line_account_id = a.line_account_id
     WHERE a.line_account_id = ? AND a.group_id = ?`).bind(accountId, groupId).all<{ line_user_id: string | null; line_richmenu_id: string }>();
  return (rows.results ?? []).flatMap((row) => row.line_user_id ? [{ lineUserId: row.line_user_id, lineRichMenuId: row.line_richmenu_id }] : []);
}

/** 公開し直して LINE の番号が変わった時に、前の番号を控えている所（期間公開の戻し先・自分の LINE で試す前の形）をそろえる。 */
export async function replaceRichMenuLineIdReferences(db: D1Database, accountId: string, pairs: Array<{ from: string; to: string }>): Promise<void> {
  if (pairs.length === 0) return;
  await db.batch(pairs.flatMap(({ from, to }) => [
    db.prepare('UPDATE rich_menu_schedules SET restore_default_line_id = ? WHERE account_id = ? AND restore_default_line_id = ?').bind(to, accountId, from),
    db.prepare('UPDATE rich_menu_test_applies SET previous_richmenu_id = ? WHERE previous_richmenu_id = ?').bind(to, from),
  ]));
}

/** 全員の既定になったメニュー以外の、既定の印を下ろす。期間公開が終わった時に戻すメニューの印は残す。 */
export async function clearOtherDefaultRichMenus(db: D1Database, accountId: string, groupId: string): Promise<void> {
  await db.prepare(`UPDATE rich_menu_groups SET is_default_for_all = 0, version = version + 1, updated_at = ?
     WHERE account_id = ? AND id NOT IN (?, ?) AND is_default_for_all = 1 AND (status = 'published' OR id LIKE '${EDIT_MARK}%')
       AND NOT EXISTS (SELECT 1 FROM rich_menu_schedules s WHERE s.restore_group_id = rich_menu_groups.id AND s.status IN ('scheduled', 'publishing', 'published', 'restoring'))`)
    .bind(jstNow(), accountId, groupId, richMenuEditId(groupId)).run();
}

/** 一覧で変えた名前・フォルダ・出す相手・順番を、直している途中の控えにもそろえる。 */
export async function syncRichMenuEditMeta(db: D1Database, groupId: string): Promise<void> {
  await db.prepare(`UPDATE rich_menu_groups SET (name, folder_id, targeting_condition, targeting_priority, targeting_enabled, display_order) =
      (SELECT name, folder_id, targeting_condition, targeting_priority, targeting_enabled, display_order FROM rich_menu_groups WHERE id = ?), version = version + 1
    WHERE id = ?`).bind(groupId, richMenuEditId(groupId)).run();
}

export const hasRichMenuEdit = async (db: D1Database, groupId: string): Promise<boolean> => (await getRichMenuGroupById(db, richMenuEditId(groupId))) !== null;
/** いま控えがあるメニューの番号（アカウント単位）。 */
export async function listEditedRichMenuIds(db: D1Database, accountId: string): Promise<Set<string>> {
  const rows = await db.prepare(`SELECT id FROM rich_menu_groups WHERE account_id = ? AND id LIKE '${EDIT_MARK}%'`).bind(accountId).all<{ id: string }>();
  return new Set((rows.results ?? []).map((row) => original(row.id)));
}
