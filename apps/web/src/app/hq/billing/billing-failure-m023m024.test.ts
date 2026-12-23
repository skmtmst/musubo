import { describe, expect, it } from 'vitest'
import { ApiError } from '@/lib/api'
import { BILLING_UNREACHABLE, billingFailureMessage } from './failure-message'

/**
 * Stripe への輸送失敗は内部文を出さず決済サービスの案内にし、
 * ポータル失敗の汎用文には再試行の言葉を足す。
 */
describe('課金の失敗表示メッセージ', () => {
  it('502（決済サービス不通）は決済サービスの案内になる', () => {
    expect(billingFailureMessage(new ApiError(502, 'API error: 502'), '支払い方法の管理画面の表示', 'forbidden-text'))
      .toBe(BILLING_UNREACHABLE)
  })

  it('403 は権限の案内になる', () => {
    expect(billingFailureMessage(new ApiError(403, 'API error: 403'), '支払い方法の管理画面の表示', 'forbidden-text'))
      .toBe('この操作の権限がありません。統括の管理者に頼んでください。')
  })

  it('通信断は再試行の言葉つきの案内になる', () => {
    const message = billingFailureMessage(new TypeError('Failed to fetch'), '支払い方法の管理画面の表示', 'forbidden-text')
    expect(message).toContain('もう一度お試しください')
    expect(message).not.toContain('API error')
  })
})
