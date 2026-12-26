/**
 * ログインの後に戻る場所。AI のアプリから開いた2つの画面だけを覚える。
 * 任意の住所は受けない（ほかのサイトへ飛ばす踏み台にしないため）。
 */
const KEY = 'lh_login_return'
const LIFE_MS = 30 * 60_000
const ALLOWED = /^\/(?:ai-connect\?[^#]*|ai-input#[a-f0-9]{64})$/

/** AI のアプリから開く、左のメニューの無い画面。 */
export function isAiEntryPath(pathname: string | null | undefined): boolean {
  return pathname === '/ai-connect' || pathname === '/ai-input'
}

export function rememberLoginReturn(): void {
  const { pathname, search, hash } = window.location
  const path = pathname === '/ai-connect' ? pathname + search : pathname === '/ai-input' ? pathname + hash : ''
  if (!ALLOWED.test(path)) return
  try { sessionStorage.setItem(KEY, JSON.stringify({ path, at: Date.now() })) } catch { return }
}

/** 覚えた場所を1回だけ返す。 */
export function takeLoginReturn(): string | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { path?: unknown; at?: unknown } | null
    sessionStorage.removeItem(KEY)
    if (typeof saved?.path !== 'string' || typeof saved.at !== 'number' || Date.now() - saved.at > LIFE_MS) return null
    return ALLOWED.test(saved.path) ? saved.path : null
  } catch { return null }
}
