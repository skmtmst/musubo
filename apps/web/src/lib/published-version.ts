/** 公開中の管理画面の版（/version.json）を読む。画面は直接 fetch しない。 */

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/i

/** git の SHA の形のときだけ小文字で返す。'unknown'・'local' などは null。 */
export const commitOf = (value: unknown): string | null =>
  typeof value === 'string' && COMMIT_PATTERN.test(value) ? value.toLowerCase() : null

/** 公開中の /version.json の git_commit。取れない・形が違うときは null（＝何も出さない）。 */
export async function fetchPublishedCommit(): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store', credentials: 'same-origin' })
    if (!res.ok) return null
    const body = (await res.json()) as { git_commit?: unknown } | null
    return commitOf(body?.git_commit)
  } catch {
    return null
  }
}
