// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { loadPreviewImage } from './preview-image'
afterEach(() => vi.unstubAllGlobals())
it('公開画像を認証なしで読み、見本へ渡せる画像データにする', async () => {
  const fetch = vi.fn(async () => new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })))
  vi.stubGlobal('fetch', fetch)
  expect(await loadPreviewImage('https://example.invalid/image.png')).toBe('data:image/png;base64,AQID')
  expect(fetch).toHaveBeenCalledWith('https://example.invalid/image.png', { credentials: 'omit', referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal) })
})
it('安全でないURLは要求せず、画像以外・大きい画像・取得失敗は省略する', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  expect(await loadPreviewImage('javascript:alert(1)')).toBeNull()
  expect(await loadPreviewImage('http://example.invalid/image.png')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  fetch.mockResolvedValueOnce(new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }))
  expect(await loadPreviewImage('https://example.invalid/media/unsupported')).toBeNull()
  fetch.mockResolvedValueOnce(new Response('', { headers: { 'content-length': String(6 * 1024 * 1024) } }))
  expect(await loadPreviewImage('https://example.invalid/large.png')).toBeNull()
  fetch.mockRejectedValueOnce(new Error('unavailable'))
  expect(await loadPreviewImage('https://example.invalid/missing.png')).toBeNull()
})
