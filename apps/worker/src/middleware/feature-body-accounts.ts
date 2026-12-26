import type { Context } from 'hono';
import type { Env } from '../worker-env.js';

export const ACCOUNT_KEYS = ['account_id', 'accountId', 'line_account_id', 'lineAccountId'] as const;

export async function bodyAccountIds(c: Context<Env>): Promise<string[]> {
  if (!c.req.header('content-type')?.toLowerCase().includes('application/json')) return [];
  try {
    const body = await c.req.raw.clone().json() as Record<string, unknown>;
    for (const key of ACCOUNT_KEYS) {
      const value = body[key];
      if (typeof value === 'string' && value.trim()) return [value.trim()];
    }
    if (c.req.path.startsWith('/api/visit-stamps/cards')) {
      const nested = [
        body.accountIds,
        (body.card as Record<string, unknown> | null)?.accountIds,
        (body.next as Record<string, unknown> | null)?.accountIds,
      ]
        .flatMap((values) => (Array.isArray(values) ? values : []))
        .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
        .map((value) => value.trim());
      if (nested.length > 0) return [...new Set(nested)];
    }
    for (const key of ['accountIds', 'lineAccountIds'] as const) {
      const values = body[key];
      if (Array.isArray(values)) {
        return [...new Set(values.filter(
          (value): value is string => typeof value === 'string' && Boolean(value.trim()),
        ).map((value) => value.trim()))];
      }
    }
  } catch {
    // 入力契約のエラーは route handler に任せる。
  }
  return [];
}

/** 単一アカウント指定の別名をすべて集める。 */
export async function bodySingleAccountIds(c: Context<Env>): Promise<string[]> {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return [];
  try {
    const body = await c.req.raw.clone().json() as Record<string, unknown>;
    return [...ACCOUNT_KEYS.flatMap((key) => typeof body?.[key] === 'string' && (body[key] as string).trim() ? [(body[key] as string).trim()] : []), ...(['accountIds', 'lineAccountIds'] as const).flatMap(key => Array.isArray(body?.[key]) ? (body[key] as unknown[]).filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).map(value => value.trim()) : [])];
  } catch { return []; }
}
