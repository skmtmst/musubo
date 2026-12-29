import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/transport/request', () => ({ fetchApi: vi.fn() }))
const { freeOverFloor, lineNet, priceFloor, uberEatsNet } = await import('./line-delivery')

const rule = { feeMode: 'fixed' as const, fee: 500, costLimit: 900, uberEatsPercent: 35, uberEatsMarkup: 30, ratePercent: 2 }
const menu = (price: number, linePrice: number) => ({ id: String(price), name: '', category: '', price, linePrice, alcohol: false, shown: true })
/** お店の手元に残る額。式を使い回さず、注文のお金の動きから数える。 */
const line = (items: number, cost: number, fee: number) => items + fee - (items + fee) * 0.036 - items * 0.02 - cost
const eats = (items: number) => items * 1.3 * (1 - 0.385)

describe('1品ごとの値段の最低', () => {
  it.each([['fixed', 500], ['included', 0], ['customer', 900]] as const)('%s：1品だけの注文でも Uber Eats より減らず、10円下げると減る', (feeMode, fee) => {
    for (const price of [500, 1000, 1600, 1800]) {
      const floor = priceFloor(price, { ...rule, feeMode })
      expect(line(floor, 900, fee)).toBeGreaterThanOrEqual(eats(price) - 0.001)
      expect(line(floor - 10, 900, fee)).toBeLessThan(eats(price))
    }
  })
  it('最低を守った料理なら、組み合わせても近い所でも Uber Eats より減らない', () => {
    const prices = [500, 1000, 1800]
    const items = prices.reduce((sum, price) => sum + priceFloor(price, rule), 0)
    expect(line(items, 900, 500)).toBeGreaterThan(eats(3300))
    expect(line(priceFloor(1000, rule), 690, 500)).toBeGreaterThan(eats(1000))
  })
  it('配達料が0円になる額でも、Uber Eats より減らない', () => {
    const menus = [menu(1000, 1290), menu(1800, 1970)]
    const from = freeOverFloor(menus, rule)
    for (const item of menus) { const count = from / item.linePrice; expect(line(from, 900, 0)).toBeGreaterThanOrEqual(eats(item.price * count) - 0.001) }
  })
  it('画面に出す手元の額', () => {
    expect(priceFloor(1800, rule)).toBe(1970)
    expect(uberEatsNet(1800, rule)).toBe(1439)
    expect(lineNet(1970, rule)).toBe(1441)
  })
})
