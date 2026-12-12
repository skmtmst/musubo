import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ fetchApi: vi.fn() }))
vi.mock('../transport/request', () => mocks)
import { mediaMethods } from './media'
beforeEach(() => { mocks.fetchApi.mockResolvedValue({ success: true, data: {} }); vi.stubGlobal('localStorage', { getItem: () => 'selected-store' }) })
afterEach(() => vi.unstubAllGlobals())
it('sends the selected store for binary image uploads used by inbox, stamps and shared uploaders', async () => {
  await mediaMethods.uploads.image(new File(['image'], 'image.png', { type: 'image/png' }))
  expect(mocks.fetchApi).toHaveBeenCalledWith('/api/images', expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Line-Account-Id': 'selected-store' } }))
})
it('captures the selected store before reading the file so a later switch cannot retarget the upload', async () => {
  const file = new File(['image'], 'image.png', { type: 'image/png' })
  vi.spyOn(file, 'arrayBuffer').mockImplementation(async () => {
    vi.stubGlobal('localStorage', { getItem: () => 'other-store' })
    return new ArrayBuffer(1)
  })
  await mediaMethods.uploads.image(file)
  expect(mocks.fetchApi.mock.calls[0][1].headers['X-Line-Account-Id']).toBe('selected-store')
})
it('keeps single-store server inference available when selection storage is unavailable', async () => {
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('storage blocked') } })
  await mediaMethods.uploads.image(new File(['image'], 'image.png', { type: 'image/png' }))
  expect(mocks.fetchApi.mock.calls[0][1].headers).not.toHaveProperty('X-Line-Account-Id')
})
