import { countRecentSpamInquiries, deleteInquiry, expiredInquiryIds, forgetOldBlockedSenders } from '@line-crm/db';
import type { Env } from '../../worker-env.js';
import { deleteInquiryFiles } from './files.js';
import { notifySpamCount } from './outgoing.js';

const DAY_MS = 24 * 60 * 60_000;

/** 期限を過ぎたお問い合わせを、添付ごと消す。添付が消せなかった物は、次の回にもう一度消す。 */
export async function purgeExpiredInquiries(env: { DB: D1Database; IMAGES: R2Bucket }, now: Date): Promise<number> {
  const ids = await expiredInquiryIds(env.DB, now);
  for (const id of ids) {
    await deleteInquiryFiles(env.IMAGES, id);
    await deleteInquiry(env.DB, id);
  }
  await forgetOldBlockedSenders(env.DB, now);
  return ids.length;
}

/** 迷惑の疑いは1件ずつ知らせず、朝9時（日本時間）の回にまとめて1通だけ知らせる。 */
export async function reportSpamInquiries(env: Env['Bindings'], now: Date): Promise<void> {
  if (now.getUTCHours() !== 0) return;
  await notifySpamCount(env, await countRecentSpamInquiries(env.DB, new Date(now.getTime() - DAY_MS)));
}
