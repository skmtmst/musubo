import { expect, it } from 'vitest'
import { bookedPriceLabel, bookedRequestPriceLabel } from './detail-model'

it.each([
  ['inquiry', 0, 'お問い合わせ'], ['free', 0, '無料'], ['fixed', 8400, '¥8,400'],
  ['inquiry', 1200, '¥1,200'], ['free', 1200, '¥1,200'], ['fixed', 0, '¥0'],
] as const)('予約料金の%s・%s円は表示だけを整え、料金確定後の金額を隠さない', (mode, price, label) => {
  const booking = { price_at_booking: price, menu_snapshot_json: JSON.stringify({ price_mode: mode, base_price: 99999 }) }
  const before = { ...booking }
  expect(bookedRequestPriceLabel(booking)).toBe(label)
  expect(bookedPriceLabel(price, mode)).toBe(label)
  expect(booking).toEqual(before)
})
it.each([undefined, null, '', '{broken', 'null', '[]', 'false', '{"price_mode":123}'])('古い予約や壊れた写し（%s）でも数値を推測せず金額表示を保つ', snapshot => {
  expect(bookedRequestPriceLabel({ price_at_booking: 0, menu_snapshot_json: snapshot })).toBe('¥0')
  expect(bookedRequestPriceLabel({ price_at_booking: 8400, menu_snapshot_json: snapshot })).toBe('¥8,400')
})
it('詳細の税込表示は金額だけに付け、問い合わせと無料には付けない', () => {
  expect(bookedPriceLabel(8400, 'fixed', true)).toBe('¥8,400（税込）')
  expect(bookedPriceLabel(0, 'inquiry', true)).toBe('お問い合わせ')
  expect(bookedPriceLabel(0, 'free', true)).toBe('無料')
})
