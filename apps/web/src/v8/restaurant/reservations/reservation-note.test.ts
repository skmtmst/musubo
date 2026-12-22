import { describe, expect, it } from 'vitest'
import { reservationMemo, reservationNoteWithMemo } from './reservation-note'

describe('予約メモとウォークインの印', () => {
  it.each([
    [null, ''], ['', ''], ['窓側希望', '窓側希望'], ['ウォークイン', ''], ['ウォークイン（予約なしの来店）', ''], ['ウォークイン：ベビーカーあり', 'ベビーカーあり'],
  ])('%s は本文だけを見せる', (note, memo) => { expect(reservationMemo(note)).toBe(memo) })
  it('本文を直してもウォークインの印を残し、空なら印だけに戻す', () => {
    expect(reservationNoteWithMemo('ウォークイン：前の本文', '窓側')).toBe('ウォークイン：窓側')
    expect(reservationNoteWithMemo('ウォークイン：前の本文', ' ')).toBe('ウォークイン')
    expect(reservationNoteWithMemo('前の本文', '')).toBeNull()
    expect(reservationNoteWithMemo(null, '窓側')).toBe('窓側')
  })
})
