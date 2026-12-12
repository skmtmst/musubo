/** 同じ店の指定に複数の名前が使われても、食い違いや空文字は許可しない。 */
export function parseInboxAccountQuery(query: (key: string) => string | undefined):
  { ok: true; accountId: string | undefined } | { ok: false } {
  const supplied = ['account_id', 'accountId', 'lineAccountId', 'line_account_id']
    .map(key => query(key)).filter((value): value is string => value !== undefined);
  if (supplied.some(value => !value.trim()) || new Set(supplied.map(value => value.trim())).size > 1) return { ok: false };
  return { ok: true, accountId: supplied[0]?.trim() };
}
