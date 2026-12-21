// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { entryRoutesMethods } from '../features/entry-routes'
import { formsMethods } from '../features/forms'
import { mileageMethods } from '../features/mileage'
import { fetchApiBlob } from './download'
const auth = vi.hoisted(() => ({ bearer: false }))
vi.mock('../../admin-session', () => ({ adminSessionHeaders: () => auth.bearer ? { Authorization: 'Bearer test' } : {} }))
beforeEach(() => {
  auth.bearer = false
  localStorage.setItem('lh_csrf', 'cookie-csrf')
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => new Response('file', { status: new Headers(init.headers).get('X-CSRF-Token') === 'cookie-csrf' || init.method === 'GET' ? 200 : 403 })))
})
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })
test.each([
  ['QR PDF', () => entryRoutesMethods.entryRoutes.qrPdf('r')],
  ['QR image', () => entryRoutesMethods.entryRoutes.qrImage('r', 'png', 'medium')],
  ['form export', () => formsMethods.forms.exportResponses('f', 'a')],
  ['mileage CSV', () => mileageMethods.mileage.exportCsv('a', 'balances', '集計')],
] as const)('Cookieだけでも%sを保存できる', async (_name, run) => {
  expect((await run()).size).toBe(4)
  expect(new Headers(vi.mocked(fetch).mock.calls[0]![1]!.headers).get('X-CSRF-Token')).toBe('cookie-csrf')
})
test('GETにはCSRFを付けない', async () => {
  await fetchApiBlob('/api/file')
  expect(new Headers(vi.mocked(fetch).mock.calls[0]![1]!.headers).has('X-CSRF-Token')).toBe(false)
})

test('小文字メソッドでもCSRFを付ける', async () => {
  await fetchApiBlob('/api/file', { method: 'post' })
  expect(vi.mocked(fetch).mock.calls[0]![1]!.method).toBe('POST')
})
test('トークンが空なら無効なヘッダを作らない', async () => {
  localStorage.removeItem('lh_csrf')
  await expect(fetchApiBlob('/api/file', { method: 'POST' })).rejects.toThrow()
  expect(new Headers(vi.mocked(fetch).mock.calls[0]![1]!.headers).has('X-CSRF-Token')).toBe(false)
})
test('Bearer補完とCSRFを両方保持する', async () => {
  auth.bearer = true
  await entryRoutesMethods.entryRoutes.qrPdf('r')
  const headers = new Headers(vi.mocked(fetch).mock.calls[0]![1]!.headers)
  expect(headers.get('Authorization')).toBe('Bearer test')
  expect(headers.get('X-CSRF-Token')).toBe('cookie-csrf')
})
