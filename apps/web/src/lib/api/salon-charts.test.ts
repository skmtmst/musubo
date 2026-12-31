import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './transport/errors'
import { salonChartsApi } from './salon-charts'

describe('salonChartsApi クライアント契約', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('一覧・詳細・注意保存・冪等作成・版付き更新・論理保管・写真送受信の経路とヘッダを正しく組み立てる', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const url = String(input)
        calls.push({ url, init })
        if (url.includes('/salon-chart-photos/') && url.includes('/content')) {
          return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          })
        }
        return Response.json({
          success: true,
          data: { ok: true },
        })
      }),
    )

    await salonChartsApi.overview('friend-1', {
      limit: 20,
      cursor: 'cur_abc',
      bookingId: 'bk-1',
      accountId: 'store-1',
    })
    expect(calls[0]?.url).toContain('/api/friends/friend-1/salon-charts?limit=20&cursor=cur_abc&bookingId=bk-1&accountId=store-1')
    expect(calls[0]?.url).not.toContain('offset=')
    expect((calls[0]?.init?.method ?? 'GET').toUpperCase()).toBe('GET')

    await salonChartsApi.get('friend-1', 'chart-1')
    expect(calls[1]?.url).toContain('/api/friends/friend-1/salon-charts/chart-1')

    await salonChartsApi.saveNote('friend-1', {
      cautionNote: 'パッチテスト必須',
      isAttention: true,
      expectedVersion: 0,
    })
    expect(calls[2]?.url).toContain('/api/friends/friend-1/salon-chart-note')
    expect(calls[2]?.init?.method).toBe('PUT')
    expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
      cautionNote: 'パッチテスト必須',
      isAttention: true,
      expectedVersion: 0,
    })

    await salonChartsApi.create(
      'friend-1',
      {
        visitDate: '2026-12-30',
        treatmentSummary: 'リタッチカラー',
        visibilityScope: 'all_staff',
        photos: [{ id: 'photo-1', caption: '仕上がり' }],
      },
      'idem-key-12345678',
    )
    expect(calls[3]?.url).toContain('/api/friends/friend-1/salon-charts')
    expect(calls[3]?.init?.method).toBe('POST')
    expect(new Headers(calls[3]?.init?.headers).get('Idempotency-Key')).toBe('idem-key-12345678')

    await salonChartsApi.update('friend-1', 'chart-1', {
      expectedVersion: 2,
      visitDate: '2026-12-30',
      treatmentSummary: 'リタッチ＋トリートメント',
    })
    expect(calls[4]?.url).toContain('/api/friends/friend-1/salon-charts/chart-1')
    expect(calls[4]?.init?.method).toBe('PUT')
    expect(JSON.parse(String(calls[4]?.init?.body)).expectedVersion).toBe(2)

    await salonChartsApi.archive('friend-1', 'chart-1', 3)
    expect(calls[5]?.url).toContain('/api/friends/friend-1/salon-charts/chart-1?expectedVersion=3')
    expect(calls[5]?.init?.method).toBe('DELETE')
    expect(JSON.parse(String(calls[5]?.init?.body))).toEqual({ expectedVersion: 3 })

    const blobInput = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' })
    await salonChartsApi.uploadPhoto('friend-1', blobInput, {
      mimeType: 'image/webp',
      filename: 'after.webp',
    })
    expect(calls[6]?.url).toContain('/api/friends/friend-1/salon-chart-photos')
    expect(calls[6]?.url).not.toContain('filename=')
    expect(new Headers(calls[6]?.init?.headers).get('X-Filename')).toBe('after.webp')
    expect(calls[6]?.init?.method).toBe('POST')
    expect(new Headers(calls[6]?.init?.headers).get('Content-Type')).toBe('image/webp')

    const downloaded = await salonChartsApi.fetchPhotoBlob('photo-1')
    expect(calls[7]?.url).toContain('/api/salon-chart-photos/photo-1/content')
    expect(downloaded.size).toBe(4)
  })

  it('版競合409応答の data.currentChart を ApiError から取り出せる', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            success: false,
            code: 'version_conflict',
            error: 'ほかの担当者が先に保存しました',
            data: {
              currentChart: { id: 'chart-1', lockVersion: 4 },
              updatedAt: '2026-12-30T15:00:00.000+09:00',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        )),
    )

    let caught: unknown
    try {
      await salonChartsApi.update('friend-1', 'chart-1', {
        expectedVersion: 1,
        visitDate: '2026-12-30',
        treatmentSummary: '競合確認',
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(ApiError)
    const apiErr = caught as ApiError
    expect(apiErr.status).toBe(409)
    expect(apiErr.code).toBe('version_conflict')
    expect(apiErr.data).toMatchObject({
      currentChart: { id: 'chart-1', lockVersion: 4 },
    })
  })
})
