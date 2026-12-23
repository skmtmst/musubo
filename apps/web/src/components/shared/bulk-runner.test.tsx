// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({
  toast: vi.fn(),
  account: null as null | { selectedAccountId: string | null; selectedAccount: { name: string } | null },
}))
vi.mock('./toast', () => ({ notifyToast: net.toast }))
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => net.account }))

import { MONEY_DEFERRED_SITES, useBulkRunner, type BulkOutcome } from './bulk-runner'

type Row = { id: string; v: number }
const row = (id: string, v = 1): Row => ({ id, v })

function setup(initial: { live: Row[]; scope?: string; allowed?: boolean; loading?: boolean }) {
  return renderHook((props: { live: Row[]; scope: string; allowed: boolean; loading: boolean }) => useBulkRunner<Row>({ getId: r => r.id, ...props }), {
    initialProps: { scope: 's', allowed: true, loading: false, ...initial },
  })
}

beforeEach(() => {
  net.toast.mockReset()
  net.account = null
})

describe('まとめての実行の仕組み', () => {
  it('確定の直前の照合は件数ではなく ID の組で比べる（A と B が入れ替わったら別物）', () => {
    const { result } = setup({ live: [row('B')] })
    expect(result.current.verify(['A']).same).toBe(false)
    expect(result.current.verify(['B']).same).toBe(true)
  })

  it('版を渡したときは、同じ ID でも版が変わっていたら別物にする', () => {
    const { result } = setup({ live: [row('A', 2)] })
    const versions = new Map([['A', '1']])
    expect(result.current.verify(['A'], { versions, versionOf: r => String(r.v) }).same).toBe(false)
  })

  it('前の行の返事を待つ間に一覧から消えた行は送らず、送らなかった ID として返す', async () => {
    let release: () => void = () => {}
    const sent: string[] = []
    const hook = setup({ live: [row('A'), row('B')] })
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => {
      done = hook.result.current.each(['A', 'B'], async r => {
        sent.push(r.id)
        if (r.id === 'A') await new Promise<void>(resolve => { release = resolve })
      })
    })
    hook.rerender({ live: [row('A')], scope: 's', allowed: true, loading: false })
    await act(async () => { release(); await done })
    const out = await done
    expect(sent).toEqual(['A'])
    expect(out?.missing).toEqual(['B'])
    expect(out?.interrupted).toBe(false)
  })

  it('途中で書けなくなったら残りは送らず、止まった件数を知らせる', async () => {
    let release: () => void = () => {}
    const sent: string[] = []
    const hook = setup({ live: [row('A'), row('B')] })
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => {
      done = hook.result.current.each(['A', 'B'], async r => {
        sent.push(r.id)
        if (r.id === 'A') await new Promise<void>(resolve => { release = resolve })
      })
    })
    hook.rerender({ live: [row('A'), row('B')], scope: 's', allowed: false, loading: false })
    await act(async () => { release(); await done })
    expect(sent).toEqual(['A'])
    expect((await done)?.interrupted).toBe(true)
    expect(net.toast).toHaveBeenCalledWith('1件は終わりました。残り1件はしていません。一覧を読み直します。', { tone: 'info' })
  })

  it('読み込み中は始めない', async () => {
    const { result } = setup({ live: [row('A')], loading: true })
    expect(result.current.blocked).toBe(true)
    let out: BulkOutcome<Row> | null = null
    await act(async () => { out = await result.current.each(['A'], async () => {}) })
    expect(out).toBeNull()
  })

  it('途中で店が切り替わったら、切り替える前の店の名前を付けて知らせる', async () => {
    net.account = { selectedAccountId: 'shop-1', selectedAccount: { name: '本店' } }
    let release: () => void = () => {}
    const hook = setup({ live: [row('A'), row('B')], scope: 'shop-1' })
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => {
      done = hook.result.current.each(['A', 'B'], async r => {
        if (r.id === 'A') await new Promise<void>(resolve => { release = resolve })
      })
    })
    net.account = { selectedAccountId: 'shop-2', selectedAccount: { name: '支店' } }
    hook.rerender({ live: [row('A'), row('B')], scope: 'shop-2', allowed: true, loading: false })
    await act(async () => { release(); await done })
    expect(net.toast).toHaveBeenCalledWith('「本店」で1件は終わりました。残り1件はしていません。', { tone: 'info' })
  })

  it('同じ条件の間は二度押しを止め、店が切り替わった後は前の返事を待たずに始められる', async () => {
    let release: () => void = () => {}
    const hook = setup({ live: [row('A')], scope: 'shop-1' })
    let first: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => { first = hook.result.current.each(['A'], () => new Promise<void>(resolve => { release = resolve })) })
    let again: BulkOutcome<Row> | null = null
    await act(async () => { again = await hook.result.current.each(['A'], async () => {}) })
    expect(again).toBeNull()
    hook.rerender({ live: [row('C')], scope: 'shop-2', allowed: true, loading: false })
    expect(hook.result.current.busy).toBe(false)
    let fresh: BulkOutcome<Row> | null = null
    await act(async () => { fresh = await hook.result.current.each(['C'], async () => {}) })
    expect(fresh!.succeeded.map(r => r.id)).toEqual(['C'])
    await act(async () => { release(); await first })
  })

  it('間の確かめで消えたと分かった行は、画面が失敗に包んで投げても「一覧にありません」に数える', async () => {
    let release: () => void = () => {}
    const hook = setup({ live: [row('A'), row('B')] })
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => {
      done = hook.result.current.each(['A'], async (_r, { ensureCurrent }) => {
        await new Promise<void>(resolve => { release = resolve })
        try { ensureCurrent() } catch { throw new Error('包んだ失敗') }
      })
    })
    hook.rerender({ live: [row('B')], scope: 's', allowed: true, loading: false })
    await act(async () => { release(); await done })
    const out = await done
    expect(out?.missing).toEqual(['A'])
    expect(out?.failed).toEqual([])
  })

  it('開いた時と条件が違えば、1件も送らず止まったとして返す（1件ずつ・まとめて）', async () => {
    const hook = setup({ live: [row('A')], scope: 'now' })
    const write = vi.fn(async () => {})
    let each: BulkOutcome<Row> | null = null
    let batch: BulkOutcome<Row> | null = null
    await act(async () => { each = await hook.result.current.each(['A'], write, { since: 'opened' }) })
    await act(async () => { batch = await hook.result.current.batch(['A'], write, { since: 'opened' }) })
    expect(write).not.toHaveBeenCalled()
    expect(each!.interrupted).toBe(true)
    expect(batch!.interrupted).toBe(true)
    expect(each!.succeeded).toEqual([])
    expect(batch!.succeeded).toEqual([])
  })

  it('まとめて送るときは、今の一覧にある行だけを1回で送り、無い ID は送らずに返す', async () => {
    const hook = setup({ live: [row('A'), row('B')] })
    const write = vi.fn(async (_rows: Row[]) => {})
    let out: BulkOutcome<Row> | null = null
    await act(async () => { out = await hook.result.current.batch(['A', 'X', 'B'], write) })
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0][0].map(r => r.id)).toEqual(['A', 'B'])
    expect(out!.succeeded.map(r => r.id)).toEqual(['A', 'B'])
    expect(out!.missing).toEqual(['X'])
  })

  it('まとめて送って断られたら、送った行を全部できなかった物にする', async () => {
    const hook = setup({ live: [row('A'), row('B')] })
    let out: BulkOutcome<Row> | null = null
    await act(async () => { out = await hook.result.current.batch(['A', 'B'], async () => { throw new Error('断られた') }) })
    expect(out!.failed.map(f => f.row.id)).toEqual(['A', 'B'])
    expect(out!.interrupted).toBe(false)
  })

  it('まとめて送る返事を待つ間に店が変わったら、止まったとして返す', async () => {
    let release: () => void = () => {}
    const hook = setup({ live: [row('A')], scope: 'shop-1' })
    let done: Promise<BulkOutcome<Row> | null> = Promise.resolve(null)
    act(() => { done = hook.result.current.batch(['A'], async (_rows, { ensureCurrent }) => { await new Promise<void>(resolve => { release = resolve }); ensureCurrent() }) })
    hook.rerender({ live: [row('A')], scope: 'shop-2', allowed: true, loading: false })
    await act(async () => { release(); await done })
    const out = await done
    expect(out?.interrupted).toBe(true)
    expect(out?.succeeded).toEqual([])
    expect(out?.failed).toEqual([])
  })

  it('お金の操作のために載せ替えを分けてよい所は、決めた3か所だけ', () => {
    expect([...MONEY_DEFERRED_SITES]).toEqual(['delivery-accept', 'conversion-approval', 'affiliator-archive'])
  })
})
