import type { MiddlewareHandler } from 'hono';
import type { Env } from '../worker-env.js';
import { canAccessAllLineAccounts } from './account-access.js';

/** 新たな配布コピーだけを保護する。利用先へ参照を結ぶ操作は許可する。 */
export const protectHqMediaCopy: MiddlewareHandler<Env> = async (c, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) return next();
  const match = /^\/api\/media\/([^/]+)(?:\/.*)?$/.exec(c.req.path);
  let ids: string[] = [];
  if (c.req.path === '/api/media/upload-sessions' && c.req.method === 'POST') {
    const body = await c.req.raw.clone().json().catch(() => null) as Record<string, unknown> | null;
    ids = Array.isArray(body?.files) ? body.files.map((file: {targetMediaId?: unknown}) => file?.targetMediaId).filter((id: unknown): id is string => typeof id === 'string') : [];
  } else if (match && match[1] !== 'upload-sessions') {
    let id: string;
    try { id=decodeURIComponent(match[1]); } catch { return c.json({success:false,error:'メディアIDの形式が正しくありません'},400); }
    const suffix=c.req.path.slice(`/api/media/${match[1]}`.length);
    if(c.req.method==='POST' && ['archive','restore','replace-usages','replacement-preview'].some(operation=>suffix===`/${operation}`)) return next();
    if (c.req.method === 'PATCH' && suffix==='') {
      const body = await c.req.raw.clone().json().catch(() => null) as Record<string, unknown> | null;
      if(body && !['filename','r2Key','mimeType','sizeBytes','width','height','durationMs','kind','publicUrl'].some(key=>key in body)) return next();
    }
    ids = [id];
  }
  for (const id of ids) {
    const row = await c.env.DB.prepare('SELECT m.line_account_id FROM hq_media_readonly_copies r JOIN media m ON m.id=r.media_id WHERE r.media_id=?')
      .bind(id).first<{line_account_id: string}>();
    if (!row) continue;
    if (!await canAccessAllLineAccounts(c.env.DB, c.get('staff'), [row.line_account_id])) return c.json({ success: false, error: 'Not found' }, 404);
    return c.json({ success: false, code: 'HQ_MEDIA_COPY_READ_ONLY', error: '統括から配られた素材は読み取り専用です' }, 403);
  }
  return next();
};
