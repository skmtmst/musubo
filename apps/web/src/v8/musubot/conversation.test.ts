import { describe, expect, it } from 'vitest'
import type { Answer } from './answers/answer-types'
import { addMessages, answerMessages, inquiryFrom } from './conversation'

const answer: Answer = { kind: 'question', item: { id: 'a', feature: '一斉配信', question: '予約したい', alternatives: [], answer: '日時を選びます。', labels: [] } }

describe('会話の記録', () => {
  it('次の言葉が来たら、前の選ぶ物は消える', () => {
    const first = addMessages([], answerMessages(answer, [], null))
    expect(first.some((message) => message.options)).toBe(true)
    const next = addMessages(first, [{ from: 'user', text: '別のこと' }])
    expect(next.some((message) => message.options)).toBe(false)
    expect(new Set(next.map((message) => message.id)).size).toBe(next.length)
  })

  it('問い合わせには、開いていた画面・聞いたこと・見せた答えの題だけを書く', () => {
    const log = addMessages([], [{ from: 'bot', text: 'なにかお困りですか？' }, { from: 'user', text: '時間を決めて送りたい' }, { from: 'bot', answer }, { from: 'user', text: 'まだ解決しない' }])
    expect(inquiryFrom('一斉配信', log)).toEqual({
      subject: '時間を決めて送りたい',
      body: '開いていた画面：一斉配信\n聞いたこと：時間を決めて送りたい\n出た答え：予約したい（解決せず）',
    })
  })

  it('解決した話は書かず、件名は最後に聞いたことにする', () => {
    const log = addMessages([], [{ from: 'user', text: '予約したい' }, { from: 'bot', answer }, { from: 'user', text: '解決した' }, { from: 'user', text: '写真を送りたい' }, { from: 'user', text: '動画を送りたい' }])
    expect(inquiryFrom('一斉配信', log)).toEqual({
      subject: '動画を送りたい',
      body: '開いていた画面：一斉配信\n聞いたこと：写真を送りたい\n聞いたこと：動画を送りたい',
    })
  })

  it('長すぎる質問は、問い合わせの件名と本文の上限に収める', () => {
    const { subject, body } = inquiryFrom('友だち', addMessages([], Array.from({ length: 40 }, () => ({ from: 'user' as const, text: 'あ'.repeat(200) }))))
    expect(subject).toHaveLength(100)
    expect(body.length).toBeLessThanOrEqual(4000)
  })
})
