// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  dashboard: vi.fn(),
  lineUnregistered: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('./shell', () => ({ OpsHead: ({ title }: { title: string }) => <h1>{title}</h1> }))
vi.mock('./use-ops-read-only', () => ({ OPS_READONLY_LOCK_REASON: '閲覧のみ', useOpsReadOnlyState: () => 'writer' }))
vi.mock('@/v8/ops/dashboard/first-run', () => ({ default: () => null }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      ops: {
        ...actual.api.ops,
        dashboard: fx.dashboard,
        lineUnregistered: fx.lineUnregistered,
      },
    },
  }
})

import { ApiError } from '@/lib/api'
import OpsDashboardV8 from './dashboard'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.lineUnregistered.mockResolvedValue({ success: true, data: { people: [] } })
})

afterEach(() => {
  cleanup()
})

describe('運営ダッシュボードの429案内と再読み込み制御', () => {
  it('429で待ち時間を案内し、もう一度読み込むの連打で通信を1回に抑える', async () => {
    const pending = deferred<{ success: false; error: string }>()
    fx.dashboard
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 26))
      .mockReturnValueOnce(pending.promise)

    render(<OpsDashboardV8 />)
    expect(await screen.findByText(/26秒ほど待ってから/)).toBeTruthy()

    const retry = screen.getByRole('button', { name: 'もう一度読み込む' })
    const before = fx.dashboard.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.dashboard).toHaveBeenCalledTimes(before + 1)

    await act(async () => { pending.resolve({ success: false, error: '一時エラー' }) })
    expect(await screen.findByText('一時エラー')).toBeTruthy()
  })

  it('403では統括ではなく運営向けの権限不足案内を表示する', async () => {
    fx.dashboard.mockRejectedValueOnce(new ApiError(403, 'forbidden'))
    render(<OpsDashboardV8 />)
    expect(await screen.findByText('この操作の権限がありません。運営に頼んでください。')).toBeTruthy()
    expect(screen.queryByText(/統括の管理者に頼んでください/)).toBeNull()
  })
})
