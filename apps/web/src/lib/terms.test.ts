import { describe, expect, it } from 'vitest'
import { bookingHost, styleStaffShort, styleTerm } from './terms'
import { choiceLabel, questionsFor, recommendedValue } from '@/v8/onboarding/model'
import { STYLE_CONFIG } from '@/v8/style-dashboard/config'

describe('共通辞書を質問と説明の両方に使う', () => {
  it('面談・教室・ホテルでは受ける側と予約する人の言葉をそろえる', () => {
    for (const style of ['consult', 'lesson', 'hotel'] as const) {
      const approval = questionsFor(style).find((q) => q.key === 'approval')!
      expect(approval.choices[1].label).toContain(bookingHost(style))
      expect(approval.choices[1].note).toContain(bookingHost(style))
      expect(approval.description).toContain(styleTerm(style, 'V12').split('（')[0])
    }
    const hotelApproval = questionsFor('hotel').find((q) => q.key === 'approval')!
    expect(recommendedValue(hotelApproval, 'hotel')).toBe('require_approval')
    expect(choiceLabel(hotelApproval, hotelApproval.choices[1], 'hotel')).toBe('フロントが承認してから確定する（おすすめ）')
    const hotelPayment = questionsFor('hotel').find((q) => q.key === 'payment')!
    expect(hotelPayment.choices[0].label).toBe('フロントで払う')
  })

  it('ホテルの縦列・絞り込み・分析タブはお部屋・施設、狭い表見出しは場所を使い、他6スタイルは不変', () => {
    expect(styleTerm('hotel', 'V08')).toBe('お部屋・施設')
    expect(styleTerm('hotel', 'V10')).toBe('お部屋・施設／お部屋・施設')
    expect(styleTerm('hotel', 'V29')).toBe('お部屋・施設')
    expect(styleTerm('hotel', 'V15')).toBe('利用中')
    expect(styleTerm('hotel', 'V16')).toBe('利用済み')
    expect(styleStaffShort('hotel')).toBe('場所')
    expect(STYLE_CONFIG.hotel.views[0].label).toBe('盤（時間×お部屋・施設）')
    expect(STYLE_CONFIG.hotel.staffNoun).toBe('お部屋・施設')

    expect(styleTerm('salon', 'V08')).toBe('担当')
    expect(styleTerm('salon', 'V10')).toBe('担当／担当者')
    expect(styleTerm('salon', 'V16')).toBe('来店済み')
    expect(styleTerm('salon', 'V29')).toBe('担当者')
    expect(styleStaffShort('salon')).toBe('担当')
    expect(STYLE_CONFIG.salon.views[0].label).toBe('盤（時間×担当）')
    expect(STYLE_CONFIG.restaurant.views[0].label).toBe('盤（時間×卓）')
    expect(STYLE_CONFIG.consult.views[0].label).toBe('盤（時間×担当）')
    expect(STYLE_CONFIG.lesson.views[0].label).toBe('盤（時間×講師）')
  })
})
