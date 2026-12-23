/**
 * 使用先を画面へ返す直前に、見せてよい項目だけを残す。
 *
 * ほかのアカウントの使用先や、詳細を確かめられない使用先（state が
 * 'unavailable'）は「どの種類で使われているか」と件数だけを伝える。
 * 名前・リンク・ID・参照のしかたなど、相手を特定できる項目はすべて null にし、
 * 時刻はこちらが確かめた時刻にそろえる。使用先を返す口はすべてここを通す。
 */
const KEPT_WHEN_UNAVAILABLE = new Set(['kind', 'refKind', 'state', 'scannedAt', 'replaceable', 'blocker', 'reason']);

export function publicReference<T extends { state: string }>(row: T, checkedAt: string): T {
  if (row.state === 'available') return row;
  const masked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) masked[key] = KEPT_WHEN_UNAVAILABLE.has(key) ? value : null;
  if ('scannedAt' in masked) masked.scannedAt = checkedAt;
  return masked as T;
}

export function publicReferences<T extends { state: string }>(rows: readonly T[], checkedAt: string): T[] {
  return rows.map(row => publicReference(row, checkedAt));
}

/** 伏せたあとでも残してよい項目（試験で全項目を確かめるために公開する）。 */
export const PUBLIC_REFERENCE_KEPT_KEYS: ReadonlySet<string> = KEPT_WHEN_UNAVAILABLE;
