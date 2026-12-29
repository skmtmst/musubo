import { expect, it } from 'vitest'
import { bookingWords } from './words'

it.each([
  ['standard', '電話の予約を入れる'], ['salon', '電話の予約を入れる'], ['restaurant', '電話の予約を入れる'], ['ec', '電話の予約を入れる'],
  ['consult', '面談を入れる'], ['lesson', '会員を予約する'], ['hotel', '電話の予約を入れる'], [null, '電話の予約を入れる'],
] as const)('予約を入れるボタンの言葉（TM-V20）：%s は「%s」', (style, label) => {
  expect(bookingWords(style).create).toBe(label)
})

it('ホテルの予約画面はプラン・お部屋・施設・利用済みの言葉をそろえる', () => {
  expect(bookingWords('hotel')).toMatchObject({
    noun: '予約',
    active: '利用中',
    person: 'お客さま',
    menu: 'プラン',
    staff: 'お部屋・施設',
    completed: '利用済み',
    absent: 'ご利用なし',
    completeAction: 'ご利用にする',
    mark: 'ご利用の印',
    planned: 'ご利用予定',
    history: 'ご利用履歴',
  })
})

it('ホテル以外の6スタイルの予約画面の言葉は1文字も変わらない', () => {
  expect(bookingWords('standard')).toEqual({
    noun: '予約', active: '来店中', person: 'お客さま', menu: 'メニュー', staff: '担当',
    completed: '来店した', absent: '来なかった', completeAction: '来店した', mark: '来店の印',
    planned: '来店予定', history: '来店履歴', create: '電話の予約を入れる',
  })
  expect(bookingWords('ec')).toEqual(bookingWords('standard'))
  expect(bookingWords('restaurant')).toEqual({
    noun: '予約', active: '来店中', person: 'お客さま', menu: 'コース', staff: '担当',
    completed: '来店した', absent: '来なかった', completeAction: '来店した', mark: '来店の印',
    planned: '来店予定', history: '来店履歴', create: '電話の予約を入れる',
  })
  expect(bookingWords('salon')).toEqual({
    noun: '予約', active: '施術中', person: 'お客さま', menu: 'メニュー', staff: '担当',
    completed: '来店した', absent: '来なかった', completeAction: '来店した', mark: '来店の印',
    planned: '来店予定', history: '来店履歴', create: '電話の予約を入れる',
  })
  expect(bookingWords('consult')).toEqual({
    noun: '面談', active: '面談中', person: '相談者', menu: '面談の種類', staff: '担当',
    completed: '面談済み', absent: '欠席', completeAction: '面談済みにする', mark: '面談済みの印',
    planned: '面談の予定', history: '面談の履歴', create: '面談を入れる',
  })
  expect(bookingWords('lesson')).toEqual({
    noun: 'クラス', active: '受講中', person: '会員', menu: 'クラス', staff: '講師',
    completed: '出席', absent: '欠席', completeAction: '出席', mark: '出席の印',
    planned: 'クラスの予定', history: 'クラスの履歴', create: '会員を予約する',
  })
})
