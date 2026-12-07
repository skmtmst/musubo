// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '../index'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('photoSafetyPreview', () => {
  it('認証情報と no-store を付けて審査用画像を Blob で取得する', async () => {
    const controller = new AbortController()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    )
    const blob = await api.nenMembers.photoSafetyPreview('photo/1', 'acc 1', 5, { signal: controller.signal })
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.size).toBe(4)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0]!
    expect(String(url)).toContain('/api/nen-members/photos/photo%2F1/safety/preview?accountId=acc%201&revision=5')
    expect(init?.credentials).toBe('include')
    expect(init?.cache).toBe('no-store')
    expect(init?.signal).toBe(controller.signal)
  })

  it('409 を ApiError として返す', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, code: 'PHOTO_SAFETY_PENDING', error: '写真の安全性を確認中です' }), {
        status: 409, headers: { 'Content-Type': 'application/json' },
      }),
    )
    const caught = await api.nenMembers.photoSafetyPreview('photo-1', 'acc-1', 2).catch(error => error)
    expect(caught).toBeInstanceOf(ApiError)
    expect(caught).toMatchObject({ status: 409, code: 'PHOTO_SAFETY_PENDING' })
  })
})
