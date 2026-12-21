// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VisiblePollOptions } from '@/lib/visible-polling'

const pollSpy = vi.hoisted(() => ({
  calls: [] as VisiblePollOptions[],
  fetchApi: vi.fn(),
}))

vi.mock('@/lib/visible-polling', async (original) => {
  const actual = await original<typeof import('@/lib/visible-polling')>()
  return {
    ...actual,
    startVisiblePoll: (options: VisiblePollOptions) => {
      pollSpy.calls.push(options)
      return actual.startVisiblePoll(options)
    },
  }
})
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, fetchApi: pollSpy.fetchApi }
})
vi.mock('@/components/chats/template-picker', () => ({ default: () => null }))

import EmailThread from './email-thread'

const threadStatuses = new Map<string, 'unread' | 'resolved'>()

beforeEach(() => {
  pollSpy.calls.length = 0
  threadStatuses.clear()
  pollSpy.fetchApi.mockReset().mockImplementation((url: string) => {
    if (url.startsWith('/api/operators')) return Promise.resolve({ success: true, data: [] })
    const match = /^\/api\/support\/email\/threads\/([^/?]+)$/.exec(url)
    if (match) {
      const id = decodeURIComponent(match[1])
      const status = threadStatuses.get(id) ?? 'unread'
      return Promise.resolve({
        success: true,
        data: {
          thread: {
            id,
            subject: `件名 ${id}`,
            customer_name: `顧客 ${id}`,
            customer_email: `${id}@example.test`,
            status,
            assigned_staff_id: null,
            notes: null,
            revision: 1,
          },
          messages: [],
        },
      })
    }
    return Promise.resolve({ success: true })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('メール会話の定期取得', () => {
  it('自前のsetIntervalを使わずstartVisiblePollで定期取得し、停止通知と回復通知を結ぶ', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval')
    threadStatuses.set('th-a', 'unread')

    render(React.createElement(EmailThread, { threadId: 'th-a', onBack: vi.fn() }))
    expect(await screen.findByText('顧客 th-a')).toBeTruthy()

    const appIntervals = intervalSpy.mock.calls.filter(([fn]) => (fn as { name?: string })?.name !== 'checkRealTimersCallback')
    expect(appIntervals).toHaveLength(0)
    expect(pollSpy.calls.length).toBe(1)
    const opts = pollSpy.calls[0]
    expect(typeof opts.onGiveUp).toBe('function')
    expect(typeof opts.onRecovered).toBe('function')

    await act(async () => { opts.onGiveUp?.() })
    expect(screen.getByText(/会話の更新を一時停止しています/)).toBeTruthy()

    await act(async () => { opts.onRecovered?.() })
    expect(screen.queryByText(/会話の更新を一時停止しています/)).toBeNull()
  })

  it('対応済みスレッドから未対応スレッドへ切り替えたとき、前スレッドの状態で停止しない', async () => {
    threadStatuses.set('th-resolved', 'resolved')
    threadStatuses.set('th-open', 'unread')

    const { rerender } = render(React.createElement(EmailThread, { threadId: 'th-resolved', onBack: vi.fn() }))
    expect(await screen.findByText('顧客 th-resolved')).toBeTruthy()
    await waitFor(() => expect(pollSpy.calls[pollSpy.calls.length - 1].shouldPoll?.()).toBe(false))

    rerender(React.createElement(EmailThread, { threadId: 'th-open', onBack: vi.fn() }))
    expect(await screen.findByText('顧客 th-open')).toBeTruthy()
    expect(pollSpy.calls[pollSpy.calls.length - 1].shouldPoll?.()).toBe(true)
  })
})
