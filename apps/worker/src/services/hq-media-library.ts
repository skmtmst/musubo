import { containsText } from '@line-crm/db/src/text-search.js';
import { trashHqMedia, restoreHqMediaStatements } from './hq-media-lifecycle.js';
import { HqMediaError } from './hq-media-errors.js';
export { HqMediaError } from './hq-media-errors.js';
/**
 * 統括の登録メディア（左メニュー「登録メディア一覧」）の読み書き。
 * 実体は media の行（line_account_id は空）で、統括ごとの置き場は hq_media、
 * フォルダは hq_media_groups、店へ配った記録は hq_media_deliveries に持つ。
 */
import { isFolderSelectColor } from '@line-crm/shared';

export type HqMediaKind = 'image' | 'video' | 'audio' | 'file';

export interface HqMediaRow {
  id: string;
  tenant_id: string;
  media_id: string;
  folder_id: string | null;
  source: 'upload' | 'banner';
  deleted_at?: string | null;
  publication_state?: 'active' | 'withdrawn' | null;
  archived_at: string | null;
  created_by: string | null;
  created_at: string;
  kind: HqMediaKind;
  filename: string;
  mime_type: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  r2_key: string;
  public_url: string | null;
  delivered_account_ids: string | null;
}

export type HqMediaItem = import('@line-crm/shared').HqMediaLibraryItem;

export interface HqMediaFolder {
  id: string;
  name: string;
  color: string | null;
  displayOrder: number;
  count: number;
}


const SELECT = `SELECT h.id, h.tenant_id, h.media_id, h.folder_id, h.source, h.archived_at, h.created_by, h.created_at,
  (SELECT deleted_at FROM hq_media_trash WHERE hq_media_id=h.id) AS deleted_at, m.kind, m.filename, m.mime_type, m.size_bytes, m.width, m.height, m.r2_key, m.public_url,
  (SELECT state FROM hq_media_publications p WHERE p.media_id=h.media_id AND p.tenant_id=h.tenant_id) AS publication_state,
  (SELECT group_concat(d.line_account_id) FROM hq_media_deliveries d WHERE d.hq_media_id = h.id) AS delivered_account_ids
  FROM hq_media h JOIN media m ON m.id = h.media_id`;

export function serializeHqMedia(row: HqMediaRow, base: string): HqMediaItem {
  return {
    id: row.id,
    mediaId: row.media_id,
    kind: row.kind,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    width: row.width,
    height: row.height,
    url: row.r2_key.startsWith('private/hq-media/') ? `${base}/api/hq/media/${row.id}/content` : row.public_url ?? `${base}/images/${row.r2_key}`,
    folderId: row.folder_id,
    source: row.source,
    archivedAt: row.archived_at,
    deletedAt: row.deleted_at ?? null,
    publication: row.publication_state ? {state:row.publication_state} : null,
    createdAt: row.created_at,
    deliveredAccountIds: row.delivered_account_ids ? row.delivered_account_ids.split(',') : [],
  };
}

export interface HqMediaListQuery {
  folder?: string;
  kind?: string;
  q?: string;
  archived?: boolean;
  trashed?: boolean;
  /** newest（既定）・oldest・name・usage（配ったアカウントの多い順。選ぶ窓の「よく使う」）。 */
  sort?: string;
  limit: number;
  offset: number;
}

const ORDER: Record<string, string> = {
  newest: 'h.created_at DESC, h.id DESC',
  oldest: 'h.created_at ASC, h.id ASC',
  name: 'm.filename COLLATE NOCASE ASC, h.id ASC',
  usage: '(SELECT COUNT(*) FROM hq_media_deliveries d WHERE d.hq_media_id = h.id) DESC, h.created_at DESC, h.id DESC',
};

const KINDS: HqMediaKind[] = ['image', 'video', 'audio', 'file'];

function listWhere(tenantId: string, query: Omit<HqMediaListQuery, 'limit' | 'offset'>) {
  const where = ['h.tenant_id = ?', query.trashed ? 'EXISTS(SELECT 1 FROM hq_media_trash WHERE hq_media_id=h.id)' : 'NOT EXISTS(SELECT 1 FROM hq_media_trash WHERE hq_media_id=h.id)', ...(query.trashed ? [] : [query.archived ? 'h.archived_at IS NOT NULL' : 'h.archived_at IS NULL'])];
  const binds: unknown[] = [tenantId];
  if (query.folder === 'none') where.push('h.folder_id IS NULL');
  else if (query.folder && query.folder !== 'all') { where.push('h.folder_id = ?'); binds.push(query.folder); }
  if (query.kind) {
    if (!KINDS.includes(query.kind as HqMediaKind)) throw new HqMediaError('INVALID_KIND', 400, '種類の指定が正しくありません', ['kind']);
    where.push('m.kind = ?'); binds.push(query.kind);
  }
  const q = query.q?.trim();
  if (q) { where.push(containsText('m.filename')); binds.push(q); }
  return { sql: where.join(' AND '), binds };
}

