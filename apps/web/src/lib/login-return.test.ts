// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { rememberLoginReturn, takeLoginReturn } from './login-return'

const at = (path: string) => window.history.replaceState(null, '', path)
const ID = 'a'.repeat(64)

describe('ログインの後に戻る場所', () => {
  beforeEach(() => { sessionStorage.clear(); vi.useRealTimers() })

  it.each(['/ai-connect?client_id=x&state=s', `/ai-input#${ID}`, `/settings/connections?shopify_link=mihon.myshopify.com~1798700000~${ID}`, '/settings/connections?shopify_open=0123456789abcdef'])('%s へ1回だけ戻る', (path) => {
    at(path)
    rememberLoginReturn()
    expect(takeLoginReturn()).toBe(path)
    expect(takeLoginReturn()).toBeNull()
  })

  it.each(['/broadcasts', '/settings/connections?shopify_link=evil.example.com~1798700000~' + ID, '/settings/connections?open=mail', '/ai-connect', '/ai-input#短い', '/ai-connect/evil?x=1'])('%s は覚えない', (path) => {
    at(path)
    rememberLoginReturn()
    expect(takeLoginReturn()).toBeNull()
  })

  it.each(['https://evil.example/ai-connect?x=1', '//evil.example', '/ai-connect?x#lh_session=1'])('書き換えられた %s へは行かない', (path) => {
    sessionStorage.setItem('lh_login_return', JSON.stringify({ path, at: Date.now() }))
    expect(takeLoginReturn()).toBeNull()
  })

  it('30分を過ぎたら戻らない', () => {
    sessionStorage.setItem('lh_login_return', JSON.stringify({ path: `/ai-input#${ID}`, at: Date.now() - 31 * 60_000 }))
    expect(takeLoginReturn()).toBeNull()
  })
})
