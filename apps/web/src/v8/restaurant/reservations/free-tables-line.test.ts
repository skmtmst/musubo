import { describe, expect, it } from 'vitest'
import { freeTablesLine } from './today'

const tables = (n: number) => Array.from({ length: n }, (_, i) => ({ code: String(i + 1), max_capacity: 2 }))

describe('空いている卓の1行（12/21 健太の点検 G10）', () => {
  it('6卓までは全部書く', () => {
    expect(freeTablesLine('20:30', tables(1))).toBe('・20:30 に空いているのは 1（2名）だけ')
    expect(freeTablesLine('20:30', tables(3))).toBe('・20:30 に空いているのは 1（2名）・2（2名）・3（2名）')
  })
  it('7卓以上は数と先頭の6卓にする', () => {
    expect(freeTablesLine('20:30', tables(16))).toBe('・20:30 に空いている卓は 16卓：1・2・3・4・5・6 ほか10卓')
  })
})
