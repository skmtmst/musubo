import type { HqFriendFieldDefinition } from '@line-crm/shared';
import type { HqTemplateStatement } from '@line-crm/db';
import type { HqTemplateAuthority } from './contract.js';
import { parseFriendFieldDefinition } from './friend-attributes.js';
import { inspect, plan, snapshot, state, type Selection } from './friend-attribute-plan.js';

/*
  回答フォームの「答えを保存する先」に選んだ統括の友だち情報欄を、フォームと一緒に配る。
  情報欄そのものの決まり（フォルダ・選択肢・差し込み名・別名）は友だち情報欄の配布と同じ計画を使う。
  フォームの配布では「飛ばす」を選ばせない。保存先のないフォームを黙って配らないため。
*/

export type FormFriendFieldMode = 'create' | 'overwrite' | 'alias';
export class FormFriendFieldError extends Error {
  constructor(public readonly code: 'REFERENCE_UNAVAILABLE' | 'SELECTION_REQUIRED' | 'VERSION_CONFLICT') { super(code); }
}

type Source = { templateId: string; versionId: string; definition: HqFriendFieldDefinition };

/** 統括の友だち情報欄のひな形（保管していない今の版）を読む。 */
export async function loadHqFriendField(db: D1Database, tenantId: string, templateId: string): Promise<Source> {
  const row = await db.prepare(`SELECT t.current_version_id AS version_id, v.definition_json FROM hq_templates t JOIN hq_template_versions v ON v.id=t.current_version_id AND v.tenant_id=t.tenant_id AND v.template_id=t.id WHERE t.id=? AND t.tenant_id=? AND t.friend_attribute_type='friend_field' AND t.archived_at IS NULL`)
    .bind(templateId, tenantId).first<{ version_id: string; definition_json: string }>();
  if (!row) throw new FormFriendFieldError('REFERENCE_UNAVAILABLE');
  let definition: HqFriendFieldDefinition;
  try { definition = parseFriendFieldDefinition(JSON.parse(row.definition_json)); }
  catch { throw new FormFriendFieldError('REFERENCE_UNAVAILABLE'); }
  return { templateId, versionId: row.version_id, definition };
}

const revision = (source: Source, target: string | null) => JSON.stringify([source.versionId, target]);

/** 配る前の確かめで出す1行。同じ差し込み名を複数の店で新しく作らないよう、reservedKeys を店をまたいで共有する。 */
export async function inspectFormFriendField(db: D1Database, authority: HqTemplateAuthority, accountId: string, templateId: string, reservedKeys?: Set<string>) {
  const source = await loadHqFriendField(db, authority.tenantId, templateId);
  const root = inspect('friend_field', source.definition, await snapshot(db, authority, accountId)).find(item => item.itemKind === 'friend_field')!;
  let allowedModes = root.allowedModes.filter((mode): mode is FormFriendFieldMode => mode !== 'skip');
  let duplicate = root.duplicate;
  const key = source.definition.field.fieldKey;
  if (allowedModes.includes('create') && reservedKeys?.has(key)) { allowedModes = ['alias']; duplicate = true; }
  if (allowedModes.includes('create')) reservedKeys?.add(key);
  if (!allowedModes.length) throw new FormFriendFieldError('SELECTION_REQUIRED');
  return { sourceId: `friend_field:${templateId}`, itemKind: 'friend_field' as const, name: source.definition.field.name, targetId: root.targetId, expectedRevision: revision(source, root.expectedRevision), duplicate, allowedModes };
}

export type FormFriendFieldSelection = { mode: string; targetId?: string; expectedRevision?: string };

/**
 * 1店ぶんの書込計画を作る。同じフォームで2つ目以降の情報欄は、先に計画した欄・フォルダ・差し込み名を
 * 写しへ足してから計画する（同じ batch の先の文で作られるため、写しの照合は最初の1回だけにする）。
 */
export function createFormFriendFieldPlanner(db: D1Database, authority: HqTemplateAuthority) {
  const planned = new Map<string, string>();
  return async (accountId: string, templateId: string, selection: FormFriendFieldSelection): Promise<{ targetId: string; aliasName?: string; statements: HqTemplateStatement[] }> => {
    const source = await loadHqFriendField(db, authority.tenantId, templateId);
    const live = await snapshot(db, authority, accountId);
    const root = inspect('friend_field', source.definition, live).find(item => item.itemKind === 'friend_field')!;
    if (selection.expectedRevision !== revision(source, root.expectedRevision) || selection.targetId !== (root.targetId ?? undefined)) throw new FormFriendFieldError('VERSION_CONFLICT');
    if (selection.mode === 'skip' || !root.allowedModes.includes(selection.mode as FormFriendFieldMode)) throw new FormFriendFieldError('SELECTION_REQUIRED');
    const first = !planned.has(accountId);
    const value = planned.get(accountId) ?? live;
    const items = inspect('friend_field', source.definition, value);
    const selections: Selection[] = items.map(item => ({ accountId, sourceId: item.sourceId, mode: item.itemKind === 'friend_field' ? selection.mode as FormFriendFieldMode : item.targetId ? 'overwrite' : 'create' }));
    let result: ReturnType<typeof plan>;
    try { result = plan('friend_field', source.definition, value, authority, accountId, selections); }
    catch { throw new FormFriendFieldError('SELECTION_REQUIRED'); }
    const field = result.resolved.find(row => row.item.itemKind === 'friend_field')!;
    planned.set(accountId, withPlanned(value, source.definition, result.resolved, accountId));
    return { targetId: field.targetId!, aliasName: field.aliasName ?? undefined, statements: first ? result.statements : result.statements.slice(1) };
  };
}

/** 計画した行を写しへ足す。値は照合に使わず、次の欄の計画（同名・差し込み名・フォルダ）だけに使う。 */
function withPlanned(value: string, definition: HqFriendFieldDefinition, resolved: ReturnType<typeof plan>['resolved'], accountId: string): string {
  const raw = JSON.parse(value) as { fields: { row: Record<string, unknown> }[]; folders: { row: Record<string, unknown> }[]; keys: { field_key: string }[] };
  const current = state(value);
  const parents = new Map<string, string | null>();
  for (const row of resolved) {
    const folder = definition.folders.find(f => row.item.sourceId === `folder:${f.id}`);
    if (folder) {
      const parent = folder.parentId ? parents.get(folder.parentId) ?? null : null;
      parents.set(folder.id, row.targetId);
      if (row.mode !== 'overwrite') raw.folders.push({ row: { id: row.targetId, name: row.aliasName ?? folder.name, parent_id: parent, color: folder.color ?? null, updated_at: '', line_account_id: accountId } });
      continue;
    }
    if (row.item.itemKind !== 'friend_field' || row.mode === 'overwrite') continue;
    const used = new Set(current.keys.map(k => k.field_key));
    let key = definition.field.fieldKey;
    if (row.mode === 'alias') for (let n = 2; n < 10000; n++) { const suffix = `_${n}`, candidate = `${key.slice(0, 32 - suffix.length)}${suffix}`; if (!used.has(candidate)) { key = candidate; break; } }
    raw.fields.push({ row: { id: row.targetId, name: row.aliasName ?? definition.field.name, field_key: key, type: definition.field.type, status: 'active', version: 1, updated_at: '', line_account_id: accountId } });
    raw.keys.push({ field_key: key });
  }
  return JSON.stringify(raw);
}
