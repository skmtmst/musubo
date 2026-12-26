import { describe, expect, it } from 'vitest'
import { chooseMove, type MoveSituation } from './move-choice'

const DRAWS = 500

function drawAll(change: Partial<MoveSituation>) {
  const situation: MoveSituation = {
    place: 'outside',
    wide: true,
    lively: 1,
    idleSeconds: 60,
    secondsSinceBigMove: 1000,
    recent: [],
    ...change,
  }
  return new Set(
    Array.from({ length: DRAWS }, (_, index) => chooseMove(situation, () => index / DRAWS)),
  )
}

describe('気まぐれな動きのくじ', () => {
  it('入力中は、跳ねる・転がる・笑い転げるなどの目を引く動きを選ばない', () => {
    const big = ['hop', 'spin', 'koro', 'laugh', 'zukko', 'sneeze', 'nozoki', 'niyari'] as const
    for (const place of ['inside', 'outside', 'stand'] as const) {
      const drawn = drawAll({ place, lively: 0.3 })
      for (const name of big) expect(drawn).not.toContain(name)
    }
  })

  it('大げさな動きのあとは、しばらく大げさな動きを選ばない', () => {
    expect(drawAll({ secondsSinceBigMove: 1000 })).toContain('zukko')
    const drawn = drawAll({ secondsSinceBigMove: 30 })
    expect(drawn).not.toContain('zukko')
    expect(drawn).not.toContain('laugh')
  })

  it('転がれる広さが無い時は転がらない', () => {
    expect(drawAll({ wide: true })).toContain('koro')
    expect(drawAll({ wide: false })).not.toContain('koro')
  })
})
