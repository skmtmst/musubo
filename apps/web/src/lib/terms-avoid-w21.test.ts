import { describe, expect, it } from 'vitest'
import { termsAvoid } from './terms'

const w21 = termsAvoid.find(rule => rule.id === 'W21')!.avoid

describe('言葉の見張り W21：ボタンの「変える」', () => {
  it('属性に矢印の関数があるボタンの「変える」を止める', () => {
    expect(w21.test('<Button variant="secondary" onClick={() => setOpen(true)}>変える</Button>')).toBe(true)
    expect(w21.test('<button type="button" onClick={() => save({ id: row.id })}>表示を変える</button>')).toBe(true)
    expect(w21.test('<Button onClick={() => save({ data: { id: 1 } })}>変える</Button>')).toBe(true)
  })

  it('「変更する」と書いたボタンは止めない', () => {
    expect(w21.test('<Button variant="secondary" onClick={() => setOpen(true)}>変更する</Button>')).toBe(false)
    expect(w21.test('<Button href="/restaurant-test/tables">座席・卓管理で変更する →</Button>')).toBe(false)
  })

  it('リンクの形のボタンで文の終わりが「変える」のものを止める', () => {
    expect(w21.test('<Button variant="text" size="inline" href="/restaurant-test/tables">座席・卓管理で変える →</Button>')).toBe(true)
  })
})
