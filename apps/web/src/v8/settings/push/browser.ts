import { operatorPushApi } from '@/lib/api/helpers/gap2'

export type Availability = 'ready' | 'unsupported' | 'ios-install' | 'denied'
export function browserAvailability(): Availability {
  if (typeof window === 'undefined') return 'unsupported'
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone || window.matchMedia?.('(display-mode: standalone)').matches
  if (ios && !standalone) return 'ios-install'
  if (!window.isSecureContext || !('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported'
  return Notification.permission === 'denied' ? 'denied' : 'ready'
}

function ensureAllowed(allowed: () => boolean) {
  if (!allowed()) throw new Error('操作できなくなりました。ログインと権限を確認してください。')
}
function activated(registration: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
  if (registration.active) return Promise.resolve(registration)
  const worker = registration.installing || registration.waiting
  if (!worker) return Promise.reject(new Error('通知の準備ができませんでした。もう一度お試しください。'))
  return new Promise((resolve, reject) => {
    const finish = () => { clearTimeout(timer); worker.removeEventListener('statechange', changed) }
    const changed = () => {
      if (worker.state === 'activated') { finish(); resolve(registration) }
      if (worker.state === 'redundant') { finish(); reject(new Error('通知の準備ができませんでした。もう一度お試しください。')) }
    }
    const timer = setTimeout(() => { finish(); reject(new Error('通知の準備に時間がかかっています。もう一度お試しください。')) }, 15000)
    worker.addEventListener('statechange', changed); changed()
  })
}

export async function registerDevice(publicKey: string | null, save = operatorPushApi.subscribe, allowed: () => boolean = () => false) {
  if (!publicKey) throw new Error('この環境ではまだ使えません。')
  ensureAllowed(allowed)
  const availability = browserAvailability()
  if (availability !== 'ready') throw new Error(availability === 'denied' ? 'ブラウザの設定で通知を許可してください。' : 'このブラウザでは受け取れません。')
  // Keep permission in the click gesture, especially for iPhone home screen apps.
  const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('ブラウザの設定で通知を許可してください。')
  ensureAllowed(allowed)
  const registration = await activated(await navigator.serviceWorker.register('/operator-push-sw.js', { scope: '/', updateViaCache: 'none' }))
  ensureAllowed(allowed)
  let subscription = await registration.pushManager.getSubscription()
  const created = !subscription
  try {
    if (!subscription) {
      const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/')
      const applicationServerKey = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0))
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    }
    ensureAllowed(allowed)
    const data = subscription.toJSON()
    if (!data.endpoint || !data.keys?.p256dh || !data.keys.auth) throw new Error('端末の情報を取得できませんでした。')
    const label = /iPhone|iPad|iPod/.test(navigator.userAgent) ? 'iPhone・iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'PC のブラウザ'
    const result = await save({ endpoint: data.endpoint, keys: { p256dh: data.keys.p256dh, auth: data.keys.auth }, label }, crypto.randomUUID())
    if (!result.success || !result.data?.id) throw new Error('端末を登録できませんでした。')
    return result.data
  } catch (error) {
    if (created && subscription) await subscription.unsubscribe().catch(() => false)
    throw error
  }
}

const storageKey = (staffId: string) => `musubo:notification-device:${staffId}`
export function currentDevice(staffId: string): string | null {
  try { return localStorage.getItem(storageKey(staffId)) } catch { return null }
}
export function rememberDevice(staffId: string, id: string | null) {
  try { if (id) localStorage.setItem(storageKey(staffId), id); else localStorage.removeItem(storageKey(staffId)) } catch { /* Server revocation remains authoritative. */ }
}
export async function releaseBrowserDevice() {
  const registration = await navigator.serviceWorker?.getRegistration('/operator-push-sw.js')
  const subscription = await registration?.pushManager.getSubscription()
  await subscription?.unsubscribe()
}
