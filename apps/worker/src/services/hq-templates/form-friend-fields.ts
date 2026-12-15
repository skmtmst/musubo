import { normalizeScopedTagName, validateFieldKey, type HqTemplateStatement } from '@line-crm/db';
import { DEFAULT_TENANT_ID, type HqFriendFieldDefinition } from '@line-crm/shared';
import type { HqTemplateAuthority } from './contract.js';
import type { FormSnapshot } from './form-snapshot-types.js';
import { parseFriendFieldDefinition } from './friend-attributes.js';

export type HqFormFieldErrorCode =
  | 'INVALID_DEFINITION'
  | 'REFERENCE_UNAVAILABLE'
  | 'UNSUPPORTED_REFERENCE'
  | 'SELECTION_REQUIRED';

export class HqFormFieldReferenceError extends Error {
  constructor(public readonly code: HqFormFieldErrorCode) {
    super(code);
  }
}

const HQ_FORM_FIELD_REF_RE = /^field_ref:([A-Za-z0-9_-]{1,128})$/;

export function parseHqFormFieldReferenceId(value: unknown): string {
  if (typeof value !== 'string') throw new HqFormFieldReferenceError('INVALID_DEFINITION');
  const match = HQ_FORM_FIELD_REF_RE.exec(value.trim());
  if (!match) throw new HqFormFieldReferenceError('UNSUPPORTED_REFERENCE');
  return match[1]!;
}

export interface LoadedHqFormFriendField {
  id: string;
  versionId: string;
  definitionJson: string;
  definition: HqFriendFieldDefinition;
}

function guard(sql: string, bindings: HqTemplateStatement['bindings']): HqTemplateStatement {
  return { sql: `SELECT json(CASE WHEN (${sql}) THEN '{}' ELSE 'FORM_VERSION_CONFLICT' END)`, bindings };
}

export async function loadHqFormFriendFields(
  db: D1Database,
  tenantId: string,
  definitionIds: readonly string[],
): Promise<LoadedHqFormFriendField[]> {
  const uniqueIds = [...new Set(definitionIds)].sort();
  const loaded: LoadedHqFormFriendField[] = [];
  for (const id of uniqueIds) {
    const row = await db.prepare(
      `SELECT t.id, t.current_version_id, v.definition_json
       FROM hq_templates t
       JOIN hq_template_versions v ON v.id = t.current_version_id AND v.tenant_id = t.tenant_id AND v.template_id = t.id
       WHERE t.id = ? AND t.tenant_id = ? AND t.archived_at IS NULL
         AND COALESCE(t.friend_attribute_type, t.template_type) = 'friend_field'`,
    ).bind(id, tenantId).first<{ id: string; current_version_id: string; definition_json: string }>();
    if (!row) throw new HqFormFieldReferenceError('REFERENCE_UNAVAILABLE');
    let definition: HqFriendFieldDefinition;
    try {
      definition = parseFriendFieldDefinition(JSON.parse(row.definition_json));
    } catch {
      throw new HqFormFieldReferenceError('INVALID_DEFINITION');
    }
    if (definition.field.ecIsMaster || definition.field.type === 'image' || definition.field.type === 'pdf') {
      throw new HqFormFieldReferenceError('UNSUPPORTED_REFERENCE');
    }
    loaded.push({
      id: row.id,
      versionId: row.current_version_id,
      definitionJson: row.definition_json,
      definition,
    });
  }
  return loaded;
}

function asciiFieldKey(value: string): string {
  const ascii = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!ascii || !/^[a-z]/.test(ascii)) return '';
  return ascii.slice(0, 32).replace(/_+$/, '');
}

