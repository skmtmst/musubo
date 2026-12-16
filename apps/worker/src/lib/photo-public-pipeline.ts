import type { Context } from 'hono';
import type { Env } from '../worker-env.js';

/**
 * 写真の受付・自動処理・公開・画像配信を一括で止める暫定スイッチ。
 *
 * 恒久修正が入るまで既定で停止する（未設定・空・"true" 以外の値はすべて停止）。
 * 明示的に `NEN_PHOTO_PUBLIC_PIPELINE_ENABLED = "true"` を入れた時だけ通常動作へ戻す。
 */
export const PHOTO_PUBLIC_PIPELINE_ENV_KEY = 'NEN_PHOTO_PUBLIC_PIPELINE_ENABLED' as const;

export const PHOTO_SUBMISSION_PAUSED_MESSAGE =
  '写真の受付を一時停止しています。しばらくしてからお試しください。';

export const PHOTO_PUBLICATION_PAUSED_MESSAGE =
  '写真の公開・掲載機能を一時停止しています。しばらくしてからお試しください。';

export const PHOTO_OPERATION_PAUSED_MESSAGE =
  '写真の安全確認の改修が完了するまで、写真の審査・採用・掲載・自動処理を一時停止しています。';

export const PHOTO_IMAGE_PAUSED_MESSAGE =
  '写真の公開を一時停止しているため、画像を表示できません。';

export function photoPublicPipelineEnabled(
  env: { NEN_PHOTO_PUBLIC_PIPELINE_ENABLED?: string } | undefined,
): boolean {
  return env?.NEN_PHOTO_PUBLIC_PIPELINE_ENABLED === 'true';
}

/** R2 のキー名から NEN 写真提出に属する派生・原本かを判定する。 */
export function isPhotoSubmissionImageKey(key: string): boolean {
  return key.startsWith('nen-photo-public/')
    || key.startsWith('nen-photo-review/')
    || key.startsWith('nen-photo-originals/');
}

/**
 * 古いカスタム URL 等でプレフィックスが `nen-photo-*` でない場合も含め、
 * `nen_photo_submissions` または `nen_photo_derivatives` に紐づく画像キーかを照合する。
 */
export async function isStoredPhotoImageKey(db: D1Database, key: string): Promise<boolean> {
  if (isPhotoSubmissionImageKey(key)) return true;
  const suffix = `/images/${key}`;
  const submission = await db.prepare(
    `SELECT 1 FROM nen_photo_submissions
      WHERE r2_key = ? OR review_r2_key = ? OR public_r2_key = ?
         OR substr(image_url, -length(?)) = ?
         OR substr(review_image_url, -length(?)) = ?
         OR substr(public_image_url, -length(?)) = ?
      LIMIT 1`,
  ).bind(key, key, key, suffix, suffix, suffix, suffix, suffix, suffix).first();
  if (submission) return true;
  const derivative = await db.prepare(
    `SELECT 1 FROM nen_photo_derivatives WHERE r2_key = ? LIMIT 1`,
  ).bind(key).first();
  return Boolean(derivative);
}

export function pausedPhotoSubmissionResponse(c: Context<Env>) {
  return c.json(
    { success: false, code: 'PHOTO_SUBMISSION_PAUSED', error: PHOTO_SUBMISSION_PAUSED_MESSAGE },
    503,
  );
}

export function pausedPhotoPublicationResponse(c: Context<Env>) {
  return c.json(
    { success: false, code: 'PHOTO_PUBLICATION_PAUSED', error: PHOTO_PUBLICATION_PAUSED_MESSAGE },
    503,
  );
}

export function pausedPhotoOperationResponse(c: Context<Env>) {
  return c.json(
    { success: false, code: 'PHOTO_PUBLIC_PIPELINE_PAUSED', error: PHOTO_OPERATION_PAUSED_MESSAGE },
    503,
  );
}

export function pausedPhotoImageResponse(c: Context<Env>) {
  c.header('Cache-Control', 'private, no-store');
  return c.json(
    { success: false, code: 'PHOTO_DELIVERY_PAUSED', error: PHOTO_IMAGE_PAUSED_MESSAGE },
    409,
  );
}
