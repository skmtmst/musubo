// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ operation: vi.fn(), resume: vi.fn() }))
vi.mock('@/lib/visit-stamps-api', () => ({ visitStampMilestoneApi: api }))

import { HeldOperationNotice } from './milestone-current-card'
import { forgetHeldStampOperationsInMemory, holdStampOperation, readHeldStampOperations, releaseStampOperation, type HeldStampOperation } from './held-operation-memory'

const held = (operationId: string, friendId: string, cardId = 'legacy-card-1'): HeldStampOperation => ({ key: { operationId, cardId, accountId: 'acc-1', friendId }, friendName: friendId === 'f1' ? '山田' : '佐藤', what: '旧特典の移動' })
const ids = () => readHeldStampOperations('acc-1').map((h) => h.key.operationId)

beforeEach(() => { sessionStorage.clear(); forgetHeldStampOperationsInMemory(); api.operation.mockReset(); api.resume.mockReset() })
afterEach(() => cleanup())

describe('控えを書く・消すのは操作の組が一致する時だけ', () => {
  it('再読み込み（memory が消える）でも、このタブの保存から戻る', () => {
    holdStampOperation(held('op-1', 'f1'))
    forgetHeldStampOperationsInMemory()
    expect(ids()).toEqual(['op-1'])
  })
  it('同じ番号は1件のまま。同じお客さま・カードで新しい番号が来たら替え、古い番号の遅れた完了では消さない', () => {
    expect(holdStampOperation(held('op-1', 'f1'))).toBe(true)
    expect(holdStampOperation(held('op-1', 'f1'))).toBe(false)
    holdStampOperation(held('op-1b', 'f1'))
    expect(releaseStampOperation(held('op-1', 'f1').key)).toBe(false)
    expect(ids()).toEqual(['op-1b'])
  })
  it('番号が同じでもカード・お客さまが違う組では消さない', () => {
    holdStampOperation(held('op-1', 'f1'))
    expect(releaseStampOperation({ ...held('op-1', 'f1').key, cardId: 'card-1' })).toBe(false)
    expect(releaseStampOperation({ ...held('op-1', 'f1').key, friendId: 'f2' })).toBe(false)
    expect(ids()).toEqual(['op-1'])
  })
  it('別の店の控えは混ざらない', () => {
    holdStampOperation(held('op-1', 'f1'))
    expect(readHeldStampOperations('acc-2')).toEqual([])
  })
})

type Outcome = '成功' | '失敗' | '遅れ'
const outcomes: Outcome[] = ['成功', '失敗', '遅れ']
const cases = outcomes.flatMap((a) => outcomes.flatMap((b) => (['操作1が先', '操作2が先'] as const).map((order) => [a, b, order] as const)))

describe('返事の順番の入れ替え（操作1・操作2 × 成功・失敗・遅れ）', () => {
  it.each(cases)('操作1が%s・操作2が%s（%s）', async (first, second, order) => {
    const answers = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
    api.operation.mockImplementation(async (_card: string, _acc: string, _friend: string, id: string) => ({ success: true, data: { id, status: 'pending', total: 3, applied: 1 } }))
    api.resume.mockImplementation((_card: string, _acc: string, _friend: string, id: string) => new Promise((resolve, reject) => { answers.set(id, { resolve, reject }) }))
    const one = held('op-1', 'f1'), two = held('op-2', 'f2')
    holdStampOperation(one); holdStampOperation(two)
    const done = (key: HeldStampOperation['key']) => { releaseStampOperation(key) }
    render(<><HeldOperationNotice held={one} onDone={done} /><HeldOperationNotice held={two} onDone={done} /></>)
    const buttons = await screen.findAllByRole('button', { name: '続ける' })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0]); fireEvent.click(buttons[1])
    expect(api.resume.mock.calls.map((c) => c.slice(0, 4))).toEqual([['legacy-card-1', 'acc-1', 'f1', 'op-1'], ['legacy-card-1', 'acc-1', 'f2', 'op-2']])
    const answer = async (id: string, outcome: Outcome) => {
      const a = answers.get(id)!
      await act(async () => {
        if (outcome === '成功') a.resolve({ success: true, data: { id, status: 'completed', total: 3, applied: 3 } })
        else if (outcome === '失敗') a.reject(new Error('通信できません'))
        else a.resolve({ success: true, data: { id, status: 'pending', total: 3, applied: 2 } })
      })
    }
    if (order === '操作1が先') { await answer('op-1', first); await answer('op-2', second) } else { await answer('op-2', second); await answer('op-1', first) }
    const left = [first === '成功' ? null : 'op-1', second === '成功' ? null : 'op-2'].filter(Boolean)
    expect(ids()).toEqual(left)
    // 終わっていない操作は、帯と［続ける］が残る（失敗は前の数のまま、遅れは新しい数）。
    expect(screen.queryAllByRole('button', { name: '続ける' })).toHaveLength(left.length)
  })
})
