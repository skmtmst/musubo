import { expect, it } from 'vitest'
import { bookingWords } from './words'

it.each([
  ['standard', '電話の予約を入れる'], ['salon', '電話の予約を入れる'], ['restaurant', '電話の予約を入れる'], ['ec', '電話の予約を入れる'],
  ['consult', '面談を入れる'], ['lesson', '会員を予約する'], ['hotel', '電話の予約を入れる'], [null, '電話の予約を入れる'],
] as const)('予約を入れるボタンの言葉（TM-V20）：%s は「%s」', (style, label) => {
  expect(bookingWords(style).create).toBe(label)
})

it('ホテルの予約画面はプラン・フロント・ご利用の言葉をそろえる', () => {
  expect(bookingWords('hotel')).toMatchObject({
    noun: '予約',
    active: 'ご利用中',
    person: 'お客さま',
    menu: 'プラン',
    staff: 'フロント',
    completed: 'ご利用済み',
    absent: 'ご利用なし',
    completeAction: 'ご利用にする',
    mark: 'ご利用の印',
    planned: 'ご利用予定',
    history: 'ご利用履歴',
  })
})
