import { describe, expect, it } from 'vitest'
import { bookingHost, styleTerm } from './terms'
import { questionsFor } from '@/v8/onboarding/model'

describe('共通辞書を質問と説明の両方に使う', () => {
  it('面談・教室では受ける側と予約する人の言葉をそろえる', () => {
    for (const style of ['consult', 'lesson'] as const) {
      const approval = questionsFor(style).find((q) => q.key === 'approval')!
      expect(approval.choices[1].label).toContain(bookingHost(style))
      expect(approval.choices[1].note).toContain(bookingHost(style))
      expect(approval.description).toContain(styleTerm(style, 'V12').split('（')[0])
    }
  })
})
