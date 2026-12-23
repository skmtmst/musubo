// @vitest-environment happy-dom
/*
 * まとめての実行の仕組み：店・条件が一度でも変わったら、元に戻っても続けない。
 * 条件の文字（scope）が同じかだけで見ると、A→B→A と戻った時に同じ実行と見なして残りを書いてしまう。
 */
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('./toast', () => ({ notifyToast: net.toast }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => null }))

import { useBulkRunner, type BulkOutcome } from './bulk-runner'

type Row = { id: string }
const row = (id: string): Row => ({ id })
type Props = { live: Row[]; scope: string; allowed: boolean; loading: boolean }

function setup(live: Row[]) {
  return renderHook((props: Props) => useBulkRunner<Row>({ getId: r => r.id, ...props }), {
    initialProps: { live, scope: 'shop-A', allowed: true, loading: false },
  })
}

/* 店を A→B→A と替える（B の一覧を一度描いてから A へ戻る）。 */
function goAwayAndBack(hook: ReturnType<typeof setup>, live: Row[]) {
  hook.rerender({ live: [], scope: 'shop-B', allowed: true, loading: false })
  hook.rerender({ live, scope: 'shop-A', allowed: true, loading: false })
}

beforeEach(() => { net.toast.mockReset() })

describe('まとめての実行の仕組み：A→B→A', () => {
  it('1件ずつ書く途中で店を替えて元の店へ戻っても、残りは書かずに止まったとして返す', async () => {
    let release: () => void = () => {}
    const sent: string[] = []
    const live = [row('1'), row('2'), row('3')]
    const hook = setup(live)
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => {
      done = hook.result.current.each(['1', '2', '3'], async r => {
        sent.push(r.id)
        if (r.id === '1') await new Promise<void>(resolve => { release = resolve })
      })
    })
    goAwayAndBack(hook, live)
    await act(async () => { release(); await done })
    const out = await done
    expect(sent).toEqual(['1'])
    expect(out?.interrupted).toBe(true)
  })

  it('2回通信する操作の間の確かめも、店を替えて戻ったら止める', async () => {
    let release: () => void = () => {}
    const second = vi.fn()
    const live = [row('1')]
    const hook = setup(live)
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => {
      done = hook.result.current.each(['1'], async (_r, { ensureCurrent }) => {
        await new Promise<void>(resolve => { release = resolve })
        ensureCurrent()
        second()
      })
    })
    goAwayAndBack(hook, live)
    await act(async () => { release(); await done })
    expect(second).not.toHaveBeenCalled()
    expect((await done)?.interrupted).toBe(true)
  })

  it('まとめて1回で送る返事を待つ間に店を替えて戻っても、止まったとして返す（呼び手は結果に触らない）', async () => {
    let release: () => void = () => {}
    const live = [row('1')]
    const hook = setup(live)
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => { done = hook.result.current.batch(['1'], async () => { await new Promise<void>(resolve => { release = resolve }) }) })
    goAwayAndBack(hook, live)
    await act(async () => { release(); await done })
    const out = await done
    expect(out?.interrupted).toBe(true)
  })

  it('確定の時に覚えた scope は、店を替えて戻った後に渡しても1件も書かない', async () => {
    const live = [row('1')]
    const hook = setup(live)
    const since = hook.result.current.scopeKey
    goAwayAndBack(hook, live)
    const write = vi.fn(async () => {})
    let each: BulkOutcome<Row> | null = null
    let batch: BulkOutcome<Row> | null = null
    await act(async () => { each = await hook.result.current.each(['1'], write, { since }) })
    await act(async () => { batch = await hook.result.current.batch(['1'], write, { since }) })
    expect(write).not.toHaveBeenCalled()
    expect(each!.interrupted).toBe(true)
    expect(batch!.interrupted).toBe(true)
  })

  it('店を替えて戻った後は、前の実行の返事を待たずに新しく始められる', async () => {
    let release: () => void = () => {}
    const live = [row('1')]
    const hook = setup(live)
    let first: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => { first = hook.result.current.each(['1'], () => new Promise<void>(resolve => { release = resolve })) })
    goAwayAndBack(hook, live)
    expect(hook.result.current.busy).toBe(false)
    let fresh: BulkOutcome<Row> | null = null
    await act(async () => { fresh = await hook.result.current.each(['1'], async () => {}) })
    expect(fresh!.succeeded.map(r => r.id)).toEqual(['1'])
    await act(async () => { release(); await first })
  })
})
