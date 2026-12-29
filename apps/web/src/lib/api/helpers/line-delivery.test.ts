import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/transport/request', () => ({ fetchApi: vi.fn() }))
const { freeOverFloor, keepTarget, lineNet, orderFees, orderProfit, priceFloor } = await import('./line-delivery')

const rule = { feeMode: 'fixed' as const, fee: 500, costLimit: 900, keepPercent: 80, ratePercent: 2 }
const menu = (price: number, linePrice: number) => ({ id: String(price), name: '', category: '', price, linePrice, alcohol: false, shown: true, soldOut: false, options: [] })
/** お店の手元に残る額。式を使い回さず、注文のお金の動きから数える。 */
const line = (items: number, cost: number, fee: number) => items + fee - (items + fee) * 0.036 - items * 0.02 - cost

describe('1品ごとの値段の最低', () => {
  it.each([['fixed', 500], ['included', 0], ['customer', 900]] as const)('%s：1品だけの注文でも純利益の目標に届き、10円下げると足りない', (feeMode, fee) => {
    for (const price of [500, 1000, 1600, 1800]) {
      const floor = priceFloor(price, { ...rule, feeMode })
      expect(line(floor, 900, fee)).toBeGreaterThanOrEqual(price * 0.8 - 0.001)
      expect(line(floor - 10, 900, fee)).toBeLessThan(price * 0.8)
    }
  })
  it('最低を守った料理なら、組み合わせても近い所でも目標を下回らない', () => {
    const items = [500, 1000, 1800].reduce((sum, price) => sum + priceFloor(price, rule), 0)
    expect(line(items, 900, 500)).toBeGreaterThan(3300 * 0.8)
    expect(line(priceFloor(1000, rule), 690, 500)).toBeGreaterThan(800)
  })
  it('配達料が0円になる額でも、目標を下回らない', () => {
    const menus = [menu(1000, 1290), menu(1800, 1970)]
    const from = freeOverFloor(menus, rule)
    for (const item of menus) expect(line(from, 900, 0)).toBeGreaterThanOrEqual(item.price * from / item.linePrice * 0.8 - 0.001)
  })
  it('画面に出す手元の額', () => {
    expect(priceFloor(1800, rule)).toBe(1970)
    expect(keepTarget(1800, rule)).toBe(1440)
    expect(lineNet(1970, rule)).toBe(1441)
  })
})

it('総売上から手数料を引くと純利益になり、入ったお金と出たお金の差と合う', () => {
  const order = { id: '1', orderNumber: 'LINE-1', at: '2026-12-29T18:32:00+09:00', summary: '', items: 3600, customerFee: 500, courierCost: 820, cardFee: 147, musuboFee: 72 }
  expect(orderFees(order)).toBe(539)
  expect(orderProfit(order)).toBe(3061)
  expect(orderProfit(order)).toBe(3600 + 500 - 820 - 147 - 72)
})
