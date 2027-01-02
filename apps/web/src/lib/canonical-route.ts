import { entryRulePathFor } from './entry-rule-paths'

/** ブックマーク互換の入口。権限・アカウント・業種による振分けは含めない。 */
export type LegacyRoutePath = '/conversions' | '/affiliate-offers' | '/settings/features' | '/auto-replies/publish' | '/restaurant-test' | '/restaurant-test/stores' | '/ops' | '/restaurant-test/stores/new'
const affiliateTabs = new Set(['affiliates', 'offers', 'approvals', 'payment', 'points', 'report'])
const fixedTargets = new Map<string, string>([
  ['/affiliate-offers', '/affiliates'],
  ['/settings/features', '/settings'],
  ['/auto-replies/publish', '/auto-replies/edit'],
  ['/restaurant-test', '/hq'],
  ['/restaurant-test/stores', '/hq'],
  ['/restaurant-test/stores/new', '/accounts/new'],
  ['/ops', '/ops/tenants'],
])

export function legacyRouteDestination(pathname: LegacyRoutePath, search?: string): string
export function legacyRouteDestination(pathname: string, search?: string): string | null
export function legacyRouteDestination(pathname: string, search = ''): string | null {
  const target = pathname === '/conversions' ? '/affiliates' : fixedTargets.get(pathname)
  if (!target) return null
  if (pathname === '/restaurant-test/stores/new') return target
  const params = new URLSearchParams(search)
  if (pathname === '/conversions') {
    const tab = params.get('tab')
    params.set('tab', tab && affiliateTabs.has(tab) ? tab : 'points')
  }
  if (pathname === '/affiliate-offers') params.set('tab', 'offers')
  if (pathname === '/auto-replies/publish') {
    if (!params.get('id')) params.delete('id')
    params.set('step', 'priority')
  }
  const query = params.toString()
  return target + (query ? `?${query}` : '')
}

/** 前の編集の入口は、詳細（id が無ければ一覧）へ移った。 */
function inflowLinkDestination(url: URL): string | null {
  if (url.pathname !== '/inflow-links/edit') return null
  const id = url.searchParams.get('id')
  return id ? `/inflow-links/detail?id=${encodeURIComponent(id)}` : '/inflow-links'
}

/** 画面内のリンクだけを直接の行き先へそろえる。外部URLや実在する編集の道は変えない。 */
export function canonicalNavigationHref(href: string): string {
  if (!href.startsWith('/') || href.startsWith('//') || /[\\\u0000-\u0020]/.test(href)) return href
  const url = new URL(href, 'https://navigation.invalid')
  const destination = legacyRouteDestination(url.pathname, url.search) ?? entryRulePathFor(url.pathname, url.search) ?? inflowLinkDestination(url)
  return destination ? destination + url.hash : href
}

/** 題・説明書の既定を、転送先と同じ画面から引く。 */
export function canonicalScreenPath(pathname: string): string {
  return legacyRouteDestination(pathname)?.split('?')[0] ?? pathname
}
