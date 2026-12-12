// @vitest-environment happy-dom
import { chooseFavoriteFilter } from '@/test-utils/favorite-filters'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VisiblePollOptions } from '@/lib/visible-polling'

const pollSpy = vi.hoisted(() => ({
  calls: [] as VisiblePollOptions[],
  fetchApi: vi.fn(),
}))

vi.mock('next/link', () => ({ default: () => null }))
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
vi.mock('@/components/shared/select', () => ({
  default: ({ 'aria-label': label, value, onChange, options }: {
    'aria-label'?: string
    value: string
    onChange: (value: string) => void
    options: Array<{ value: string; label: string }>
  }) =>
    React.createElement(
      'select',
      { 'aria-label': label, value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) },
      options.map((option) => React.createElement('option', { key: option.value, value: option.value }, option.label)),
    ),
}))

import SupportInbox, { shouldRefetchSelectedDetail } from './support-inbox'

const inboxItems = [
  {
    id: 'email:th-1',
    threadId: 'th-1',
    channel: 'email' as const,
    customerName: '鈴木一郎',
    customerIdentifier: 'suzuki@example.test',
    subject: '領収書について',
    preview: '領収書の発行をお願いできますか',
    status: 'unread' as const,
    lastMessageAt: '2026-10-01T00:00:00.000Z',
    lastIncomingAt: '2026-10-01T00:00:00.000Z',
  },
]

beforeEach(() => {
  pollSpy.calls.length = 0
  pollSpy.fetchApi.mockReset().mockImplementation((url: string) => {
    if (url.startsWith('/api/support/inbox')) {
      return Promise.resolve({ success: true, data: { items: inboxItems } })
    }
    if (url.startsWith('/api/support/email/threads/th-1')) {
      return Promise.resolve({
        success: true,
        data: {
          thread: {
            id: 'th-1',
            customer_email: 'suzuki@example.test',
            customer_name: '鈴木一郎',
            subject: '領収書について',
            status: 'unread',
            last_message_at: '2026-10-01T00:00:00.000Z',
          },
          messages: [],
        },
      })
    }
    return Promise.resolve({ success: true, data: { items: [] } })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('問い合わせ一覧の定期取得', () => {
  it('未解決一覧でも、選択中メールが対応済みなら詳細を取り直さない', () => {
    const unresolved = { channel: 'email', status: 'in_progress' } as const
    expect(shouldRefetchSelectedDetail(unresolved, 'in_progress')).toBe(true)
    expect(shouldRefetchSelectedDetail(unresolved, undefined)).toBe(true)
    expect(shouldRefetchSelectedDetail({ channel: 'email', status: 'resolved' }, 'in_progress')).toBe(false)
    expect(shouldRefetchSelectedDetail(unresolved, 'resolved')).toBe(false)
    expect(shouldRefetchSelectedDetail({ channel: 'line', status: 'in_progress' }, 'in_progress')).toBe(false)
    expect(shouldRefetchSelectedDetail(null, 'in_progress')).toBe(false)
  })

  it('自前のsetIntervalを持たず、未解決フィルターでのみ定期取得し、選択変更では制御器を作り直さない', async () => {
    const intervalSpy = vi.spyOn(window, 'setInterval')
    render(React.createElement(SupportInbox, { channel: 'email' }))

    expect(await screen.findByText('鈴木一郎')).toBeTruthy()
    const appIntervals = intervalSpy.mock.calls.filter(([fn]) => (fn as { name?: string })?.name !== 'checkRealTimersCallback')
    expect(appIntervals).toHaveLength(0)
    expect(pollSpy.calls.length).toBe(1)
    expect(pollSpy.calls[0].shouldPoll?.()).toBe(true)

    // 行を選択しても polling 制御器は作り直されない
    fireEvent.click(screen.getByText('鈴木一郎'))
    await waitFor(() => {
      expect(pollSpy.fetchApi.mock.calls.some(([u]) => String(u).includes('/api/support/email/threads/th-1'))).toBe(true)
    })
    expect(pollSpy.calls.length).toBe(1)

    // 停止・回復コールバックが画面の通知と結ばれている
    await act(async () => { pollSpy.calls[0].onGiveUp?.() })
    expect(screen.getByText(/お問い合わせ一覧の更新を一時停止しています/)).toBeTruthy()
    await act(async () => { pollSpy.calls[0].onRecovered?.() })
    expect(screen.queryByText(/お問い合わせ一覧の更新を一時停止しています/)).toBeNull()

    // 対応状況フィルター切替で shouldPoll が未解決系のみ true、対応済み・すべてで false になる
    for (const [nextStatus, expected] of [
      ['unread', true],
      ['in_progress', true],
      ['resolved', false],
      ['all', false],
    ] as const) {
      await chooseFavoriteFilter(({ unread: '未対応', in_progress: '対応中', resolved: '対応済み', all: 'すべて' } as const)[nextStatus])
      await waitFor(() => {
        expect(pollSpy.calls[pollSpy.calls.length - 1].shouldPoll?.()).toBe(expected)
      })
    }
  })
})
