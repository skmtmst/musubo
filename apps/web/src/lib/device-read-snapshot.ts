/*
 * この端末に少しの間だけ残す、画面の読み取り結果の控え（localStorage）。
 *
 * 開いた直後に前回の表示をすぐ出すためだけに使う。正本はいつもサーバーで、
 * 画面は最新を読み終えたら必ず差し替える。古い控え・壊れた控えは読まない。
 * ログアウトと認証の書き換えでは clearCommonCaches からまとめて捨てる。
 * アカウントを切り替えたら、ほかのアカウントの控えを捨てる（forgetDeviceSnapshotsExcept）。
 */

const PREFIX = 'lh:device-snapshot:'

type Stored<T> = { savedAt: number; value: T }

export type DeviceSnapshot<T> = { savedAt: number; value: T }

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

function keysWithPrefix(store: Storage, prefix: string): string[] {
  const keys: string[] = []
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index)
    if (key?.startsWith(prefix)) keys.push(key)
  }
  return keys
}

/** maxAgeMs より新しい控えだけを、残した時刻と一緒に返す。無い・古い・壊れている時は null。 */
export function readDeviceSnapshot<T>(key: string, maxAgeMs: number, now = Date.now()): DeviceSnapshot<T> | null {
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
    return { savedAt, value: parsed!.value as T }
  } catch {
    try { store.removeItem(PREFIX + key) } catch { /* 捨てられなくても次は期限で読まない */ }
    return null
  }
}

export function writeDeviceSnapshot<T>(key: string, value: T, now = Date.now()): void {
  const store = storage()
  if (!store) return
  try { store.setItem(PREFIX + key, JSON.stringify({ savedAt: now, value } satisfies Stored<T>)) } catch { forgetDeviceSnapshot(key) /* 残せない時は古い控えも捨て、次は毎回読む */ }
}

/** どの控えもこれより長くは残さない。 */
export const DEVICE_SNAPSHOT_MAX_AGE = 12 * 60 * 60 * 1000

/** 期限の切れた控え・壊れた控えを、読む画面を開かなくても捨てる。 */
export function forgetExpiredDeviceSnapshots(now = Date.now()): void {
  const store = storage()
  if (!store) return
  try { for (const key of keysWithPrefix(store, PREFIX)) readDeviceSnapshot(key.slice(PREFIX.length), DEVICE_SNAPSHOT_MAX_AGE, now) } catch { /* 捨てられなくても次は期限で読まない */ }
}

/** 画面を開いた時・戻った時・開いている間の10分ごとに、期限の切れた控えを捨てる。返り値で止める。 */
export function watchDeviceSnapshotExpiry(): () => void {
  const sweep = () => forgetExpiredDeviceSnapshots()
  sweep()
  const timer = setInterval(sweep, 10 * 60 * 1000)
  document.addEventListener('visibilitychange', sweep)
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', sweep) }
}

/** 1つの控えを捨てる。 */
export function forgetDeviceSnapshot(key: string): void {
  try { storage()?.removeItem(PREFIX + key) } catch { /* 捨てられなくても次は期限で読まない */ }
}

/** 1つのアカウントの控えを、種類・本人・条件を問わずすべて捨てる（見る権限が無いと分かった時）。 */
export function forgetAccountDeviceSnapshots(accountId: string): void {
  const store = storage()
  if (!store) return
  try {
    for (const key of keysWithPrefix(store, PREFIX)) {
      const name = key.slice(PREFIX.length)
      if (name.slice(name.indexOf(':') + 1).startsWith(`${accountId}|`)) store.removeItem(key)
    }
  } catch { /* 捨てられなくても次は期限で読まない */ }
}

/** keep のどれかで始まる控えだけ残し、ほかを捨てる（アカウントの切り替え）。 */
export function forgetDeviceSnapshotsExcept(keep: string[]): void {
  const store = storage()
  if (!store) return
  try {
    for (const key of keysWithPrefix(store, PREFIX)) {
      const name = key.slice(PREFIX.length)
      if (!keep.some((prefix) => name.startsWith(prefix))) store.removeItem(key)
    }
  } catch { /* 捨てられなくても次は期限で読まない */ }
}

/** この端末の控えをすべて捨てる。 */
export function clearDeviceReadSnapshots(): void {
  const store = storage()
  if (!store) return
  try {
    for (const key of keysWithPrefix(store, PREFIX)) store.removeItem(key)
  } catch { /* 捨てられなくても次は期限で読まない */ }
}
