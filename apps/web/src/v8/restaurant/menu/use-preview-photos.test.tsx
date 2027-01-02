// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fetchApiBlob = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ fetchApiBlob }))
import { usePreviewPhotos } from './use-preview-photos'

const photo = (mediaId: string, x = 50) => ({ mediaId, x, y: 50 })
beforeEach(() => {
  vi.stubGlobal('createImageBitmap', vi.fn(async (blob: unknown) => {
    if (!(blob instanceof Blob)) throw new Error('not a blob')
    return { width: 1800, height: 900, close: vi.fn() }
  }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn() } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,AAAA')
  fetchApiBlob.mockImplementation(async (path: string) => {
    if (path.includes('broken')) throw new Error('404')
    return new Blob(['x'], { type: 'image/png' })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); fetchApiBlob.mockReset() })

it('写真を画像データにして渡し、読めない物は数で知らせる。位置を変えても読み直さない', async () => {
  const view = renderHook(({ photos }) => usePreviewPhotos('account', photos), { initialProps: { photos: [photo('a'), photo('broken')] } })
  await waitFor(() => expect(view.result.current).toEqual({ photos: [{ id: 'a', url: 'data:image/jpeg;base64,AAAA', x: 50, y: 50 }], failed: 1 }))
  expect(fetchApiBlob).toHaveBeenCalledWith('/api/media/a/content?accountId=account', undefined, { quiet: true })
  view.rerender({ photos: [photo('a', 10)] })
  expect(view.result.current).toMatchObject({ photos: [{ id: 'a', x: 10 }], failed: 0 })
  expect(fetchApiBlob).toHaveBeenCalledTimes(2)
})
