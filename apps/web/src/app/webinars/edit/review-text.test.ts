import { describe, expect, test } from 'vitest'
import {
  reviewActionSummaryText,
  reviewMonitoringText,
} from '@/v8/webinar-edit/review-summary'
import type { WebinarPublishValidation } from '@/lib/api'

/*
 * R93: 設定サマリーの文言は値に連動する。固定文に戻すと赤くなる。
 */
function validationWith(checks: WebinarPublishValidation['checks']): WebinarPublishValidation {
  return { version: 4, checks, blockers: [], warnings: [] }
}

function passed(key: string) {
  return { key, label: `${key}の札`, status: 'passed' as const, detail: `${key}はそろっています` }
}

describe('reviewActionSummaryText', () => {
  test('検査が無ければ未取得と出す', () => {
    expect(reviewActionSummaryText(null)).toBe('—')
  })

  test('視聴後アクションの検査結果をそのまま出す', () => {
    expect(
      reviewActionSummaryText(validationWith([passed('action_dependencies')])),
    ).toBe('action_dependenciesはそろっています')
    expect(
      reviewActionSummaryText(validationWith([{ ...passed('action_dependencies'), detail: '視聴後アクションは未設定です' }])),
    ).toBe('視聴後アクションは未設定です')
  })
})

describe('reviewMonitoringText', () => {
  test('失敗がなければ問題なし、あれば件数を出す', () => {
    expect(reviewMonitoringText(0)).toBe('問題なし')
    expect(reviewMonitoringText(2)).toBe('2件の要確認')
  })
})