export async function listHqMedia(db: D1Database, tenantId: string, query: HqMediaListQuery): Promise<{ rows: HqMediaRow[]; total: number }> {
  const { sql, binds } = listWhere(tenantId, query);
  const rows = await db.prepare(`${SELECT} WHERE ${sql} ORDER BY ${ORDER[query.sort ?? ''] ?? ORDER.newest} LIMIT ? OFFSET ?`)
    .bind(...binds, query.limit, query.offset).all<HqMediaRow>();
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM hq_media h JOIN media m ON m.id = h.media_id WHERE ${sql}`)
    .bind(...binds).first<{ n: number }>();
  return { rows: rows.results ?? [], total: Number(total?.n ?? 0) };
}

export async function getHqMedia(db: D1Database, tenantId: string, id: string): Promise<HqMediaRow | null> {
  return db.prepare(`${SELECT} WHERE h.tenant_id = ? AND h.id = ?`).bind(tenantId, id).first<HqMediaRow>();
}

export interface HqMediaSummary {
  total: number;
  kindTotals: Record<HqMediaKind, number>;
  undeliveredTotal: number;
  archivedTotal: number;
  sizeBytes: number;
  ungroupedCount: number;
  folders: HqMediaFolder[];
}

export async function summarizeHqMedia(db: D1Database, tenantId: string): Promise<HqMediaSummary> {
  const kinds = await db.prepare(`SELECT m.kind AS kind, COUNT(*) AS n, COALESCE(SUM(m.size_bytes), 0) AS bytes
      FROM hq_media h JOIN media m ON m.id = h.media_id WHERE h.tenant_id = ? AND h.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media_trash WHERE hq_media_id=h.id) GROUP BY m.kind`)
    .bind(tenantId).all<{ kind: HqMediaKind; n: number; bytes: number }>();
  const kindTotals: Record<HqMediaKind, number> = { image: 0, video: 0, audio: 0, file: 0 };
  let total = 0;
  let sizeBytes = 0;
  for (const row of kinds.results ?? []) {
    if (row.kind in kindTotals) kindTotals[row.kind] = Number(row.n);
    total += Number(row.n);
    sizeBytes += Number(row.bytes);
  }
  const other = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM hq_media h WHERE h.tenant_id = ?1 AND h.archived_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hq_media_trash WHERE hq_media_id=h.id)) AS archived,
      (SELECT COUNT(*) FROM hq_media h WHERE h.tenant_id = ?1 AND h.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media_trash WHERE hq_media_id=h.id)
         AND NOT EXISTS (SELECT 1 FROM hq_media_deliveries d WHERE d.hq_media_id = h.id)) AS undelivered,
      (SELECT COUNT(*) FROM hq_media h WHERE h.tenant_id = ?1 AND h.archived_at IS NULL AND h.folder_id IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media_trash WHERE hq_media_id=h.id)) AS ungrouped`)
    .bind(tenantId).first<{ archived: number; undelivered: number; ungrouped: number }>();
  const folders = await listHqMediaFolders(db, tenantId);
  return {
    total, kindTotals, sizeBytes,
    archivedTotal: Number(other?.archived ?? 0),
    undeliveredTotal: Number(other?.undelivered ?? 0),
    ungroupedCount: Number(other?.ungrouped ?? 0),
    folders,
  };
}

export async function listHqMediaFolders(db: D1Database, tenantId: string): Promise<HqMediaFolder[]> {
  const rows = await db.prepare(`SELECT f.id, f.name, f.color, f.display_order,
      (SELECT COUNT(*) FROM hq_media h WHERE h.folder_id = f.id AND h.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM hq_media_trash WHERE hq_media_id=h.id)) AS count
      FROM hq_media_groups f WHERE f.tenant_id = ? ORDER BY f.display_order ASC, f.name ASC`)
    .bind(tenantId).all<{ id: string; name: string; color: string | null; display_order: number; count: number }>();
  return (rows.results ?? []).map((row) => ({ id: row.id, name: row.name, color: row.color, displayOrder: Number(row.display_order), count: Number(row.count) }));
}

