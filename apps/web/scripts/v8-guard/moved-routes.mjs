/** 置き場所が変わった画面の「今のURL → 前のURL」。統合先との比較だけで使う。 */
export const PREVIOUS_ROUTES = Object.freeze({
  '/inflow-links/common/rules': '/friend-add-settings',
  '/inflow-links/common/publish': '/friend-add-settings/publish',
  '/inflow-links/common/runs': '/friend-add-settings/runs',
  '/inflow-links/common/runs/detail': '/friend-add-settings/runs/detail',
})

/** 問い合わせと#の部分はそのまま引き継ぐ。表に無い画面は null。 */
export function previousRouteFor(route) {
  const [, path, rest] = /^([^?#]*)(.*)$/s.exec(route)
  return Object.hasOwn(PREVIOUS_ROUTES, path) ? PREVIOUS_ROUTES[path] + rest : null
}

/** 統合先に今のURLがまだ無い（404）時だけ前のURLを返す。ほかの失敗は測定失敗のまま扱う。 */
export function previousRouteWhenMissing(route, httpStatus) {
  return httpStatus === 404 ? previousRouteFor(route) : null
}
