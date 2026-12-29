import type { Attachment } from 'postal-mime';
import type { InquiryAttachment } from '@line-crm/db';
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

/** 添付を先に置き場へ入れる。文と添付の記録は、その後に1回で書く。 */
export async function storeFiles(images: R2Bucket, inquiryId: string, files: Attachment[]): Promise<{ attachments: InquiryAttachment[]; lost: number }> {
  const attachments: InquiryAttachment[] = [];
  for (const file of files) {
    const key = `${PREFIX}${inquiryId}/${crypto.randomUUID()}`;
    try {
      await images.put(key, file.content as ArrayBuffer, { httpMetadata: { contentType: file.mimeType } });
      attachments.push({ key, name: file.filename || '添付', mimeType: file.mimeType });
    } catch {
      // 添付が保存できなくても、文は届いたことにする。取れなかった数は画面に出す。
      logger.error('ops_inquiries.attachment_store_failed');
    }
  }
  return { attachments, lost: files.length - attachments.length };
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
