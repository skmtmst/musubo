// 旧ブラウザ下書きの移行に使う読み込み・削除処理。
const PREFIX = 'lh:v8-draft:'

export const BROWSER_DRAFT_WORDS = {
  unsaved: '保存していない変更があります',
  saved: (ago: string) => `入力をこのブラウザに一時保存済み・${ago}`,
  restoreTitle: (ago: string) => `保存していない入力が残っています（${ago}）。`,
  restore: '前の入力を戻す',
} as const

type Stored<T> = { savedAt: number; value: T }

export function browserDraftKey(parts: Array<string | null | undefined>): string {
  return PREFIX + parts.map((part) => part || '-').join(':')
}

export function readBrowserDraft<T>(key: string): Stored<T> | null {
  try {
    const raw = globalThis.localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Stored<T>> | null
    if (
      !parsed
      || typeof parsed !== 'object'
      || Array.isArray(parsed)
      || typeof parsed.savedAt !== 'number'
      || !Number.isFinite(parsed.savedAt)
      || parsed.savedAt <= 0
      || !('value' in parsed)
    ) return null
    return { savedAt: parsed.savedAt, value: parsed.value as T }
  } catch {
    return null
  }
}

export function removeBrowserDraft(key: string): void {
  try {
    globalThis.localStorage.removeItem(key)
  } catch {
    /* 消せなくても画面は続ける */
  }
}
