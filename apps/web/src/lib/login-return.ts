/**
 * ログインの後に戻る場所。AI のアプリから開いた2つの画面と、Shopify から来た「連携」だけを覚える。
 * 任意の住所は受けない（ほかのサイトへ飛ばす踏み台にしないため）。
 */
const KEY = 'lh_login_return'
const LIFE_MS = 30 * 60_000
const ALLOWED = /^\/(?:ai-connect\?[^#]*|ai-input#[a-f0-9]{64}|settings\/connections\?shopify_link=[a-z0-9][a-z0-9-]{0,80}\.myshopify\.com~\d{10}~[a-f0-9]{64}|settings\/connections\?shopify_open=[a-f0-9]{16})$/

/** Shopify の中の musubo の画面が出した、お店の証明。形の違う物は使わない。 */
export function shopifyLinkOf(search: string): string | null {
  const link = new URLSearchParams(search).get('shopify_link') ?? ''
  return ALLOWED.test(`/settings/connections?shopify_link=${link}`) ? link : null
}

/** Shopify の中の画面で連携済みの時に付く、アカウントの印。 */
export function shopifyOpenOf(search: string): string | null {
  const mark = new URLSearchParams(search).get('shopify_open') ?? ''
  return ALLOWED.test(`/settings/connections?shopify_open=${mark}`) ? mark : null
}
/** 印に合うアカウントを探す。番号をアドレスに出さないために、同じ計算をして照らし合わせる。 */
export async function accountOfMark(mark: string, ids: string[]): Promise<string | null> {
  for (const id of ids) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`musubo-account:${id}`)))
    if (Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('') === mark) return id
  }
  return null
}

/** AI のアプリから開く、左のメニューの無い画面。 */
export function isAiEntryPath(pathname: string | null | undefined): boolean {
  return pathname === '/ai-connect' || pathname === '/ai-input'
}

export function rememberLoginReturn(): void {
  const { pathname, search, hash } = window.location
  const link = pathname === '/settings/connections' ? shopifyLinkOf(search) : null
  const mark = pathname === '/settings/connections' ? shopifyOpenOf(search) : null
  const path = mark ? `${pathname}?shopify_open=${mark}` : link ? `${pathname}?shopify_link=${link}` : pathname === '/ai-connect' ? pathname + search : pathname === '/ai-input' ? pathname + hash : ''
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