function allocateAvailableFieldKey(baseKey: string, name: string, occupied: Set<string>): string {
  const tryClaim = (candidate: string): string | null => {
    if (!occupied.has(candidate) && validateFieldKey(candidate).ok) {
      occupied.add(candidate);
      return candidate;
    }
    return null;
  };

  const base = asciiFieldKey(baseKey) || asciiFieldKey(name);
  if (base) {
    for (let n = 1; n <= 20; n += 1) {
      const suffix = n === 1 ? '' : `_${n}`;
      const candidate = `${base.slice(0, 32 - suffix.length).replace(/_+$/, '')}${suffix}`;
      const claimed = tryClaim(candidate);
      if (claimed) return claimed;
    }
  }

  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const candidate = `f_${Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')}`;
    const claimed = tryClaim(candidate);
    if (claimed) return claimed;
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = `f_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const claimed = tryClaim(candidate);
    if (claimed) return claimed;
  }
  throw new HqFormFieldReferenceError('SELECTION_REQUIRED');
}

export async function planHqFormFriendFields(options: {
  db: D1Database;
  authority: HqTemplateAuthority;
  accountId: string;
  state: FormSnapshot;
  definitionIds: readonly string[];
  allocateCommit: boolean;
}): Promise<{ targetIds: Map<string, string>; dbCommit: HqTemplateStatement[] }> {
  const { db, authority, accountId, state, definitionIds, allocateCommit } = options;
  const targetIds = new Map<string, string>();
  const dbCommit: HqTemplateStatement[] = [];
  if (!definitionIds.length) return { targetIds, dbCommit };

  const sources = await loadHqFormFriendFields(db, authority.tenantId, definitionIds);
  const storeFields = state.friendFields ?? [];
  const storeFolders = [...(state.friendFieldFolders ?? [])];
  let occupiedKeys: Set<string> | null = null;
  const now = new Date().toISOString();

  for (const source of sources) {
    const def = source.definition;
    const sourceGuard = guard(
      `EXISTS(SELECT 1 FROM hq_templates t JOIN hq_template_versions v ON v.id=t.current_version_id AND v.tenant_id=t.tenant_id AND v.template_id=t.id WHERE t.id=? AND t.tenant_id=? AND t.archived_at IS NULL AND COALESCE(t.friend_attribute_type,t.template_type)='friend_field' AND v.id=? AND v.definition_json=?)`,
      [source.id, authority.tenantId, source.versionId, source.definitionJson],
    );

    const distributed = await db.prepare(
      `SELECT p.target_id
       FROM hq_template_distribution_results r
       JOIN hq_template_preflight_resolutions p
         ON p.preflight_id = r.preflight_id AND p.tenant_id = r.tenant_id
        AND p.target_account_id = r.target_account_id
        AND p.item_kind = 'friend_field'
        AND COALESCE(p.friend_attribute_mode, '') <> 'skip'
       WHERE r.tenant_id = ? AND r.template_id = ? AND r.target_account_id = ?
         AND r.status = 'succeeded' AND p.target_id IS NOT NULL
       ORDER BY r.finished_at DESC, r.started_at DESC, r.rowid DESC
       LIMIT 1`,
    ).bind(authority.tenantId, source.id, accountId).first<{ target_id: string }>();

    const isReusableStoreField = (row: (typeof storeFields)[number]) =>
      row.status === 'active' && row.ec_is_master === 0 && row.type === def.field.type;

    const distributedMatch = distributed?.target_id
      ? storeFields.find((row) => row.id === distributed.target_id && isReusableStoreField(row))
      : undefined;

    const exactKeyMatch = distributedMatch
      ? undefined
      : storeFields.find((row) => row.field_key === def.field.fieldKey && isReusableStoreField(row));

    const matchedRow = distributedMatch ?? exactKeyMatch;

    if (matchedRow) {
      targetIds.set(source.id, matchedRow.id);
      if (allocateCommit) {
        dbCommit.push(
          sourceGuard,
          guard(
            `EXISTS(SELECT 1 FROM friend_fields f JOIN friend_field_scopes s ON s.field_id=f.id WHERE f.id=? AND f.status='active' AND f.ec_is_master=0 AND COALESCE(f.type_v8,f.type_v6,f.type)=?${exactKeyMatch ? ' AND f.field_key=?' : ''} AND COALESCE(s.tenant_id,?)=? AND (s.line_account_id=? OR s.line_account_id IS NULL))`,
            exactKeyMatch
              ? [matchedRow.id, def.field.type, def.field.fieldKey, DEFAULT_TENANT_ID, authority.tenantId, accountId]
              : [matchedRow.id, def.field.type, DEFAULT_TENANT_ID, authority.tenantId, accountId],
          ),
        );
      }
      continue;
    }

    const folderIds = new Map<string, string>();
    for (const folder of def.folders) {
      const parentId = folder.parentId ? folderIds.get(folder.parentId) ?? null : null;
      const same = folder.parentId && !parentId
        ? []
        : storeFolders.filter((row) => row.parent_id === parentId && normalizeScopedTagName(row.name) === normalizeScopedTagName(folder.name));
      if (same.length > 1) throw new HqFormFieldReferenceError('SELECTION_REQUIRED');
      if (same[0]) {
        folderIds.set(folder.id, same[0].id);
      } else {
        const createdFolderId = crypto.randomUUID();
        folderIds.set(folder.id, createdFolderId);
        storeFolders.push({ id: createdFolderId, name: folder.name, parent_id: parentId, color: folder.color ?? null, updated_at: now });
        if (allocateCommit) {
          dbCommit.push({
            sql: `INSERT INTO folders(id,kind,name,parent_id,color,account_id,created_at,updated_at) VALUES (?,'friend_field',?,?,?,?,?,?)`,
            bindings: [createdFolderId, folder.name, parentId, folder.color ?? null, accountId, now, now],
          });
        }
      }
    }

    if (!occupiedKeys) {
      const rows = (await db.prepare('SELECT field_key FROM friend_fields ORDER BY field_key').all<{ field_key: string }>()).results;
      occupiedKeys = new Set(rows.map((row) => row.field_key));
    }
    const key = allocateAvailableFieldKey(def.field.fieldKey, def.field.name, occupiedKeys);
    const createdFieldId = crypto.randomUUID();
    targetIds.set(source.id, createdFieldId);

    if (allocateCommit) {
      const field = def.field;
      const folderId = field.folderId ? folderIds.get(field.folderId) ?? null : null;
      const normalizedOptions = (field.options ?? []).map((entry, index) =>
        typeof entry === 'string'
          ? { id: `option_${index + 1}`, label: entry, color: null, status: 'active' as const, displayOrder: index }
          : entry,
      );
      const legacyType = ['time', 'datetime', 'image', 'pdf'].includes(field.type) ? 'text' : field.type;
      dbCommit.push(
        sourceGuard,
        guard('NOT EXISTS(SELECT 1 FROM friend_fields WHERE field_key=?)', [key]),
        {
          sql: `INSERT INTO friend_fields(id,name,folder_id,options_json,default_value,ec_field_path,ec_is_master,is_personal,is_starred,display_order,updated_at,field_key,type,type_v6,type_v8,source,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          bindings: [
            createdFieldId,
            field.name,
            folderId,
            JSON.stringify(normalizedOptions),
            field.defaultValue ?? null,
            field.ecFieldPath ?? null,
            field.ecIsMaster ? 1 : 0,
            field.isPersonal ? 1 : 0,
            field.isStarred ? 1 : 0,
            field.displayOrder ?? 0,
            now,
            key,
            legacyType,
            field.type === 'time' ? 'text' : field.type,
            field.type === 'time' ? 'time' : null,
            field.source ?? 'manual',
            now,
          ],
        },
        {
          sql: `INSERT INTO friend_field_scopes(field_id,tenant_id,line_account_id,created_at) VALUES (?,?,?,?)`,
          bindings: [createdFieldId, authority.tenantId, accountId, now],
        },
        guard(
          `EXISTS(SELECT 1 FROM friend_fields f JOIN friend_field_scopes s ON s.field_id=f.id WHERE f.id=? AND f.status='active' AND f.ec_is_master=0 AND COALESCE(s.tenant_id,?)=? AND (s.line_account_id=? OR s.line_account_id IS NULL))`,
          [createdFieldId, DEFAULT_TENANT_ID, authority.tenantId, accountId],
        ),
      );
    }
  }

  return { targetIds, dbCommit };
}
