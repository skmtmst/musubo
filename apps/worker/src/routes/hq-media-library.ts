import { unpublishHqMedia } from '../services/hq-media-lifecycle.js';
import { saveHqMediaDelivery } from '../services/hq-media-delivery.js';
import { hqMediaContent } from '../services/hq-media-content.js';
import { Hono, type Context } from 'hono';
import { requireHqMediaAuthority } from '../services/hq-media-authority.js';
import { uploadHqMedia } from '../services/hq-media-upload.js';
import { getHqMediaQuota, HqMediaStorageError, HQ_MEDIA_IMAGE_MAX_BYTES } from '../services/hq-media-storage.js';
import type { Env } from '../worker-env.js';
import { canAccessAllLineAccounts } from '../services/account-access.js';
import { checkMediaGate } from '../services/file-scan.js';
import { getPinnedMediaObject } from '../services/media-upload-storage.js';
import { inputError, inputJsonBoundary } from '../lib/input-errors.js';
import {
  HqMediaError,
  createHqMediaFolder,
  deleteHqMedia,
  deleteHqMediaFolder,
  ensureHqMediaFolder,
  getHqMedia,
  getHqMediaDelivery,
  hqFolderNameOf,
  listHqMedia,
  listHqMediaFolders,
  serializeHqMedia,
  setHqMediaArchived,
  storeFolderFor,
  summarizeHqMedia,
  updateHqMedia,
  updateHqMediaFolder,
} from '../services/hq-media-library.js';

/**
 * 統括の登録メディア一覧（左メニュー「登録メディア一覧」）。
 * 統括で使う画像をまとめて置き、選んだものを店（LINEアカウント）へ配る。
 * 配った先は店の登録メディアの同じ名前のフォルダに入り、店のものになる。
 */
export const hqMediaLibrary = new Hono<Env>();

const UPLOAD_MAX_BYTES = HQ_MEDIA_IMAGE_MAX_BYTES;
const UPLOAD_ALLOWED: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg' };

hqMediaLibrary.use('/api/hq/media', requireHqMediaAuthority);
hqMediaLibrary.use('/api/hq/media/*', requireHqMediaAuthority);

function tenantOf(c: Context<Env>): string {
  return c.get('staff')!.tenantId!;
}

function base(c: Context<Env>): string {
  return c.env.WORKER_URL || new URL(c.req.url).origin;
}

