import { describe, expect, it } from 'vitest'
import { findFreeLift, type Box } from './placement'

const home: Box = { left: 900, right: 980, top: 700, bottom: 780 }
const box = (top: number, bottom: number, left = 850, right = 990): Box => ({ left, right, top, bottom })

describe('むすぼんの居場所', () => {
  it('じゃまな物が無ければ、一番下にいる', () => {
    expect(findFreeLift(home, [box(740, 780, 100, 300)], { highest: 320, step: 8 })).toBe(0)
  })
  it('画面の一番下の「保存する」の上へよける', () => {
    const lift = findFreeLift(home, [box(740, 776)], { highest: 320, step: 8 })
    expect(lift).toBe(40)
  })
  it('間が狭い所には入らない', () => {
    const lift = findFreeLift(home, [box(740, 776), box(650, 690)], { highest: 320, step: 8 })
    expect(lift).toBe(136)
  })
  it('どこにも場所が無ければ null（はしへ引っこむ）', () => {
    const rows = Array.from({ length: 20 }, (_, index) => box(300 + index * 30, 326 + index * 30))
    expect(findFreeLift(home, rows, { highest: 320, step: 8 })).toBeNull()
  })
})
