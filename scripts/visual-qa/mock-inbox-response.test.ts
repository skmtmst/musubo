import { afterEach, describe, expect, it, vi } from 'vitest'
import { respondToInboxOrPreflight } from './mock-inbox-response.mjs'

function response() {
  const result = { setHeader: vi.fn(), writeHead: vi.fn(), end: vi.fn() }
  result.writeHead.mockReturnValue(result)
  return result
}
afterEach(() => vi.unstubAllEnvs())
describe('受信箱の撮影用HTTP応答', () => {
  it.each([
    ['VISUAL_QA_ACCOUNT_EMAIL', 'connected', '/api/account-email/store/connection', 200],
    ['VISUAL_QA_ACCOUNT_EMAIL', 'error', '/api/account-email/store/connection', 503],
    ['VISUAL_QA_INSTAGRAM_INBOX', 'ready', '/api/instagram/inbox-status', 200],
    ['VISUAL_QA_INSTAGRAM_INBOX', 'error', '/api/instagram/inbox-status', 503],
  ])('%s の %s は固定応答と状態番号を保つ', (flag, mode, path, status) => {
    vi.stubEnv(flag, mode)
    const res = response()
    expect(respondToInboxOrPreflight('GET', new URL(path, 'http://localhost'), res)).toBe(true)
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/json')
    expect(res.writeHead).toHaveBeenCalledWith(status)
    expect(JSON.parse(res.end.mock.calls[0][0]).success).toBe(status === 200)
  })
  it('preflightは204で本文を返さず、通常の別経路は既存の処理へ渡す', () => {
    const res = response()
    expect(respondToInboxOrPreflight('OPTIONS', new URL('http://localhost/api/chats'), res)).toBe(true)
    expect(res.writeHead).toHaveBeenCalledWith(204)
    expect(res.end).toHaveBeenCalledWith()
    const untouched = response()
    expect(respondToInboxOrPreflight('GET', new URL('http://localhost/api/chats'), untouched)).toBe(false)
    expect(untouched.writeHead).not.toHaveBeenCalled()
  })
})
