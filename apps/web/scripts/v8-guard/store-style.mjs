/*
 * 見張りが開く画面に合う「店のスタイル」を、そのページの中だけで用意する。
 * 管理画面はスタイルに合わない画面を開くと「このスタイルでは使えません」を出す（components/shared/style-gate.tsx）。
 * 偽APIの店は標準なので、飲食店・EC の画面を開いているページでは `/api/dashboard/style` の読みだけをその画面のスタイルにして返す。
 * 偽APIの共有の状態は書き換えない（後に続く見張りの店は、それぞれの見張りが決めたスタイルのまま）。
 */

/** 開いている URL に要る店のスタイル。要らなければ null。統括から使う店舗追加・規約・組織と古い入口は対象外。 */
export function guardStoreStyleForRoute(route) {
  let path
  try { path = new URL(route, 'http://guard.invalid').pathname } catch { return null }
  // 末尾の「/」と下の階層も、管理画面の門と同じく同じ画面として扱う。
  const under = base => path === base || path.startsWith(`${base}/`)
  if (under('/settings/booking-media') || under('/settings/delivery')) return 'restaurant'
  if (under('/ec-commerce')) return 'ec'
  const segment = /^\/restaurant-test\/([^/]+)/.exec(path)?.[1]
  return segment && !['stores', 'terms', 'organization'].includes(segment) ? 'restaurant' : null
}

/** 店のスタイルの読み（GET /api/dashboard/style）の答えを、開いている画面に合うスタイルにする。対象外ならそのまま返す。 */
export function answerWithGuardStoreStyle(pageUrl, method, path, body) {
  const style = guardStoreStyleForRoute(pageUrl)
  if (!style || method !== 'GET' || new URL(path, 'http://guard.invalid').pathname !== '/api/dashboard/style') return body
  try {
    const json = JSON.parse(body)
    if (!json?.success || !json.data) return body
    return JSON.stringify({ ...json, data: { ...json.data, style, styleSelected: true } })
  } catch { return body }
}

/** 本物の偽APIサーバーへつなぐページ用。開いている画面に合わせて、店のスタイルの読みだけを差し替える。 */
export async function prepareGuardStoreStyle(page) {
  await page.route(url => url.pathname === '/api/dashboard/style', async apiRoute => {
    const request = apiRoute.request()
    if (request.method() !== 'GET' || !guardStoreStyleForRoute(page.url())) return apiRoute.fallback()
    const response = await apiRoute.fetch()
    const url = new URL(request.url())
    await apiRoute.fulfill({ response, body: answerWithGuardStoreStyle(page.url(), 'GET', `${url.pathname}${url.search}`, await response.text()) })
  })
}
