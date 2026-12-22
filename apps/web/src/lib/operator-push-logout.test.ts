// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest'
import { ApiError } from './api'
import { logoutAndGoToLogin } from './logout'
import { registerDevice, rememberDevice } from '@/v8/settings/push/browser'

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })
test('共有端末でAが登録しログアウトした後Bも新しい購読で登録できる', async () => {
  let current: PushSubscription | null = null, staff = 'A', count = 0
  const owners = new Map<string, string>(), unsubscribe = vi.fn(async () => { current = null; return true })
  const registration = { active: { scriptURL: `${location.origin}/operator-push-sw.js` }, pushManager: { getSubscription: vi.fn(async () => current), subscribe: vi.fn(async () => {
    const endpoint = `https://push.example/mock-${++count}`
    current = { options: { applicationServerKey: new Uint8Array([0]).buffer }, unsubscribe, toJSON: () => ({ endpoint, keys: { p256dh: 'opaque', auth: 'opaque' } }) } as unknown as PushSubscription
    return current
  }) } }
  vi.stubGlobal('Notification', { permission: 'granted' }); vi.stubGlobal('PushManager', function () {})
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: vi.fn(async () => registration), getRegistration: vi.fn(async () => registration) } })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
  const save = vi.fn(async (input: { endpoint: string }) => {
    if (owners.has(input.endpoint) && owners.get(input.endpoint) !== staff) throw new ApiError(409, '登録できません', 'subscription_unavailable')
    owners.set(input.endpoint, staff); return { success: true as const, data: { id: staff, user_agent_label: 'PC' } }
  })
  await registerDevice('AA', save, () => true); rememberDevice('A', 'A')
  await logoutAndGoToLogin(); expect(unsubscribe).toHaveBeenCalledOnce(); expect(localStorage.getItem('musubo:notification-device:A')).toBeNull()
  staff = 'B'; await expect(registerDevice('AA', save, () => true)).resolves.toEqual({ id: 'B', user_agent_label: 'PC' }); expect(owners.size).toBe(2)
})
