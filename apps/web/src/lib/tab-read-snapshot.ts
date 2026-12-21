/*
 * 画面を開き直しても同じタブの中で使い回す、小さな読み取り結果の控え（sessionStorage）。
 *
 * 控えは表示を速くするためだけに使う。正本はいつもサーバーで、
 * 古くなった控えは読まない・壊れた控えは捨てる。
 * ログアウトと認証の書き換えでは clearCommonCaches からまとめて捨てる。
 */

const PREFIX = 'lh:snapshot:'

type Stored<T> = { savedAt: number; value: T }

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage } catch { return null }
}

/** maxAgeMs より新しい控えだけを返す。無い・古い・壊れている時は null。 */
export function readTabSnapshot<T>(key: string, maxAgeMs: number, now = Date.now()): T | null {
  const store = storage()
  if (!store || maxAgeMs <= 0) return null
  try {
    const raw = store.getItem(PREFIX + key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Stored<T>> | null
    const savedAt = parsed?.savedAt
    if (typeof savedAt !== 'number' || !Number.isFinite(savedAt) || savedAt > now || now - savedAt >= maxAgeMs || !('value' in parsed!)) {
      store.removeItem(PREFIX + key)
      return null
    }
    return parsed!.value as T
  } catch {
    try { store.removeItem(PREFIX + key) } catch { /* 捨てられなくても次は期限で読まない */ }
    return null
  }
}

export function writeTabSnapshot<T>(key: string, value: T, now = Date.now()): void {
  const store = storage()
  if (!store) return
  try { store.setItem(PREFIX + key, JSON.stringify({ savedAt: now, value } satisfies Stored<T>)) } catch { /* 保存できない端末では毎回読む */ }
}

export function forgetTabSnapshot(key: string): void {
  try { storage()?.removeItem(PREFIX + key) } catch { /* 捨てられなくても次は期限で読まない */ }
}

/** このタブの控えをすべて捨てる。 */
export function clearTabReadSnapshots(): void {
  const store = storage()
  if (!store) return
  try {
    const keys: string[] = []
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index)
      if (key?.startsWith(PREFIX)) keys.push(key)
    }
    for (const key of keys) store.removeItem(key)
  } catch { /* 捨てられなくても次は期限で読まない */ }
}
