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
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('Slack転送に成功した報告は60秒間まとめ、502で転送に失敗した報告は抑止を残さず再送できる', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: false, delivered: false, error: 'Slack relay failed' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, delivered: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, delivered: true }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }))

    const err = new ApiError(500, '画面の読み込みに失敗しました', 'FRIEND_LOAD_FAILED')

    await expect(reportClientRuntimeError(err, 'unhandledrejection')).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // 転送失敗の後は抑止されないため、直後の同一エラーを再送できる
    await reportClientRuntimeError(err, 'unhandledrejection')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const sentBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))
    expect(sentBody).toMatchObject({
      code: 'FRIEND_LOAD_FAILED',
      path: `${window.location.origin}/friends`,
    })

    // 転送成功後は60秒間同じエラーの重複送信を抑える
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
