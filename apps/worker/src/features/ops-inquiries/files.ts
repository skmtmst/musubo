import type { Attachment } from 'postal-mime';
import { setInquiryAttachments, type InquiryAttachment } from '@line-crm/db';
import { logger } from '@line-crm/shared/server';
import { validateAccountEmailAttachment } from '../../services/account-email-attachments.js';

const MAX_FILES = 5;
const ACCEPTED = /^(?:image\/(?:jpeg|png|gif|webp)|application\/pdf)$/;
const PREFIX = 'private/ops-inquiries/';

/** 受け取る添付（画像と PDF、5つまで）と、断った数に分ける。 */
export function acceptedFiles(files: Attachment[]): { files: Attachment[]; dropped: number } {
  const kept = files.filter((file) => {
    if (!ACCEPTED.test(file.mimeType)) return false;
    try { validateAccountEmailAttachment(file); return true; } catch { return false; }
  }).slice(0, MAX_FILES);
  return { files: kept, dropped: files.length - kept.length };
}

export async function storeFiles(env: { DB: D1Database; IMAGES: R2Bucket }, inquiryId: string, messageId: string | null, files: Attachment[]): Promise<void> {
  if (!files.length) return;
  const attachments: InquiryAttachment[] = [];
  for (const file of files) {
    const key = `${PREFIX}${inquiryId}/${crypto.randomUUID()}`;
    try {
      await env.IMAGES.put(key, file.content as ArrayBuffer, { httpMetadata: { contentType: file.mimeType } });
      attachments.push({ key, name: file.filename || '添付', mimeType: file.mimeType });
    } catch {
      // 添付が保存できなくても、文は届いたことにする。取れなかった数は画面に出す。
      logger.error('ops_inquiries.attachment_store_failed');
    }
  }
  await setInquiryAttachments(env.DB, { inquiryId, messageId, attachments, lost: files.length - attachments.length });
}

export function readAttachments(raw: string): InquiryAttachment[] {
  try {
    const parsed = JSON.parse(raw) as InquiryAttachment[];
    return Array.isArray(parsed) ? parsed.filter((file) => typeof file?.key === 'string' && file.key.startsWith(PREFIX)) : [];
  } catch { return []; }
}

export async function deleteInquiryFiles(images: R2Bucket, inquiryId: string): Promise<void> {
  for (;;) {
    const page = await images.list({ prefix: `${PREFIX}${inquiryId}/`, limit: 100 });
    if (page.objects.length) await images.delete(page.objects.map((object) => object.key));
    if (!page.truncated) return;
  }
}
