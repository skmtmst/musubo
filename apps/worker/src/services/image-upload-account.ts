import type { Context } from 'hono';
import type { Env } from '../worker-env.js';
import { getVisibleLineAccountScope } from './account-access.js';

/** Resolve the same upload destination for feature checks and R2 ownership. */
export async function imageUploadAccount(c: Context<Env>): Promise<{ accountId: string | null; accountMismatch: boolean }> {
  const query = c.req.query('account_id')?.trim();
  const header = c.req.header('X-Line-Account-Id')?.trim();
  if (query && header && query !== header) return { accountId: null, accountMismatch: true };
  const explicit = query || header;
  if (explicit) return { accountId: explicit, accountMismatch: false };
  const staff = c.get('staff');
  const scope = await getVisibleLineAccountScope(c.env.DB, staff);
  const accountId = staff?.assignedLineAccountId || (scope.ids.length === 1 ? scope.ids[0]! : null);
  return { accountId, accountMismatch: false };
}
