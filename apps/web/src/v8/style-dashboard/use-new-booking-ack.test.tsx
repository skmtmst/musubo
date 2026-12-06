// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useNewBookingAck } from './use-new-booking-ack'
import type { StyleSideBooking } from './model'

const mocks = vi.hoisted(() => ({ acknowledge: vi.fn(), undo: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/api/helpers/styles', () => ({ styleApi: { acknowledgeNewBookings: mocks.acknowledge, undoNewBookingsAcknowledgement: mocks.undo } }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: mocks.toast }))
const row = (id: string): StyleSideBooking => ({ id, name: id, when: '18:00', people: 2, source: 'line', storeId: 'store-1' })
beforeEach(() => { vi.clearAllMocks(); mocks.toast.mockImplementation(() => vi.fn()); mocks.acknowledge.mockResolvedValue({ data: { acknowledgedCount: 1 } }); mocks.undo.mockResolvedValue({ data: { undoneCount: 1 } }) })

describe('新着予約の確認', () => {
  it('渡された行だけを個別に確認し、操作IDで元に戻す', async () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const { result } = renderHook(() => useNewBookingAck('account', refresh))
    await act(() => result.current.acknowledge([row('a'), row('b')]))
    expect(mocks.acknowledge).toHaveBeenCalledTimes(2)
    const first = mocks.acknowledge.mock.calls[0][1]
    expect(first).toMatchObject({ bookingId: 'a', storeId: 'store-1' })
    expect(first.operationId).toBeTruthy()
    expect(mocks.acknowledge.mock.calls[1][1].bookingId).toBe('b')
    expect(mocks.toast).toHaveBeenCalledWith('2件を確認済みにしました', expect.objectContaining({ actionLabel: '元に戻す' }))
    await act(async () => { mocks.toast.mock.calls[0][1].onAction(); await waitFor(() => expect(mocks.undo).toHaveBeenCalledTimes(2)) })
    expect(mocks.undo).toHaveBeenCalledWith('account', first.operationId, 'store-1')
    expect(refresh).toHaveBeenCalled()
  })
  it('失敗した行を戻し、理由を知らせる', async () => {
    mocks.acknowledge.mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useNewBookingAck('account', vi.fn().mockResolvedValue(undefined)))
    await act(() => result.current.acknowledge([row('a')]))
    expect(result.current.pending).toEqual([])
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('確認済みにできませんでした'), expect.objectContaining({ tone: 'error' }))
  })
  it('処理中の二重押しを送らない', async () => {
    let finish!: (value: unknown) => void
    mocks.acknowledge.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const { result } = renderHook(() => useNewBookingAck('account'))
    let operation!: Promise<void>
    act(() => { operation = result.current.acknowledge([row('a')]); void result.current.acknowledge([row('a')]) })
    expect(mocks.acknowledge).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ data: { acknowledgedCount: 1 } }); await operation })
  })
})

