// @vitest-environment happy-dom
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { FEATURE_DISABLED_EVENT } from '../transport/session'
let api: typeof import('../index').api
beforeAll(async () => {
 process.env.NEXT_PUBLIC_API_URL = 'https://worker.example.com'
 ;({ api } = await import('../index'))
})
afterEach(() => vi.unstubAllGlobals())
it.each(['friendAdd', 'autoReplies'])('別機能の補助取得が機能オフでも作成画面を切り替えない：%s', async (kind) => {
 const observe = vi.fn()
 window.addEventListener(FEATURE_DISABLED_EVENT, observe)
 vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false, error: 'disabled', code: 'FEATURE_DISABLED' }), { status: 403, headers: { 'content-type': 'application/json' } })))
 try {
  const background = kind === 'friendAdd'
   ? api.friendAddRules.list('a', 'first_time', { suppressFeatureDisabledEvent: true })
   : api.autoReplies.list({ accountId: 'a', suppressFeatureDisabledEvent: true })
  await expect(background).rejects.toBeTruthy()
  expect(observe).not.toHaveBeenCalled()
  const normal = kind === 'friendAdd' ? api.friendAddRules.list('a', 'first_time') : api.autoReplies.list({ accountId: 'a' })
  await expect(normal).rejects.toBeTruthy()
  expect(observe).toHaveBeenCalledOnce()
 } finally { window.removeEventListener(FEATURE_DISABLED_EVENT, observe) }
})
