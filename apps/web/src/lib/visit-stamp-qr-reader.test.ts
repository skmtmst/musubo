import { beforeEach, expect, test, vi } from 'vitest'

const fetchApi = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ fetchApi }))

beforeEach(() => { vi.resetModules(); fetchApi.mockReset() })
const load = async () => (await import('./visit-stamp-qr-reader')).enableStampQrReader

test('オンにできた店には、もう頼まない', async () => {
  fetchApi.mockResolvedValue({ success: true, data: { enabled: true } })
  const enable = await load()
  await enable('shop'); await enable('shop'); await enable('other')
  expect(fetchApi.mock.calls.map(([path, init]) => [path, init.method, JSON.parse(init.body).accountId])).toEqual([
    ['/api/visit-stamps/qr-reader', 'POST', 'shop'], ['/api/visit-stamps/qr-reader', 'POST', 'other'],
  ])
})
test('LINE側でオンにできない時と、つながらない時は、止めずに次の機会に頼む', async () => {
  fetchApi.mockResolvedValueOnce({ success: true, data: { enabled: false } }).mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ success: true, data: { enabled: true } })
  const enable = await load()
  for (let i = 0; i < 4; i++) await expect(enable('shop')).resolves.toBeUndefined()
  expect(fetchApi).toHaveBeenCalledTimes(3)
})
