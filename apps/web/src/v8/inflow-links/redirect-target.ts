import type { EntryRoute } from '@line-crm/shared'
import { referralUrl } from './qr-dialog'
import { routeSlug } from './route-form'

type Route = Pick<EntryRoute, 'id' | 'refCode' | 'urlSlug' | 'redirectUrl'>

/** 元の末尾を先に見る。集計の鍵はほかの経路の今の末尾と重ならない。 */
export function routeByRef<T extends Route>(ref: string, routes: readonly T[]): T | undefined {
  if (!ref) return undefined
  return routes.find((item) => item.refCode === ref) ?? routes.find((item) => routeSlug(item) === ref)
}

/** クーポンを渡す経路は、転送先があってもお客さまを送らない（サーバーと同じ条件）。 */
export const givesCoupon = (route: Pick<EntryRoute, 'couponEnabled' | 'couponAssetId'>): boolean => Boolean(route.couponEnabled && route.couponAssetId)

/** 友だち追加URLなら末尾を返す。ほかのページのURLは null。 */
function refOf(url: string): string | null {
  try {
    const here = new URL(referralUrl('x'), 'http://localhost')
    const target = new URL(url, here)
    const slug = target.origin === here.origin ? /^\/r\/([^/]+)\/?$/.exec(target.pathname)?.[1] : undefined
    return slug ? decodeURIComponent(slug) : null
  } catch {
    return null
  }
}

export type RedirectTarget<T extends Route> =
  | { kind: 'route'; route: T }
  | { kind: 'unknown-route' }
  | { kind: 'page'; url: string }

/** 保存されている転送先が、どの経路（またはどのページ）か。 */
export function redirectTarget<T extends Route>(url: string | null, routes: readonly T[]): RedirectTarget<T> | null {
  if (!url?.trim()) return null
  const ref = refOf(url.trim())
  if (ref === null) return { kind: 'page', url: url.trim() }
  const route = routeByRef(ref, routes)
  return route ? { kind: 'route', route } : { kind: 'unknown-route' }
}

/** 送り先の先をたどり、送り元か一度通った経路へ戻るか。停止中の経路も、再開すると輪になるので数える。 */
export function redirectsInCircle(fromId: string, candidate: Route, routes: readonly Route[]): boolean {
  const passed = new Set([fromId])
  let current: Route | undefined = candidate
  while (current) {
    if (passed.has(current.id)) return true
    passed.add(current.id)
    const next: RedirectTarget<Route> | null = redirectTarget(current.redirectUrl, routes)
    current = next?.kind === 'route' ? next.route : undefined
  }
  return false
}
