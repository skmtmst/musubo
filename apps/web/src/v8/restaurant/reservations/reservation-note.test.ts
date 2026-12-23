import { describe, expect, it } from 'vitest'
import { reservationRemark } from './reservation-note'

describe('予約に付いた文とウォークインの印', () => {
  it.each([[null], [''], ['ウォークイン'], ['ウォークイン（予約なしの来店）']])('%s は出さない', (note) => { expect(reservationRemark('manual', note)).toBeNull() })
  it.each([
    ['窓側希望', '窓側希望'], ['ウォークイン：ベビーカーあり', 'ベビーカーあり'], ['ウォークイン（予約なしの来店）：窓側', '窓側'], ['ウォークインで2名追加の可能性', 'ウォークインで2名追加の可能性'],
  ])('%s は本文だけを見せる', (note, text) => { expect(reservationRemark('manual', note)).toEqual({ label: '備考', text }) })
  it('LINE の予約はお客さまのご要望として見せる', () => { expect(reservationRemark('line', '誕生日です')).toEqual({ label: 'ご要望', text: '誕生日です' }) })
})
