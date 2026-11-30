// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { ApiError } from '@/lib/api/transport/errors'
import { LINE_ADDITION_PATH, needsLineAdditionConfirmation, useLineAdditionGate } from './use-line-addition-gate'

const calls = vi.hoisted(() => ({ get: vi.fn(), replace: vi.fn() }))
vi.mock('@/lib/api', () => ({ api: { musuboLineAddition: { get: calls.get } } }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: calls.replace }) }))

const quote = {
  activeLineCount: 1,
  price: { addedLineOrdinal: 2, coreIncrementYen: 7900, coreIncrementInterval: 'month' as const, headquartersIncrementMonthlyYen: 5500, dueNowYen: 6700, contractedLineCapacity: 2 },
  recurringAfter: { coreYen: 13800, coreInterval: 'month' as const, optionsYen: 5500 },
}
const reserved = { id: 'addition-one', lineAccountId: null, status: 'paid' as const, amountDueYen: 0, expiresAt: '2099-01-20T18:00:00+09:00', canConnect: true, activationPending: false, paymentUrl: null }

beforeEach(() => { vi.resetAllMocks() })
afterEach(() => { cleanup() })

describe('新しい登録の入口で追加料金の確認が要るかを確かめる', () => {
  it('見積もりだけが返るとき（確認済みの枠が無い）は、追加料金の画面へ移る', async () => {
    calls.get.mockResolvedValue({ success: true, data: quote })
    const { result } = renderHook(() => useLineAdditionGate(true))
    expect(result.current).toBe('open')
    await waitFor(() => expect(result.current).toBe('redirecting'))
    expect(calls.replace).toHaveBeenCalledWith(LINE_ADDITION_PATH)
    expect(calls.get).toHaveBeenCalledWith()
  })

  it('確認済みで未使用の枠があるときは、登録をそのまま開く', async () => {
    calls.get.mockResolvedValue({ success: true, data: { ...quote, pending: reserved } })
    const { result } = renderHook(() => useLineAdditionGate(true))
    await waitFor(() => expect(calls.get).toHaveBeenCalled())
    await Promise.resolve()
    expect(result.current).toBe('open')
    expect(calls.replace).not.toHaveBeenCalled()
  })

  it('支払い待ちの追加が残っているとき（接続できない枠）は、追加料金の画面へ移る', async () => {
    calls.get.mockResolvedValue({ success: true, data: { ...quote, pending: { ...reserved, lineAccountId: 'line-one', status: 'awaiting_payment', canConnect: false } } })
    const { result } = renderHook(() => useLineAdditionGate(true))
    await waitFor(() => expect(result.current).toBe('redirecting'))
  })

  it('1個目・古い契約などで見積もりを出せないときは、登録をそのまま開く', async () => {
    calls.get.mockRejectedValue(new ApiError(409))
    const { result } = renderHook(() => useLineAdditionGate(true))
    await waitFor(() => expect(calls.get).toHaveBeenCalled())
    await Promise.resolve()
    expect(result.current).toBe('open')
    expect(calls.replace).not.toHaveBeenCalled()
  })

  it('登録済みアカウントの再開では確かめない', () => {
    const { result } = renderHook(() => useLineAdditionGate(false))
    expect(result.current).toBe('open')
    expect(calls.get).not.toHaveBeenCalled()
  })

  it('返事が失敗のときは確認が要るとみなさない', () => {
    expect(needsLineAdditionConfirmation({ success: false })).toBe(false)
    expect(needsLineAdditionConfirmation(null)).toBe(false)
    expect(needsLineAdditionConfirmation({ success: true, data: quote })).toBe(true)
  })
})
