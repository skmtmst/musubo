/* Push only: never intercept requests or cache customer data. */
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

function destination(value, mobile = false) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return null
  try {
    const url = new URL(value, self.location.origin)
    if (url.origin !== self.location.origin || !['/chats', '/m/chats'].includes(url.pathname)) return null
    if (mobile) url.pathname = '/m/chats'
    const friend = url.searchParams.get('friend')
    url.search = ''; url.hash = ''
    if (friend) url.searchParams.set('friend', friend)
    return url
  } catch { return null }
}

self.addEventListener('push', event => {
  let payload = {}
  try { payload = event.data?.json() || {} } catch { /* Generic notification is safe. */ }
  const known = ['通知のテスト', '担当の会話に返事が来ました', '新しい問い合わせ']
  const title = known.includes(payload.title) || /^夜の間に\d{1,6}件のお知らせ$/.test(payload.title) ? payload.title : '新しいお知らせ'
  const url = destination(payload.url)
  event.waitUntil(self.registration.showNotification(title, {
    body: '会話を開いて確認してください', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
    data: { url: url ? url.pathname + url.search : '/chats' },
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const mobile = /iPhone|iPad|iPod|Android/.test(self.navigator.userAgent)
    const url = destination(event.notification.data?.url, mobile)
    if (!url) return
    const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const tab of tabs) {
      try {
        const current = new URL(tab.url)
        if (current.origin !== self.location.origin || !['/chats', '/m/chats'].includes(current.pathname)) continue
        const target = destination(event.notification.data?.url, mobile || current.pathname.startsWith('/m'))
        const navigated = await tab.navigate(target.href)
        if (navigated) { await navigated.focus(); return }
      } catch { /* A closed tab must not lose the notification destination. */ }
    }
    await self.clients.openWindow(url.href)
  })())
})
