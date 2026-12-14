import { accountEmailInboxMock } from './account-email-inbox-mock.mjs'
import { instagramInboxMock } from './instagram-inbox-mock.mjs'

/** 受信箱の撮影用応答をHTTPへ渡す。対象外は既存の経路へ進む。 */
export function writeInboxMockResponse(res, result) {
  if (!result) return false
  res.setHeader('Content-Type', 'application/json')
  res.writeHead(result.status).end(JSON.stringify(result.body))
  return true
}

/** 既存の媒体別応答を共通の書き出しに渡す。 */
export function respondToInboxOrPreflight(method, url, res) {
  if (method === 'OPTIONS') {
    res.writeHead(204).end()
    return true
  }
  return writeInboxMockResponse(res, accountEmailInboxMock(method, url.pathname, url.searchParams))
    || writeInboxMockResponse(res, instagramInboxMock(method, url.pathname, url.searchParams))
}
