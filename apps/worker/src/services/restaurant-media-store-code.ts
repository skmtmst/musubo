import type { Env } from '../worker-env.js';
import { dbFor } from './db-router.js';

/** 予約メールに書かれた店舗番号で、どの店の予約かを見分ける予約サイト。 */
export const STORE_CODE_MEDIA = 'ikyu';
export const STORE_CODE_PATTERN = /^\d{1,12}$/;

/** 取り込む店舗番号。店が決めた番号を使い、無ければ最初の予約で覚えた番号を使う。 */
export async function mediaStoreCode(env: Env['Bindings'], storeId: string, mediaId: string): Promise<string | null> {
  const row = await dbFor(env, storeId).prepare(`SELECT COALESCE(
      (SELECT store_code FROM rt_store_media_links WHERE store_id = ? AND media_id = ?),
      (SELECT media_store_code FROM rt_reservations
        WHERE store_id = ? AND media_id = ? AND media_store_code IS NOT NULL ORDER BY created_at, id LIMIT 1)) AS code`)
    .bind(storeId, mediaId, storeId, mediaId).first<{ code: string | null }>();
  return row?.code ?? null;
}

/** リンクの設定の版は進めない。別の画面で編集中のリンクの保存を止めないため。 */
export async function saveMediaStoreCode(env: Env['Bindings'], storeId: string, mediaId: string, code: string): Promise<void> {
  await dbFor(env, storeId).prepare(`INSERT INTO rt_store_media_links (store_id, media_id, store_code, version)
    VALUES (?, ?, ?, 0)
    ON CONFLICT(store_id, media_id) DO UPDATE SET store_code = excluded.store_code, updated_at = datetime('now')`)
    .bind(storeId, mediaId, code).run();
}
