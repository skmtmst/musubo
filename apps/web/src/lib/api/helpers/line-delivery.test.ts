import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/transport/request', () => ({ fetchApi: vi.fn() }))
const { breakEven, termsFor } = await import('./line-delivery')

const rule = { feeMode: 'fixed' as const, fee: 500, freeOver: 5000, minimumAmount: 1500, beatUberEats: true, uberEatsPercent: 35, ratePercent: 2 }
/** お店が払う手数料の合計。 */
const line = (items: number, cost: number, fee: number) => cost - fee + (items + fee) * 0.036 + items * 0.02

describe('Uber Eats の方が安い注文は受けない', () => {
  it.each([[690, 500], [900, 500], [900, 0], [1200, 500], [1940, 0]])('配達料%i円・お客さま%i円：境目の上では LINE の手数料が高くならない', (cost, fee) => {
    const at = breakEven(cost, fee, rule)
    expect(line(at, cost, fee)).toBeLessThanOrEqual(at * 0.385 + 0.001)
    expect(line(at - 20, cost, fee)).toBeGreaterThan((at - 20) * 0.385)
  })
  it('近い所はお店の最低額、遠い所は自動の額になる', () => {
    expect(termsFor(900, rule)).toEqual({ fee: 500, minimum: 1500, freeFrom: null })
    expect(termsFor(1200, rule).minimum).toBe(2190)
  })
  it('遠い所は、配達料が0円になる額も上げる', () => {
    expect(termsFor(900, { ...rule, feeMode: 'free_over' }).freeFrom).toBe(5000)
    expect(termsFor(1940, { ...rule, feeMode: 'free_over' }).freeFrom).toBe(5900)
  })
  it('お客さまの配達料は、Uber の額をこえない', () => { expect(termsFor(400, rule).fee).toBe(400) })
  it('Uber Eats の率が低くて勝てない時は、注文を受けない', () => { expect(breakEven(900, 500, { uberEatsPercent: 5, ratePercent: 2 })).toBe(Infinity) })
  it('オフの時は、お店の最低額だけ', () => { expect(termsFor(1940, { ...rule, beatUberEats: false }).minimum).toBe(1500) })
})
