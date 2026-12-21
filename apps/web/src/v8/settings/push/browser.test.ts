// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest'
import { browserAvailability, registerDevice } from './browser'
const permission = vi.fn(), register = vi.fn(), subscribe = vi.fn(), getSubscription = vi.fn(), unsubscribe = vi.fn()
function setup() {
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: permission.mockResolvedValue('granted') })
  vi.stubGlobal('PushManager', function () {})
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: register.mockResolvedValue({ active: {}, pushManager: { subscribe, getSubscription } }) } })
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Desktop' })
  getSubscription.mockResolvedValue(null)
  subscribe.mockResolvedValue({ toJSON: () => ({ endpoint: 'https://push.example/sub', keys: { p256dh: 'opaque', auth: 'opaque' } }), unsubscribe })
  unsubscribe.mockResolvedValue(true)
}
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })
test('鍵なしでは許可も登録も始めない', async () => {
  setup()
  await expect(registerDevice(null, vi.fn(), () => true)).rejects.toThrow('この環境ではまだ使えません')
  expect(permission).not.toHaveBeenCalled(); expect(register).not.toHaveBeenCalled()
})
test('iPhone未追加は3手順の案内用の状態を返す', () => {
  setup(); Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'iPhone' })
  expect(browserAvailability()).toBe('ios-install')
})
test('通知拒否では再び許可を求めない', async () => {
  setup(); vi.stubGlobal('Notification', { permission: 'denied', requestPermission: permission })
  await expect(registerDevice('opaque', vi.fn(), () => true)).rejects.toThrow('ブラウザの設定')
  expect(permission).not.toHaveBeenCalled()
})
test('登録失敗時は新しく作った端末購読を解除する', async () => {
  setup(); getSubscription.mockResolvedValue(null)
  await expect(registerDevice('AA', vi.fn().mockRejectedValue(new Error('network')), () => true)).rejects.toThrow('network')
  expect(unsubscribe).toHaveBeenCalledOnce()
})
test('途中で権限が失われたら端末を登録しない', async () => {
  setup(); const save = vi.fn(), allowed = vi.fn().mockReturnValueOnce(true).mockReturnValue(false)
  await expect(registerDevice('AA', save, allowed)).rejects.toThrow()
  expect(save).not.toHaveBeenCalled()
})
test('Androidはホーム画面追加を求めず対応ブラウザで登録できる', () => {
  setup(); Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Android Chrome' })
  expect(browserAvailability()).toBe('ready')
})
test('ホーム画面のiPhoneなら通知を許可できる', () => {
  setup(); Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'iPhone' }); Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
  expect(browserAvailability()).toBe('ready'); Object.defineProperty(navigator, 'standalone', { configurable: true, value: false })
})
test('既存の購読を再利用し、登録失敗でも既存端末を壊さない', async () => {
  setup(); const existing = { toJSON: () => ({ endpoint: 'https://push.example/sub', keys: { p256dh: 'opaque', auth: 'opaque' } }), unsubscribe }
  getSubscription.mockResolvedValue(existing)
  await expect(registerDevice('opaque', vi.fn().mockRejectedValue(new Error('network')), () => true)).rejects.toThrow('network')
  expect(subscribe).not.toHaveBeenCalled(); expect(unsubscribe).not.toHaveBeenCalled()
})
