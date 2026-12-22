import { describe, expect, it } from 'vitest'
import { reservationMemo } from './reservation-note'

describe('予約メモとウォークインの印', () => {
  it.each([
    [null, ''], ['', ''], ['窓側希望', '窓側希望'], ['ウォークイン', ''], ['ウォークイン（予約なしの来店）', ''], ['ウォークイン：ベビーカーあり', 'ベビーカーあり'],
    ['ウォークイン（予約なしの来店）：窓側', '窓側'], ['ウォークインで2名追加の可能性', 'ウォークインで2名追加の可能性'],
  ])('%s は本文だけを見せる', (note, memo) => { expect(reservationMemo(note)).toBe(memo) })
})