it.each(['switch', 'unmount'])('確認中に%sしても古い応答から通知や再取得をしない', async (mode) => {
 let finish!: (value: unknown) => void
 mocks.acknowledge.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
 const refresh = vi.fn().mockResolvedValue(undefined)
 const view = renderHook(({ account }) => useNewBookingAck(account, refresh), { initialProps: { account: 'a' } })
 let pending!: Promise<void>
 act(() => { pending = view.result.current.acknowledge([row('a')]) })
 if (mode === 'switch') view.rerender({ account: 'b' }); else view.unmount()
 await act(async () => { finish({ data: { acknowledgedCount: 1 } }); await pending })
 expect(refresh).not.toHaveBeenCalled()
 expect(mocks.toast).not.toHaveBeenCalled()
 if (mode === 'switch') { expect(view.result.current.pending).toEqual([]); expect(view.result.current.busy).toBe(false) }
})
it.each(['switch', 'unmount'])('表示後に%sした通知の元に戻すは旧店舗へ送らない', async (mode) => {
 const view = renderHook(({ account }) => useNewBookingAck(account), { initialProps: { account: 'a' } })
 await act(() => view.result.current.acknowledge([row('a')]))
 const undo = mocks.toast.mock.calls[0][1].onAction
 const dismiss = mocks.toast.mock.results[0].value
 mocks.toast.mockClear()
 if (mode === 'switch') view.rerender({ account: 'b' }); else view.unmount()
 expect(dismiss).toHaveBeenCalledTimes(1)
 await act(async () => { undo(); await Promise.resolve() })
 expect(mocks.undo).not.toHaveBeenCalled()
 expect(mocks.toast).not.toHaveBeenCalled()
})
it('元に戻すの同時押しと完了後の押し直しは追加送信も誤った失敗通知もしない', async () => {
 let finish!: (value: unknown) => void
 mocks.undo.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
 const { result } = renderHook(() => useNewBookingAck('a'))
 await act(() => result.current.acknowledge([row('a')]))
 const undo = mocks.toast.mock.calls[0][1].onAction
 act(() => { undo(); undo() })
 expect(mocks.undo).toHaveBeenCalledTimes(1)
 await act(async () => { finish({ data: { undoneCount: 1, replayed: false } }); await Promise.resolve() })
 await waitFor(() => expect(result.current.busy).toBe(false))
 await act(async () => { undo(); await Promise.resolve() })
 expect(mocks.undo).toHaveBeenCalledTimes(1)
 expect(mocks.toast.mock.calls.some(([, options]) => options?.tone === 'error')).toBe(false)
})
it('取消の再送応答は取消済みの成功として扱う', async () => {
 mocks.undo.mockResolvedValueOnce({ data: { undoneCount: 0, replayed: true } })
 const { result } = renderHook(() => useNewBookingAck('a'))
 await act(() => result.current.acknowledge([row('a')]))
 const undo = mocks.toast.mock.calls[0][1].onAction
 await act(async () => { undo(); await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('確認済みを元に戻しました')) })
 expect(mocks.toast.mock.calls.some(([, options]) => options?.tone === 'error')).toBe(false)
})
it('別の担当者に更新されて取消件数が0なら再送と区別して失敗を知らせる', async () => {
 mocks.undo.mockResolvedValueOnce({ data: { undoneCount: 0, replayed: false } })
 const { result } = renderHook(() => useNewBookingAck('a'))
 await act(() => result.current.acknowledge([row('a')]))
 const undo = mocks.toast.mock.calls[0][1].onAction
 await act(async () => { undo(); await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('元に戻せなかった'), expect.objectContaining({ tone: 'error' }))) })
})
it('取消中の店舗切替でも古い完了通知や再取得をしない', async () => {
 let finish!: (value: unknown) => void
 mocks.undo.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
 const refresh = vi.fn().mockResolvedValue(undefined)
 const view = renderHook(({ account }) => useNewBookingAck(account, refresh), { initialProps: { account: 'a' } })
 await act(() => view.result.current.acknowledge([row('a')]))
 const undo = mocks.toast.mock.calls[0][1].onAction
 act(() => undo())
 view.rerender({ account: 'b' })
 refresh.mockClear(); mocks.toast.mockClear()
 await act(async () => { finish({ data: { undoneCount: 1 } }); await Promise.resolve() })
 expect(refresh).not.toHaveBeenCalled()
 expect(mocks.toast).not.toHaveBeenCalled()
})

it('失敗件数0の取消を再度押しても再送による成功表示に変えない', async () => {
 mocks.undo.mockResolvedValueOnce({data:{undoneCount:0,replayed:false}}).mockResolvedValueOnce({data:{undoneCount:0,replayed:true}})
 const {result}=renderHook(()=>useNewBookingAck('a'))
 await act(()=>result.current.acknowledge([row('a')]))
 const undo=mocks.toast.mock.calls[0][1].onAction
 await act(async()=>{undo();await waitFor(()=>expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('元に戻せなかった'),expect.objectContaining({tone:'error'})))})
 await act(async()=>{undo();await Promise.resolve()})
 expect(mocks.undo).toHaveBeenCalledTimes(1)
 expect(mocks.toast).not.toHaveBeenCalledWith('確認済みを元に戻しました')
})
