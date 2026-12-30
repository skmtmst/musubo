import { countRecentSpamInquiries } from '@line-crm/db';
import type { Env } from '../../worker-env.js';
import { notifySpamCount } from './outgoing.js';

const DAY_MS = 24 * 60 * 60_000;

/** 迷惑の疑いは1件ずつ知らせず、朝9時（日本時間）の回にまとめて1通だけ知らせる。 */
export async function reportSpamInquiries(env: Env['Bindings'], now: Date): Promise<void> {
  if (now.getUTCHours() !== 0) return;
  await notifySpamCount(env, await countRecentSpamInquiries(env.DB, new Date(now.getTime() - DAY_MS)));
}
