// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  fetchApi: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children?: React.ReactNode }) => <a href={href}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'acc-1', accounts: [{ id: 'acc-1', name: '店A' }] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffIdentity: () => ({ id: 'staff-1', role: 'owner' }) }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, fetchApi: fx.fetchApi }
})

import { ApiError } from '@/lib/api'
import { InboxSection } from './inbox'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('受信一覧の429案内と再試行連打防止', () => {
  it('429で待ち時間を案内し、再試行ボタンの連打で通信を1回に抑える', async () => {
    const pending = deferred<{ success: true; data: { items: []; summary: { total: number; line: number; email: number; oldestMinutes: null } } }>()
    fx.fetchApi
      .mockRejectedValueOnce(new ApiError(429, 'rate limited', undefined, undefined, undefined, 24))
      .mockReturnValueOnce(pending.promise)

    render(<InboxSection onSummaryChange={vi.fn()} />)
    expect(await screen.findByText(/24秒ほど待ってから/)).toBeTruthy()

    const retry = screen.getByRole('button', { name: /もう一度/ })
    const before = fx.fetchApi.mock.calls.length
    fireEvent.click(retry)
    fireEvent.click(retry)
    expect(fx.fetchApi).toHaveBeenCalledTimes(before + 1)

    await act(async () => {
      pending.resolve({ success: true, data: { items: [], summary: { total: 0, line: 0, email: 0, oldestMinutes: null } } })
    })
    expect(await screen.findByText('返信を待っている問い合わせはありません。')).toBeTruthy()
  })
})
