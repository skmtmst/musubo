import { describe, expect, it } from 'vitest'
import { flexSummary } from './flex-summary'
import { contentExcerpt } from './broadcast-summary'
import { stepListTitle } from '@/v8/scenario-detail/scenario-step-audience'
import { stepRowTitle } from '@/v8/scenario-detail/detail-model'
import { firstReminderStepMessage } from '@/components/reminders/reminder-labels'
import type { ReminderDraftSettings } from '@line-crm/shared'

const card = { type: 'bubble', body: { type: 'box', contents: [{ type: 'text', text: '冬のおすすめ' }, { type: 'text', text: 'あたたかいメニューです。' }] }, footer: { type: 'box', contents: [1, 2].map(n => ({ type: 'button', action: { type: 'uri', label: `予約${n}`, uri: 'https://example.test/private' } })) } }
const saved = JSON.stringify(card)

describe('Flex の読める要約', () => {
  it('カードの題・本文・ボタン数を読み、URLや動作の内部値は出さない', () => {
    expect(flexSummary(saved)).toBe('カード：冬のおすすめ・あたたかいメニューです。・ボタン2つ')
    expect(flexSummary(saved)).not.toContain('https:')
    expect(saved).toBe(JSON.stringify(card))
  })
  it('LINEの包み・flexJson・カルーセルを読める', () => {
    expect(flexSummary(JSON.stringify({ type: 'flex', altText: '通知', contents: card }))).toBe(flexSummary(saved))
    expect(flexSummary(JSON.stringify({ flexJson: saved }))).toBe(flexSummary(saved))
    expect(flexSummary(JSON.stringify({ type: 'carousel', contents: [card, card] }))).toContain('カード2枚：')
    expect(flexSummary(JSON.stringify({ type: 'carousel', contents: [card, card] }))).toContain('ボタン4つ')
  })
  it('画像だけ・リッチテキスト・壊れた値・nullでもJSONを露出せず落ちない', () => {
    expect(flexSummary(JSON.stringify({ type: 'bubble', hero: { type: 'image', url: 'https://example.test/x' } }))).toBe('カード：画像1枚')
    expect(flexSummary(JSON.stringify({ type: 'bubble', body: { type: 'text', contents: [{ type: 'span', text: '題' }, { type: 'span', text: 'です' }] } }))).toBe('カード：題です')
    for (const invalid of ['{broken', 'null', '[]', '{"foo":"secret"}']) expect(flexSummary(invalid)).toBe('カード（内容を読み取れません）')
  })
  it('長文でもボタン数を残す', () => {
    const long = { ...card, body: { type: 'box', contents: [{ type: 'text', text: '題'.repeat(150) }, { type: 'text', text: '文'.repeat(150) }] } }
    const summary = flexSummary(JSON.stringify(long), 60)
    expect(summary.length).toBeLessThanOrEqual(60)
    expect(summary).toContain('ボタン2つ')
    expect(summary).toContain('…')
  })
  it('シナリオの直接入力・テンプレート参照と配信の要約をそろえる', () => {
    const step = { messageType: 'flex', messageContent: saved }
    expect(stepListTitle(step, null)).toBe(flexSummary(saved))
    expect(stepRowTitle(step, '冬のカード')).toBe(`${flexSummary(saved)}（テンプレート「冬のカード」）`)
    expect(contentExcerpt('flex', saved, 120)).toBe(flexSummary(saved))
    expect(stepListTitle({ messageType: 'text', messageContent: '1行目\n2行目' }, null)).toBe('1行目')
  })
  it('リマインダの配信予定もFlexを要約し、テキストの改行と保存内容を保つ', () => {
    const settings = { steps: [{ stableStepId: 'a', messageType: 'flex', messageContent: saved }, { stableStepId: 'b', messageType: 'text', messageContent: '1行目\n2行目' }] } as ReminderDraftSettings
    expect(firstReminderStepMessage(settings)).toBe(flexSummary(saved, 160))
    expect(firstReminderStepMessage(settings, 'b')).toBe('1行目\n2行目')
    expect(settings.steps[0].messageContent).toBe(saved)
  })
})

it('装飾付き本文が優先され、包みのaltTextも失わない', () => {
  const rich = { type: 'bubble', body: { type: 'text', text: '', contents: [{ type: 'span', text: '装飾付き本文' }] } }
  expect(flexSummary(JSON.stringify(rich))).toBe('カード：装飾付き本文')
  expect(flexSummary(JSON.stringify({ altText: '通知の説明', flexJson: JSON.stringify({ type: 'flex', contents: { type: 'bubble' } }) }))).toBe('カード：通知の説明')
  expect(flexSummary(JSON.stringify({ flexJson: card }))).toBe(flexSummary(saved))
})
it('壊れたカルーセルと小さな上限でも安全に要約する', () => {
  for (const contents of [[], {}, [null], [{ type: 'text', text: 'カードではない' }]]) expect(flexSummary(JSON.stringify({ type: 'carousel', contents }))).toBe('カード（内容を読み取れません）')
  for (const limit of [0, 1, 2, 10, 30]) {
    const result = flexSummary(JSON.stringify({ type: 'bubble', body: { type: 'text', text: '😀'.repeat(100) } }), limit)
    expect(result.length).toBeLessThanOrEqual(limit)
    expect(result).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  }
  expect(flexSummary(saved, Number.NaN)).toBe(flexSummary(saved))
  expect(contentExcerpt('imagemap', '{}')).toBe('リッチメッセージ')
  expect(contentExcerpt('silent', '{}')).toBe('返信しない')
})
