import { expect, it } from 'vitest'
import { inTemplateSection } from './template-section.js'
it('カルーセルはメッセージのフォルダ件数へ混ぜず、質問と動画は保つ', () => {
  const row = { message_type: 'carousel', message_content: '[]', draft_message_content: null, question_json: null } as Parameters<typeof inTemplateSection>[0]
  expect(inTemplateSection(row, 'message')).toBe(false)
  expect(inTemplateSection({ ...row, message_type: 'text' }, 'message')).toBe(true)
  expect(inTemplateSection({ ...row, message_type: 'text', question_json: JSON.stringify({ text: '質問', choices: [{ label: 'はい', behavior: 'none' }] }) }, 'question')).toBe(true)
  expect(inTemplateSection({ ...row, message_type: 'imagemap', message_content: '{"video":{}}' }, 'rich_video')).toBe(true)
})
