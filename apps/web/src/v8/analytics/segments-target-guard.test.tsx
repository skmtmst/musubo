// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    get: vi.fn(),
    friends: vi.fn(),
    saveSearch: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('@/lib/api/helpers/gap3', async (original) => ({
  ...(await original<typeof import('@/lib/api/helpers/gap3')>()),
  customerSegmentsApi: {
    get: (...args: unknown[]) => fx.get(...args),
    friends: (...args: unknown[]) => fx.friends(...args),
    saveSearch: (...args: unknown[]) => fx.saveSearch(...args),
  },
}))

import SegmentsV8 from './segments'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.get.mockResolvedValue({
    success: true,
    data: {
      status: 'ready',
      computedAt: '2026-10-10T00:00:00Z',
      total: 25,
      outside: { count: 0 },
      cells: [
        { r: 1, f: 1, name: '常連', count: 5 },
        { r: 2, f: 2, name: '一般', count: 3 },
      ],
    },
  })
  fx.friends.mockResolvedValue({
    success: true,
    data: {
      total: 5,
      optedOutCount: 0,
      nextCursor: null,
      items: [{ id: 'f-1', display_name: '山田花子', last_activity_at: '2026-10-09T00:00:00Z', activity_count: 3 }],
    },
  })
})

afterEach(() => {
  cleanup()
})

describe('RFM分析の引き出しアンマウント時の対象別ロック保持', () => {
  it('RFMの引き出しで「保存した検索にする」通信中に引き出しを閉じて同じマスを開き直しても通信完了まで二重保存しない', async () => {
    const holdSave = deferred<{ success: boolean }>()
    fx.saveSearch.mockReturnValue(holdSave.promise)

    render(<SegmentsV8 accountId="acc-1" canManage />)
    const cellButton = await screen.findByRole('button', { name: /常連/ })
    fireEvent.click(cellButton)
    await screen.findByText('山田花子')

    fireEvent.click(screen.getByRole('button', { name: '詳細のその他操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '保存した検索にする' }))
    await waitFor(() => expect(fx.saveSearch).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    await waitFor(() => expect(screen.queryByText('山田花子')).toBeNull())

    fireEvent.click(screen.getByRole('button', { name: /常連/ }))
    await screen.findByText('山田花子')
    fireEvent.click(screen.getByRole('button', { name: '詳細のその他操作' }))
    const saveItem = await screen.findByRole('menuitem', { name: '保存した検索にする' })
    fireEvent.click(saveItem)
    expect(fx.saveSearch).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
