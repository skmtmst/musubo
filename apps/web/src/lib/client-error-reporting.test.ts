// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, fetchApi } from './api'
import { clearClientErrorReportSuppression, reportClientRuntimeError } from './client-error-reporting'

describe('管理画面の自動エラー報告と抑止制御', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    clearClientErrorReportSuppression()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    window.history.replaceState(null, '', '/friends')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('転送失敗時は短い待ち時間を段階的に伸ばして連続100回でも送信回数を上限内に抑え、復旧後は60秒抑止へ戻る', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))

    let failRelay = true
    fetchMock.mockImplementation(async () =>
      failRelay
        ? new Response(JSON.stringify({ success: false, delivered: false, error: 'Slack relay failed' }), {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          })
        : new Response(JSON.stringify({ success: true, delivered: true }), {
            status: 202,
            headers: { 'Content-Type': 'application/json' },
          }),
    )

    const err = new ApiError(500, '画面の読み込みに失敗しました', 'FRIEND_LOAD_FAILED')

    // 1秒おきに同じエラーが100回連続しても、10秒→20秒→40秒→60秒の待ちで送信は4回以内に収まる
    for (let i = 0; i < 100; i += 1) {
      await reportClientRuntimeError(err, 'unhandledrejection').catch(() => {})
      if (i < 99) vi.advanceTimersByTime(1_000)
    }
    expect(fetchMock).toHaveBeenCalledTimes(4)

    // 通知先が復旧し、60秒の上限待ちを過ぎた次の1回は再送され、その後60秒間は重複送信しない
    failRelay = false
    vi.advanceTimersByTime(31_000)
    await reportClientRuntimeError(err, 'unhandledrejection')
    expect(fetchMock).toHaveBeenCalledTimes(5)
    const sentBody = JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body))
    expect(sentBody).toMatchObject({
      code: 'FRIEND_LOAD_FAILED',
      path: `${window.location.origin}/friends`,
    })

    vi.advanceTimersByTime(59_000)
    await reportClientRuntimeError(err, 'unhandledrejection')
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('通知先が未設定（delivered: false）のときは抑止を外さず60秒間は連続100回でも1回だけ送る', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))

    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ success: true, delivered: false }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }),
    )

    const err = new ApiError(500, '設定を読み込めませんでした', 'SETTINGS_LOAD_FAILED')
    for (let i = 0; i < 100; i += 1) {
      await reportClientRuntimeError(err, 'unhandledrejection')
      vi.advanceTimersByTime(500)
    }
    // 50秒間に100回起きても初回1回だけ送る
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 60秒経過後は再び1回だけ送れる
    vi.advanceTimersByTime(11_000)
    await reportClientRuntimeError(err, 'unhandledrejection')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('API 500応答の自動報告に HTTP メソッドとエラーコードを添えて送る', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: false,
        error: {
          code: 'TAG_SAVE_FAILED',
          message: '保存に失敗しました',
          requestId: 'req-tag-500',
          fieldErrors: [],
        },
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, delivered: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }))

    await expect(fetchApi('/api/tags', { method: 'POST', body: JSON.stringify({ name: '来店' }) })).rejects.toThrow()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    const reportCall = fetchMock.mock.calls[1]
    expect(String(reportCall?.[0])).toContain('/api/client-errors')
    const reportBody = JSON.parse(String(reportCall?.[1]?.body))
    expect(reportBody).toMatchObject({
      message: 'API 500: /api/tags',
      method: 'POST',
      code: 'TAG_SAVE_FAILED',
    })
  })
})
