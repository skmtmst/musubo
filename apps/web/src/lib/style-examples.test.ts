import { describe, expect, it } from 'vitest'
import { ACCOUNT_STYLES } from '@line-crm/shared'
import {
  eventExamplesForStyle,
  friendFieldNamePlaceholderForStyle,
  friendFieldOptionExamplesForStyle,
  questionTemplateExamplesForStyle,
  reminderBookingTriggerNote,
  reminderDayBeforeMessage,
  tagNamePlaceholderForStyle,
  templateFolderPlaceholderForStyle,
} from './style-examples'

describe('style-examples（業種ごとのひな形・例文）', () => {
  it('Google Meetは面談（consult）だけに使い、飲食店・サロン・教室・EC・標準には出さない', () => {
    for (const style of ACCOUNT_STYLES) {
      const body = reminderDayBeforeMessage(style)
      const note = reminderBookingTriggerNote(style)
      if (style === 'consult') {
        expect(body).toContain('Google Meet')
        expect(note).toContain('Google Meet')
      } else {
        expect(body).not.toContain('Google Meet')
        expect(note).not.toContain('Google Meet')
      }
    }
  })

  it('イベント・友だち情報欄の例文にペット・しつけ教室・Zoomが混入しない', () => {
    for (const style of ACCOUNT_STYLES) {
      const ev = eventExamplesForStyle(style)
      const combined = [
        ev.namePlaceholder,
        ev.editNamePlaceholder,
        ev.questionEmpty,
        ev.questionPlaceholder,
        ev.confirmExtraDescription,
        ev.confirmExtraPlaceholder,
        ev.reminderExtraPlaceholder,
        friendFieldNamePlaceholderForStyle(style),
        ...friendFieldOptionExamplesForStyle(style),
      ].join(' ')
      expect(combined).not.toMatch(/ペット|しつけ|愛犬|Zoom|AAA/)
    }
  })

  it('定期購入・定期便の例文はECだけに使い、飲食店・サロン・面談・教室・標準には出さない', () => {
    for (const style of ACCOUNT_STYLES) {
      const tag = tagNamePlaceholderForStyle(style)
      const folder = templateFolderPlaceholderForStyle(style)
      const q = questionTemplateExamplesForStyle(style)
      if (style === 'ec') {
        expect(tag).toContain('定期')
        expect(folder).toContain('定期')
        expect(q.textPlaceholder).toContain('定期')
      } else {
        expect(tag).not.toContain('定期')
        expect(folder).not.toContain('定期')
        expect(q.textPlaceholder).not.toContain('定期')
      }
    }
  })
})
