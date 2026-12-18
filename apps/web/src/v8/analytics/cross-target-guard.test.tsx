// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushListUrlState } from '@/components/shared/list-url-state'

const net = vi.hoisted(() => ({
  audience: vi.fn(),
  push: vi.fn(),
  run: vi.fn(),
  fields: vi.fn(),
  crossResult: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: net.push }) }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      friendFields: { ...actual.api.friendFields, list: net.fields },
      analytics: {
        ...actual.api.analytics,
        runCross: net.run,
        crossResult: net.crossResult,
        createResultAudience: net.audience,
      },
    },
  }
})

import CrossV8 from './cross'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const AVAILABLE_RESULT = {
  success: true,
  data: {
    id: 'result-1',
    state: 'available',
    result: {
      lineAccountId: 'account-1',
      timeZone: 'Asia/Tokyo',
      totalValue: 12,
      totalFriends: 12,
      previousTotalValue: 0,
      rowValues: [{ key: 'route-1', label: '広告' }],
      columnValues: [{ key: 'tag-1', label: '購入' }],
      cells: [{ rowKey: 'route-1', rowLabel: '広告', columnKey: 'tag-1', columnLabel: '購入', value: 12, uniqueFriends: 12, totalRatio: 1, previousValue: 0, difference: 12 }],
      periodFrom: '2026-10-01T00:00:00Z',
      periodTo: '2026-10-08T00:00:00Z',
      previousPeriodFrom: '2026-09-24T00:00:00Z',
      previousPeriodTo: '2026-10-01T00:00:00Z',
      dataCutoffAt: '2026-10-08T00:00:00Z',
      state: 'available',
      stateReason: null,
    },
  },
}

beforeEach(() => {
  document.documentElement.dataset.theme = 'v8'
  sessionStorage.clear()
  net.fields.mockReset().mockResolvedValue({ success: true, data: [] })
  net.audience.mockReset()
  net.push.mockReset()
  net.run.mockReset().mockResolvedValue({ success: true, data: { id: 'result-1', state: 'pending' } })
  net.crossResult.mockReset().mockResolvedValue(AVAILABLE_RESULT)
  flushListUrlState()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
})

describe('クロス分析の店切替時の旧結果クリアと対象別ロック保持', () => {
  it('集計結果を表示中に別のアカウントへ切り替えると前のアカウントの結果や対象者ボタンを残さない', async () => {
    const holdAudience = deferred<{ success: boolean; data: { id: string } }>()
    net.audience.mockReturnValue(holdAudience.promise)

    const view = render(<CrossV8 accountId="account-1" canManage />)
    const run = await screen.findByRole('button', { name: '集計する' })
    await waitFor(() => expect(run.hasAttribute('disabled')).toBe(false))
    fireEvent.click(run)
    const openBtn = await screen.findByRole('button', { name: '対象者を開く' })
    fireEvent.click(openBtn)
    await waitFor(() => expect(net.audience).toHaveBeenCalledTimes(1))

    view.rerender(<CrossV8 accountId="account-2" canManage />)
    await waitFor(() => expect(net.fields).toHaveBeenCalledTimes(2))
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('button', { name: '対象者を開く' })).toBeNull()

    await act(async () => {
      holdAudience.resolve({ success: true, data: { id: 'aud-1' } })
      await Promise.resolve()
    })
  })
})