function folderName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new HqMediaError('INVALID_FOLDER_NAME', 422, 'フォルダ名を入力してください', ['name']);
  const name = value.trim();
  if (name.length > 100) throw new HqMediaError('INVALID_FOLDER_NAME', 422, 'フォルダ名は100文字以内にしてください', ['name']);
  return name;
}

function folderColor(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (!isFolderSelectColor(value)) throw new HqMediaError('INVALID_FOLDER_COLOR', 422, 'フォルダの色を選び直してください', ['color']);
  return value as string;
}

async function nameTaken(db: D1Database, tenantId: string, name: string, exceptId?: string): Promise<boolean> {
  const row = await db.prepare('SELECT id FROM hq_media_groups WHERE tenant_id = ? AND name = ?').bind(tenantId, name).first<{ id: string }>();
  return Boolean(row && row.id !== exceptId);
}

export async function createHqMediaFolder(db: D1Database, tenantId: string, input: Record<string, unknown>): Promise<HqMediaFolder> {
  const name = folderName(input.name);
  const color = folderColor(input.color);
  if (await nameTaken(db, tenantId, name)) throw new HqMediaError('FOLDER_NAME_TAKEN', 409, '同じ名前のフォルダがあります', ['name']);
  const order = await db.prepare('SELECT COALESCE(MAX(display_order), 0) + 1 AS n FROM hq_media_groups WHERE tenant_id = ?').bind(tenantId).first<{ n: number }>();
  const id = crypto.randomUUID();
  await db.prepare('INSERT INTO hq_media_groups (id, tenant_id, name, color, display_order) VALUES (?, ?, ?, ?, ?)')
    .bind(id, tenantId, name, color, Number(order?.n ?? 1)).run();
  return { id, name, color, displayOrder: Number(order?.n ?? 1), count: 0 };
}

export async function updateHqMediaFolder(db: D1Database, tenantId: string, id: string, input: Record<string, unknown>): Promise<void> {
  const current = await db.prepare('SELECT id FROM hq_media_groups WHERE tenant_id = ? AND id = ?').bind(tenantId, id).first();
  if (!current) throw new HqMediaError('NOT_FOUND', 404, 'フォルダが見つかりません');
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (input.name !== undefined) {
    const name = folderName(input.name);
    if (await nameTaken(db, tenantId, name, id)) throw new HqMediaError('FOLDER_NAME_TAKEN', 409, '同じ名前のフォルダがあります', ['name']);
    sets.push('name = ?'); binds.push(name);
  }
  if (input.color !== undefined) { sets.push('color = ?'); binds.push(folderColor(input.color)); }
  if (!sets.length) return;
  await db.prepare(`UPDATE hq_media_groups SET ${sets.join(', ')}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE tenant_id = ? AND id = ?`)
    .bind(...binds, tenantId, id).run();
}

/** フォルダを消す。中のメディアは未分類へ戻る（ON DELETE SET NULL）。 */
export async function deleteHqMediaFolder(db: D1Database, tenantId: string, id: string): Promise<void> {
  const current = await db.prepare('SELECT id FROM hq_media_groups WHERE tenant_id = ? AND id = ?').bind(tenantId, id).first();
  if (!current) throw new HqMediaError('NOT_FOUND', 404, 'フォルダが見つかりません');
  await db.batch([
    db.prepare('UPDATE hq_media SET folder_id = NULL WHERE tenant_id = ? AND folder_id = ?').bind(tenantId, id),
    db.prepare('DELETE FROM hq_media_groups WHERE tenant_id = ? AND id = ?').bind(tenantId, id),
  ]);
}

export async function ensureHqMediaFolder(db: D1Database, tenantId: string, folderId: unknown): Promise<string | null> {
  if (folderId === undefined || folderId === null || folderId === '') return null;
  if (typeof folderId !== 'string') throw new HqMediaError('INVALID_FOLDER', 422, 'フォルダを選び直してください', ['folderId']);
  const row = await db.prepare('SELECT id FROM hq_media_groups WHERE tenant_id = ? AND id = ?').bind(tenantId, folderId).first<{ id: string }>();
  if (!row) throw new HqMediaError('INVALID_FOLDER', 422, 'フォルダを選び直してください', ['folderId']);
  return row.id;
}

export async function linkHqMedia(db: D1Database, input: { tenantId: string; mediaId: string; folderId: string | null; createdBy: string | null }): Promise<string> {
  const id = `hqm-${input.mediaId}`;
  await db.prepare(`INSERT INTO hq_media (id, tenant_id, media_id, folder_id, source, created_by) VALUES (?, ?, ?, ?, 'upload', ?)`)
    .bind(id, input.tenantId, input.mediaId, input.folderId, input.createdBy).run();
  return id;
}

