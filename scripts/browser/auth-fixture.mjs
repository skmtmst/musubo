// 読み取りは共通の偽APIを直接呼び、転送用の接続切断に依存しない。
// 書き込みは本文を保った従来の転送を使い、再送しない。
// 読み取りと書き込みの偽APIは別の状態。書いた結果を再取得する試験には使わない。
export async function fulfillAuthFixture(route, mockPort) {
  const request = route.request()
  const url = new URL(request.url())
  if (request.method() === 'GET' || request.method() === 'HEAD') {
    const { mockFetch } = await import('../../apps/web/scripts/v8-guard/mock-local.mjs')
    const response = await mockFetch(request.method(), `${url.pathname}${url.search}`)
    return route.fulfill({ ...response, headers: { ...response.headers, 'access-control-allow-origin': request.headers().origin ?? 'null', 'access-control-allow-credentials': 'true' } })
  }
  return route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${mockPort}${url.pathname}${url.search}`, maxRetries: 0 }) })
}
