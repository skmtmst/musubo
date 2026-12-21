import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let handlers: Record<string, (event: unknown) => void>
let show: ReturnType<typeof vi.fn>, open: ReturnType<typeof vi.fn>, focus: ReturnType<typeof vi.fn>, navigate: ReturnType<typeof vi.fn>
async function boot(mobile = false) {
  handlers = {}; show = vi.fn(); open = vi.fn(); focus = vi.fn(); navigate = vi.fn().mockResolvedValue({ focus })
  const worker = { location: { origin: 'https://app.example' }, navigator: { userAgent: mobile ? 'iPhone' : 'Desktop' }, addEventListener: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler }, skipWaiting: vi.fn(), registration: { showNotification: show }, clients: { claim: vi.fn(), matchAll: vi.fn().mockResolvedValue([{ url: 'https://app.example/chats', navigate, focus }]), openWindow: open } }
  vi.stubGlobal('self', worker)
  vi.resetModules()
  await import('../../../../public/operator-push-sw.js')
  return worker
}
async function emit(type: string, input: object) {
  let work: Promise<unknown> = Promise.resolve()
  handlers[type]({ ...input, waitUntil: (promise: Promise<unknown>) => { work = promise } })
  await work
}
beforeEach(async () => { await boot() })
afterEach(() => { vi.unstubAllGlobals() })
test('受信は通知だけを表示し、画面のキャッシュを持たない', async () => {
  await emit('push', { data: { json: () => ({ title: '新しい問い合わせ', body: '会話を開いて確認してください', url: '/chats?friend=f1' }) } })
  expect(show).toHaveBeenCalledWith('新しい問い合わせ', expect.objectContaining({ body: '会話を開いて確認してください', data: { url: '/chats?friend=f1' } }))
  expect(handlers.fetch).toBeUndefined()
})
test.each(['https://evil.example/chats', '//evil.example/chats', '/settings', '/chats/../../settings', 'javascript:alert(1)'])('不正な行き先 %s は開かない', async url => {
  await emit('notificationclick', { notification: { close: vi.fn(), data: { url } } })
  expect(open).not.toHaveBeenCalled(); expect(navigate).not.toHaveBeenCalled(); expect(focus).not.toHaveBeenCalled()
})
test('通知を閉じて既存タブで会話を開く', async () => {
  const close = vi.fn()
  await emit('notificationclick', { notification: { close, data: { url: '/chats?friend=f1' } } })
  expect(close).toHaveBeenCalledOnce(); expect(navigate).toHaveBeenCalledWith('https://app.example/chats?friend=f1'); expect(focus).toHaveBeenCalledOnce()
})
test('iPhoneは電話用の会話へ進む', async () => {
  await boot(true)
  await emit('notificationclick', { notification: { close: vi.fn(), data: { url: '/chats?friend=f1' } } })
  expect(navigate).toHaveBeenCalledWith('https://app.example/m/chats?friend=f1')
})
test('壊れた受信でも本文を漏らさず通知できる', async () => {
  await emit('push', { data: { json: () => { throw new Error('bad json') } } })
  expect(show).toHaveBeenCalledWith('新しいお知らせ', expect.objectContaining({ body: '会話を開いて確認してください' }))
})
test('タブがなければ内部画面を新しく開く', async () => {
  const worker = await boot(); worker.clients.matchAll.mockResolvedValue([])
  await emit('notificationclick', { notification: { close: vi.fn(), data: { url: '/chats?friend=f1&redirect=https://evil.example' } } })
  expect(open).toHaveBeenCalledWith('https://app.example/chats?friend=f1')
})
test('古い版を残さず更新しページの要求は横取りしない', async () => {
  const worker = await boot(); await emit('install', {}); await emit('activate', {})
  expect(worker.skipWaiting).toHaveBeenCalledOnce(); expect(worker.clients.claim).toHaveBeenCalledOnce(); expect(handlers.fetch).toBeUndefined()
})
test('受信した秘密の本文と未知のタイトルは通知に出さない', async () => {
  await emit('push', { data: { json: () => ({ title: '架空の顧客情報', body: '試験用の秘密の本文 090-0000-0000', url: '/chats' }) } })
  expect(show).toHaveBeenCalledWith('新しいお知らせ', expect.objectContaining({ body: '会話を開いて確認してください' }))
  expect(JSON.stringify(show.mock.calls)).not.toContain('試験用の秘密の本文'); expect(JSON.stringify(show.mock.calls)).not.toContain('架空の顧客情報')
})
test.each(['', 'not a url', 'about:blank', 'https://app.example/broadcasts/new'])('会話以外のタブ%sを上書きしない', async url => {
  const worker = await boot(); worker.clients.matchAll.mockResolvedValue([{ url, navigate, focus }])
  await expect(emit('notificationclick', { notification: { close: vi.fn(), data: { url: '/chats?friend=f1' } } })).resolves.toBeUndefined()
  expect(navigate).not.toHaveBeenCalled(); expect(open).toHaveBeenCalledWith('https://app.example/chats?friend=f1')
})
