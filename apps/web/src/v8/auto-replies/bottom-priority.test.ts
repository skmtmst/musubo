import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const list = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', () => ({ api: { autoReplies: { list } } }))
import { bottomPriority, forgetBottomPriority, readBottomPriority } from './bottom-priority'
import { inEvaluationOrder } from './order'

const rule = (id: string, priority: number, extra = {}) => ({ id, priority, createdAt: `2026-12-0${id.length}`, lineAccountId: 'shop' as string | null, respondToAll: false, ...extra })
beforeEach(() => list.mockReset())
afterEach(() => forgetBottomPriority('key'))

it('新しいルールは、同じ値のルールや「すべてのメッセージ」のルールがあっても、お店の並びのいちばん下に入る', () => {
  const rules = [rule('a', 0), rule('bb', 0, { respondToAll: true }), rule('ccc', 3), rule('dddd', 2)]
  const added = rule('new', bottomPriority(rules))
  expect(inEvaluationOrder([...rules, added]).map(item => item.id)).toEqual(['a', 'bb', 'dddd', 'ccc', 'new'])
})

it('ルールが無い店は0、上限を超える値は作らない', () => {
  expect(bottomPriority([])).toBe(0)
  expect(bottomPriority([rule('a', 9999)])).toBe(9999)
})

it('送り直しでは初めに決めた順番を使い、作り終えたら決め直す', async () => {
  list.mockResolvedValueOnce({ success: true, data: [rule('a', 4)] }).mockResolvedValueOnce({ success: true, data: [rule('a', 4), rule('bb', 5)] })
  expect(await readBottomPriority('shop', 'key')).toBe(5)
  expect(await readBottomPriority('shop', 'key')).toBe(5)
  expect(list).toHaveBeenCalledTimes(1)
  forgetBottomPriority('key')
  expect(await readBottomPriority('shop', 'key')).toBe(6)
})

it('今の並びを読めない時は、順番を決めずに知らせる', async () => {
  list.mockResolvedValue({ success: false, error: 'x' })
  await expect(readBottomPriority('shop', 'key')).rejects.toThrow('いまの順番を読めなかった')
})