async function readJson(c: Context<Env>): Promise<Record<string, unknown>> {
  const body = await c.req.json<unknown>().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

function fail(c: Context<Env>, error: unknown) {
  if(error instanceof Error && error.message.replace(/^D1_ERROR: /,'').replace(/: SQLITE_CONSTRAINT(?:_TRIGGER)?$/,'')==='HQ_MEDIA_DELETING')
    return c.json({success:false,code:'HQ_MEDIA_DELETING',error:'完全削除の処理中です。完了または再試行をお待ちください'},409);
  if (error instanceof HqMediaStorageError) return c.json({ success: false, code: error.code, error: error.message }, 409);
  if (error instanceof HqMediaError) {
    if (error.fields.length) return inputError(c, { success: false, error: error.message, code: error.code }, error.status, error.fields);
    return c.json({ success: false, error: error.message, code: error.code }, error.status);
  }
  throw error;
}

function hasImageSignature(bytes: Uint8Array, mimeType: string): boolean {
  if (mimeType === 'image/png') return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (mimeType === 'image/jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return false;
}

function pageNumber(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 ? Math.min(n, max) : fallback;
}

hqMediaLibrary.get('/api/hq/media', async (c) => {
  try {
    const limit = Math.max(1, pageNumber(c.req.query('limit'), 20, 100));
    const offset = pageNumber(c.req.query('offset'), 0, 1_000_000);
    const { rows, total } = await listHqMedia(c.env.DB, tenantOf(c), {
      folder: c.req.query('folder'),
      kind: c.req.query('kind'),
      q: c.req.query('q'),
      archived: c.req.query('archived') === '1',
      sort: c.req.query('sort'),
      limit,
      offset,
    });
    return c.json({ success: true, data: { items: rows.map((row) => serializeHqMedia(row, base(c))), total, limit, offset } });
  } catch (error) { return fail(c, error); }
});

hqMediaLibrary.get('/api/hq/media/trash',async(c)=>{
  const limit=Math.max(1,pageNumber(c.req.query('limit'),20,100)),offset=pageNumber(c.req.query('offset'),0,1_000_000);
  const {rows,total}=await listHqMedia(c.env.DB,tenantOf(c),{trashed:true,limit,offset});
  return c.json({success:true,data:{items:rows.map(row=>serializeHqMedia(row,base(c))),total,limit,offset}});
});

hqMediaLibrary.get('/api/hq/media/quota', async (c) => {
  return c.json({ success: true, data: await getHqMediaQuota(c.env.DB, tenantOf(c)) });
});

hqMediaLibrary.get('/api/hq/media/summary', async (c) => {
  return c.json({ success: true, data: await summarizeHqMedia(c.env.DB, tenantOf(c)) });
});

hqMediaLibrary.get('/api/hq/media/folders', async (c) => {
  return c.json({ success: true, data: await listHqMediaFolders(c.env.DB, tenantOf(c)) });
});

hqMediaLibrary.post('/api/hq/media/folders', inputJsonBoundary(), async (c) => {
  try {
    return c.json({ success: true, data: await createHqMediaFolder(c.env.DB, tenantOf(c), await readJson(c)) }, 201);
  } catch (error) { return fail(c, error); }
});

hqMediaLibrary.patch('/api/hq/media/folders/:id', inputJsonBoundary(), async (c) => {
  try {
    await updateHqMediaFolder(c.env.DB, tenantOf(c), c.req.param('id'), await readJson(c));
    return c.json({ success: true, data: null });
  } catch (error) { return fail(c, error); }
});

hqMediaLibrary.delete('/api/hq/media/folders/:id', async (c) => {
  try {
    await deleteHqMediaFolder(c.env.DB, tenantOf(c), c.req.param('id'));
    return c.json({ success: true, data: null });
  } catch (error) { return fail(c, error); }
});

/** 画像を登録する（PNG・JPEG・10MBまで）。開いているフォルダへ入れる。 */
hqMediaLibrary.post('/api/hq/media', inputJsonBoundary({}, { maxBytes: Math.ceil(UPLOAD_MAX_BYTES / 3) * 4 + 4096 }), async (c) => {
  try {
    const tenantId = tenantOf(c);
    const body = await readJson(c);
    const filename = typeof body.filename === 'string' ? body.filename.trim() : '';
    let data = typeof body.data === 'string' ? body.data : '';
    let mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
    if (!filename || filename.length > 200 || /[\\/\u0000-\u001f]/.test(filename)) return inputError(c, { success: false, error: 'ファイル名を確かめてください' }, 400, ['filename']);
    const dataUrl = /^data:([^;]+);base64,(.+)$/.exec(data);
    if (dataUrl) { mimeType = dataUrl[1]; data = dataUrl[2]; }
    const ext = UPLOAD_ALLOWED[mimeType];
    if (!ext) return inputError(c, { success: false, error: '画像は PNG・JPEG を選んでください' }, 400, ['mimeType']);
    if (!data) return inputError(c, { success: false, error: 'ファイルの中身がありません' }, 400, ['data']);
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0)); } catch { return inputError(c, { success: false, error: 'ファイルの中身を読み取れませんでした' }, 400, ['data']); }
    if (bytes.byteLength > UPLOAD_MAX_BYTES) return c.json({ success: false, error: 'ファイルが大きすぎます（上限 10MB）' }, 413);
    if (!hasImageSignature(bytes, mimeType)) return inputError(c, { success: false, error: 'ファイルの実際の形式が、選んだ形式と一致しません' }, 400, ['mimeType']);
    const folderId = await ensureHqMediaFolder(c.env.DB, tenantId, body.folderId);
    const { hqMediaId: id } = await uploadHqMedia(c.env.DB, c.env.IMAGES, {
      tenantId, filename, mimeType, bytes, folderId,
      width: typeof body.width === 'number' ? body.width : null,
      height: typeof body.height === 'number' ? body.height : null,
      actorId: c.get('staff')!.id,
    });
    const row = await getHqMedia(c.env.DB, tenantId, id);
    return c.json({ success: true, data: serializeHqMedia(row!, base(c)) }, 201);
  } catch (error) { return fail(c, error); }
});

hqMediaLibrary.get('/api/hq/media/:id/content', async c => {try{return await hqMediaContent(c,false);}catch(error){return fail(c,error);}});
hqMediaLibrary.post('/api/hq/media/:id/publish', async c => {try{return await hqMediaContent(c,true);}catch(error){return fail(c,error);}});
hqMediaLibrary.delete('/api/hq/media/:id/publish',async c=>{try{
  const data=await unpublishHqMedia(c.env.DB,c.env.IMAGES,tenantOf(c),c.req.param('id'));return c.json({success:true,data});
}catch(error){return fail(c,error);}});

hqMediaLibrary.get('/api/hq/media/:id', async (c) => {
  const row = await getHqMedia(c.env.DB, tenantOf(c), c.req.param('id'));
  if (!row) return c.json({ success: false, error: 'メディアが見つかりません' }, 404);
  return c.json({ success: true, data: serializeHqMedia(row, base(c)) });
});

