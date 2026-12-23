const prefix = 'musubo:notification-device:'
export function currentDevice(staffId: string): string | null {
  try { return localStorage.getItem(prefix + staffId) } catch { return null }
}
export function rememberDevice(staffId: string, id: string | null) {
  try { if (id) localStorage.setItem(prefix + staffId, id); else localStorage.removeItem(prefix + staffId) } catch { /* Server revocation remains authoritative. */ }
}
export function clearPushDeviceIds() {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter((key): key is string => !!key && key.startsWith(prefix))
    for (const key of keys) { try { localStorage.removeItem(key) } catch { /* Continue with other device IDs. */ } }
  } catch { /* Storage may be unavailable during logout. */ }
}
export async function releaseBrowserDevice(signal?: AbortSignal) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const registration = await navigator.serviceWorker.getRegistration('/operator-push-sw.js')
  const worker = registration?.active ?? registration?.waiting ?? registration?.installing
  if (!worker || signal?.aborted) return
  try { if (new URL(worker.scriptURL).href !== new URL('/operator-push-sw.js', location.origin).href) return } catch { return }
  const subscription = await registration?.pushManager.getSubscription()
  if (!signal?.aborted) await subscription?.unsubscribe()
}
export async function clearBrowserPushOnLogout() {
  clearPushDeviceIds()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([releaseBrowserDevice(controller.signal), new Promise<void>(resolve => { timer = setTimeout(() => { controller.abort(); resolve() }, 2000) })])
  } catch { /* Browser cleanup must not prevent logout. */ }
  finally { clearTimeout(timer); controller.abort() }
}
