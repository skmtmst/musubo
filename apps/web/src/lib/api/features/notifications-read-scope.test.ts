import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  api,
  ApiError,
  type BroadcastRetryScope,
  type BulkSnapshotScope,
  type WebhookRetryScope,
} from '../index'

const TOKEN = 'a'.repeat(64)

describe('まとめて操作4件の範囲指定と409応答の受け渡し', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('通知・ベルの markAllRead は scope を送り、409 BULK_SCOPE_CHANGED の currentCount を ApiError.data で受け取る', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          code: 'BULK_SCOPE_CHANGED',
          error: '対象が変わりました。画面を読み直してからやり直してください。',
          data: { currentCount: 4 },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const scope: BulkSnapshotScope = {
      before: '2026-10-01T10:05:00.000+09:00',
      maxRowId: 12,
      expectedCount: 2,
      token: TOKEN,
    }

    await expect(api.notifications.center.markAllRead('account-a', 'error', scope)).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'BULK_SCOPE_CHANGED',
      data: { currentCount: 4 },
    })

    const [, init] = fetchMock.mock.calls[0]!
    expect(JSON.parse(String(init?.body))).toEqual({
      lineAccountId: 'account-a',
      category: 'error',
      scope,
    })
  })

  it('Webhook の retryFailed は scope を送り、範囲未指定の呼び出しとも両立する', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            code: 'BULK_SCOPE_CHANGED',
            error: '対象が変わりました。画面を読み直してからやり直してください。',
            data: { currentCount: 5 },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: { requested: 1, succeeded: 1, failed: 0, skipped: 0, remaining: 0, needsReview: 0, excluded: 0 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )

    const scope: WebhookRetryScope = {
      since: '2026-09-01T10:05:00.000+09:00',
      before: '2026-10-01T10:05:00.000+09:00',
      maxRowId: 8,
      expectedCount: 3,
      token: TOKEN,
    }

    await expect(api.webhooks.interactions.retryFailed('account-a', scope)).rejects.toMatchObject({
      status: 409,
      code: 'BULK_SCOPE_CHANGED',
      data: { currentCount: 5 },
    })
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ scope })

    await api.webhooks.interactions.retryFailed('account-a')
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]?.body))).toEqual({})
  })

  it('一斉配信の retryFailed は確認ヘッダとともに expectedVersion と scope を送る', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: false,
          code: 'BULK_SCOPE_CHANGED',
          error: '対象が変わりました。画面を読み直してからやり直してください。',
          data: { currentCount: 7 },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const scope: BroadcastRetryScope = {
      before: '2026-10-01T10:05:00.000+09:00',
      includeStopped: false,
      expectedCount: 2,
      token: TOKEN,
    }

    await expect(api.broadcasts.retryFailed('b-1', 3, scope)).rejects.toBeInstanceOf(ApiError)
    const [, init] = fetchMock.mock.calls[0]!
    expect(new Headers(init?.headers).get('x-confirm-irreversible')).toBe('broadcast-send')
    expect(JSON.parse(String(init?.body))).toEqual({
      expectedVersion: 3,
      scope,
    })
  })
})
