import type { BulkOperationScope } from '@line-crm/shared';

/** 件数が同じでも対象が入れ替わった場合は、確認済みの範囲とみなさない。 */
export async function bulkScopeToken(keys: readonly string[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([...keys].sort()));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}

export async function bulkScopeMatches(scope: BulkOperationScope, keys: readonly string[]): Promise<boolean> {
  return scope.expectedCount === keys.length && scope.token === await bulkScopeToken(keys);
}
