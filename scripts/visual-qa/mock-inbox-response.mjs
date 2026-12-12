import { accountEmailInboxMock } from './account-email-inbox-mock.mjs'
import { instagramInboxMock } from './instagram-inbox-mock.mjs'

/** 受信箱の固定応答と preflight を返し、それ以外は既存の応答へ渡す。 */
export function respondToInboxOrPreflight(method, url, res) {
  const accountEmailInbox = accountEmailInboxMock(method, url.pathname, url.searchParams)
  if (accountEmailInbox) {
    res.setHeader('Content-Type', 'application/json')
    res.writeHead(accountEmailInbox.status).end(JSON.stringify(accountEmailInbox.body))
    return true
  }

  const instagramInbox = instagramInboxMock(method, url.pathname, url.searchParams)
  if (instagramInbox) {
    res.setHeader('Content-Type', 'application/json')
    res.writeHead(instagramInbox.status).end(JSON.stringify(instagramInbox.body))
    return true
  }

  if (method === 'OPTIONS') {
    res.writeHead(204).end()
    return true
  }
  return false
}