export async function updateHqMedia(db: D1Database, tenantId: string, id: string, input: Record<string, unknown>): Promise<void> {
  const current = await getHqMedia(db, tenantId, id);
  if (!current) throw new HqMediaError('NOT_FOUND', 404, 'メディアが見つかりません');
  if(current.deleted_at)throw new HqMediaError('TRASHED_MEDIA',409,'ゴミ箱から戻してから変更してください');
  if (input.filename !== undefined) {
    if (typeof input.filename !== 'string' || !input.filename.trim()) throw new HqMediaError('INVALID_FILENAME', 422, 'ファイル名を入力してください', ['filename']);
    const filename = input.filename.trim();
    if (filename.length > 200 || /[\\/\u0000-\u001f]/.test(filename)) throw new HqMediaError('INVALID_FILENAME', 422, 'ファイル名に使えない文字があります', ['filename']);
    await db.prepare('UPDATE media SET filename = ? WHERE id = ?').bind(filename, current.media_id).run();
  }
  if (input.folderId !== undefined) {
    const folderId = await ensureHqMediaFolder(db, tenantId, input.folderId);
    await db.prepare('UPDATE hq_media SET folder_id = ? WHERE tenant_id = ? AND id = ?').bind(folderId, tenantId, id).run();
  }
}

export async function setHqMediaArchived(db: D1Database, tenantId: string, id: string, archived: boolean): Promise<void> {
  const statement=db.prepare(`UPDATE hq_media SET archived_at = ${archived ? "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" : 'NULL'} WHERE tenant_id = ? AND id = ?`).bind(tenantId,id);
  try {
    const results=await db.batch([...(archived?[]:restoreHqMediaStatements(db,tenantId,id)),statement]);
    if(!results.at(-1)?.meta.changes)throw new HqMediaError('NOT_FOUND',404,'メディアが見つかりません');
  } catch(error) {
    if(/malformed JSON/.test(String(error)))throw new HqMediaError('CLEANUP_PENDING',409,'完全削除の処理中は戻せません');
    throw error;
  }
}

/** ゴミ箱の印だけを付ける。原本・公開画像・配布コピーと容量は保つ。 */
export async function deleteHqMedia(db:D1Database,_bucket:R2Bucket,tenantId:string,id:string):Promise<void> {
  await trashHqMedia(db,tenantId,id);
}

/** 店の登録メディアで、統括のフォルダと同じ名前のフォルダ。無ければ作る。統括の未分類は店の未分類。 */
export async function storeFolderFor(db: D1Database, lineAccountId: string, hqFolderName: string | null): Promise<string | null> {
  if (!hqFolderName) return null;
  const found = await db.prepare("SELECT id FROM folders WHERE kind = 'media' AND account_id = ? AND name = ? ORDER BY display_order ASC LIMIT 1")
    .bind(lineAccountId, hqFolderName).first<{ id: string }>();
  if (found) return found.id;
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO folders (id, kind, name, parent_id, display_order, color, account_id, created_at, updated_at)
      VALUES (?, 'media', ?, NULL, (SELECT COALESCE(MAX(display_order), 0) + 1 FROM folders WHERE kind = 'media' AND account_id = ?), NULL, ?,
              strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours'), strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours'))`)
    .bind(id, hqFolderName, lineAccountId, lineAccountId).run();
  return id;
}

export async function hqFolderNameOf(db: D1Database, tenantId: string, folderId: string | null): Promise<string | null> {
  if (!folderId) return null;
  const row = await db.prepare('SELECT name FROM hq_media_groups WHERE tenant_id = ? AND id = ?').bind(tenantId, folderId).first<{ name: string }>();
  return row?.name ?? null;
}

export async function getHqMediaDelivery(db: D1Database, hqMediaId: string, lineAccountId: string): Promise<{ media_id: string } | null> {
  return db.prepare('SELECT media_id FROM hq_media_deliveries WHERE hq_media_id = ? AND line_account_id = ?').bind(hqMediaId, lineAccountId).first<{ media_id: string }>();
}

export async function recordHqMediaDelivery(db: D1Database, input: { hqMediaId: string; lineAccountId: string; mediaId: string; deliveredBy: string | null }): Promise<void> {
  await db.prepare('INSERT OR IGNORE INTO hq_media_deliveries (hq_media_id, line_account_id, media_id, delivered_by) VALUES (?, ?, ?, ?)')
    .bind(input.hqMediaId, input.lineAccountId, input.mediaId, input.deliveredBy).run();
}
