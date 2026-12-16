/*
 * 件数の分かる一覧で、2ページ目以降を並列に取得して待ち時間を短縮する。
 *
 * 1回目の応答で全体の件数（total）が判明するため、残りのページはまとめて取得できる。
 *
 * - 並び順はページの順（offset の昇順）に保って返す
 * - 1ページ目の後に `stillWanted` が false なら残りを取得せず null を返す
 *   （アカウント切替後に旧アカウントの行を集め続けないため）
 */
export async function fetchAllPages<T>(
  fetchPage: (offset: number) => Promise<{ requests: T[]; total: number }>,
  pageSize: number,
  stillWanted: () => boolean,
): Promise<T[] | null> {
  if (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize <= 0) {
    throw new RangeError('pageSize must be a positive integer')
  }
  const first = await fetchPage(0)
  if (!stillWanted()) return null
  if (!first || !Array.isArray(first.requests)) {
    throw new Error('一覧の形式を確認できませんでした')
  }
  if (typeof first.total !== 'number' || !Number.isFinite(first.total) || first.total < 0) {
    throw new Error('件数を確認できませんでした')
  }
  const collected = [...first.requests]
  if (first.requests.length === 0 || collected.length >= first.total) return collected
  const offsets: number[] = []
  for (let offset = first.requests.length; offset < first.total; offset += pageSize) offsets.push(offset)
  const rest = await Promise.all(offsets.map((offset) => fetchPage(offset)))
  if (!stillWanted()) return null
  for (const page of rest) {
    if (!page || !Array.isArray(page.requests)) {
      throw new Error('一覧の形式を確認できませんでした')
    }
    collected.push(...page.requests)
  }
  return collected
}
