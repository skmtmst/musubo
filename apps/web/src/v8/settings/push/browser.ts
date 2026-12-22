import { ApiError } from '@/lib/api'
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
  const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/')
  const applicationServerKey = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0))
  let subscription = await registration.pushManager.getSubscription(), created = false
  const renew = async () => {
    if (subscription) await subscription.unsubscribe()
    subscription = null
    ensureAllowed(allowed)
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
    created = true
  }
  try {
    const previousKey = subscription?.options?.applicationServerKey
    if (!subscription || !previousKey || new Uint8Array(previousKey).length !== applicationServerKey.length || new Uint8Array(previousKey).some((byte, index) => byte !== applicationServerKey[index])) await renew()
    for (let attempt = 0; attempt < 2; attempt++) {
      ensureAllowed(allowed)
      const data = subscription!.toJSON()
      if (!data.endpoint || !data.keys?.p256dh || !data.keys.auth) throw new Error('通知を登録できませんでした。画面を読み込み直して、もう一度「この端末で受け取る」を押してください。')
      const label = /iPhone|iPad|iPod/.test(navigator.userAgent) ? 'iPhone・iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'PC のブラウザ'
      try {
        const result = await save({ endpoint: data.endpoint, keys: { p256dh: data.keys.p256dh, auth: data.keys.auth }, label }, crypto.randomUUID())
        if (!result.success || !result.data?.id) throw new Error('端末を登録できませんでした。')
        return result.data
      } catch (error) {
        if (attempt !== 0 || !(error instanceof ApiError) || error.status !== 409 || error.code !== 'subscription_unavailable') throw error
        await renew()
      }
    }
    throw new Error('端末を登録できませんでした。')
  } catch (error) {
    if (created && subscription) await subscription.unsubscribe().catch(() => false)
    throw error
  }
}

export { currentDevice, rememberDevice, releaseBrowserDevice } from '@/lib/operator-push-device'