hqMediaLibrary.patch('/api/hq/media/:id', inputJsonBoundary({ filename: ['string'], folderId: ['string', 'null'] }), async (c) => {
  try {
    const tenantId = tenantOf(c);
    await updateHqMedia(c.env.DB, tenantId, c.req.param('id'), await readJson(c));
    return c.json({ success: true, data: serializeHqMedia((await getHqMedia(c.env.DB, tenantId, c.req.param('id')))!, base(c)) });
  } catch (error) { return fail(c, error); }
});

hqMediaLibrary.post('/api/hq/media/:id/archive', inputJsonBoundary(), async (c) => {
  try {
    await setHqMediaArchived(c.env.DB, tenantOf(c), c.req.param('id'), true);
    return c.json({ success: true, data: null });
  } catch (error) { return fail(c, error); }
});

hqMediaLibrary.post('/api/hq/media/:id/restore', inputJsonBoundary(), async (c) => {
  try {
    await setHqMediaArchived(c.env.DB, tenantOf(c), c.req.param('id'), false);
    return c.json({ success: true, data: null });
  } catch (error) { return fail(c, error); }
});

hqMediaLibrary.delete('/api/hq/media/:id', async (c) => {
  try {
    await deleteHqMedia(c.env.DB, c.env.IMAGES, tenantOf(c), c.req.param('id'));
    return c.json({ success: true, data: null });
  } catch (error) { return fail(c, error); }
});

/**
 * 1件を店へ配る。店ごとに実体を写し、店の登録メディアの同じ名前のフォルダへ入れる。
 * 同じ店へ二度配っても増えない。統括で消しても、配った先は残る。
 */
hqMediaLibrary.post('/api/hq/media/:id/deliver', inputJsonBoundary(), async (c) => {
  try {
    const tenantId = tenantOf(c);
    const staff = c.get('staff');
    const row = await getHqMedia(c.env.DB, tenantId, c.req.param('id'));
    if (!row || row.archived_at || row.deleted_at) return c.json({ success: false, error: 'メディアが見つかりません' }, 404);
    const body = await readJson(c);
    const rawIds = Array.isArray(body.lineAccountIds) ? body.lineAccountIds : [];
    const lineAccountIds = [...new Set(rawIds.filter((v): v is string => typeof v === 'string' && v.trim() !== ''))];
    if (lineAccountIds.length === 0) return inputError(c, { success: false, error: '配る先のアカウントを1つ以上選んでください' }, 400, ['lineAccountIds']);
    if (lineAccountIds.length > 50) return inputError(c, { success: false, error: '一度に配れるアカウントは50件までです' }, 400, ['lineAccountIds']);
    if (!await canAccessAllLineAccounts(c.env.DB, staff, lineAccountIds)) {
      return c.json({ success: false, error: '配る先に、この統括のアカウントではないものが含まれています' }, 404);
    }
    const gate = await checkMediaGate(c.env.DB, c.env.IMAGES, {
      id: row.media_id, lineAccountId: null, r2Key: row.r2_key, filename: row.filename, mimeType: row.mime_type,
      sizeBytes: row.size_bytes, width: row.width, height: row.height,
    });
    if (!gate.allowed) return c.json({ success: false, code: gate.code, error: gate.message }, 409);
    const folderName = await hqFolderNameOf(c.env.DB, tenantId, row.folder_id);
    const results: Array<{ lineAccountId: string; mediaId: string; alreadyDelivered: boolean }> = [];
    for (const lineAccountId of lineAccountIds) {
      const existing = await getHqMediaDelivery(c.env.DB, row.id, lineAccountId);
      if (existing) { results.push({ lineAccountId, mediaId: existing.media_id, alreadyDelivered: true }); continue; }
      const source = await getPinnedMediaObject(c.env.IMAGES, row.r2_key, gate.etag, {kind:'deliver',db:c.env.DB});
      if (!source) return c.json({ success: false, error: 'メディアの実体が見つかりません。登録し直してください' }, 409);
      const bytes = new Uint8Array(await source.arrayBuffer());
      results.push(await saveHqMediaDelivery(c.env.DB, c.env.IMAGES, {
        tenantId, hqMediaId: row.id, accountId: lineAccountId, bytes,
        filename: row.filename, mimeType: row.mime_type, width: row.width, height: row.height,
        folderId: await storeFolderFor(c.env.DB, lineAccountId, folderName), actorId: staff!.id,
      }));
    }
    const detail = await getHqMedia(c.env.DB, tenantId, row.id);
    return c.json({ success: true, data: { item: serializeHqMedia(detail!, base(c)), deliveries: results } });
  } catch (error) { return fail(c, error); }
});
