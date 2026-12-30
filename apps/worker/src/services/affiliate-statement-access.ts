import { getAffiliateByFriendId, getAffiliateStatementDownload } from '@line-crm/db';
import type { Env } from '../worker-env.js';
import type { ResolvedLineFriend } from './affiliate-self-auth.js';

type StatementFile = NonNullable<Awaited<ReturnType<typeof getAffiliateStatementDownload>>>;

export type OwnStatement =
  | { status: 'friend_not_found' | 'not_affiliate' | 'not_found' | 'unconfigured' | 'file_missing' }
  | { status: 'ok'; affiliateId: string; file: StatementFile; signingKey: string };

/**
 * 本人として解決した人が、その支払明細を開けるか。ダウンロードの口と、知らせを送る前の確かめが同じ判断を使う。
 * ファイルの本文を続けて読む時だけ checkFile を false にする。now は、期限をどの時刻で見るか（省くと今）。
 */
export async function openOwnStatement(
  env: Env['Bindings'],
  resolved: Extract<ResolvedLineFriend, { status: 'ok' }>,
  statementId: string,
  options: { checkFile: boolean; now?: string },
): Promise<OwnStatement> {
  if (!resolved.lineAccountId || resolved.friend.line_account_id !== resolved.lineAccountId) return { status: 'friend_not_found' };
  const affiliate = await getAffiliateByFriendId(env.DB, resolved.friend.id, resolved.lineAccountId);
  if (!affiliate) return { status: 'not_affiliate' };
  const file = await getAffiliateStatementDownload(env.DB, {
    tenantId: resolved.tenantId, lineAccountId: resolved.lineAccountId, affiliateId: affiliate.id, statementId, now: options.now,
  });
  if (!file) return { status: 'not_found' };
  if (!env.API_KEY) return { status: 'unconfigured' };
  if (options.checkFile && !await env.IMAGES.head(file.objectKey)) return { status: 'file_missing' };
  return { status: 'ok', affiliateId: affiliate.id, file, signingKey: env.API_KEY };
}
