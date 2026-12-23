// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeSavedViewConditions } from '@/v8/inbox-chat/saved-view-types'

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/chats',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, loading: false }),
}))

import ChatsPage from './page'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('古い形の保存した検索の正規化と画面表示', () => {
  it('友だち側の形（all/any）は「何も絞っていない」として読む', () => {
    const conditions = normalizeSavedViewConditions({ all: [], any: [] })
    expect(conditions.statuses).toEqual([])
    expect(conditions.channels).toEqual([])
    expect(conditions.assignees).toEqual([])
    expect(conditions.unread).toBe('all')
    expect(conditions.sort).toBe('newest')
    expect(conditions.due).toBe('all')
  })

  it('null・undefined・文字列でも落ちない', () => {
    for (const raw of [null, undefined, 'なにか', 42, []]) {
      expect(() => normalizeSavedViewConditions(raw)).not.toThrow()
      expect(normalizeSavedViewConditions(raw).statuses).toEqual([])
    }
  })

  it('知っている軸はそのまま残す', () => {
    const conditions = normalizeSavedViewConditions({
      version: 1,
      query: 'ペット',
      channels: ['line'],
      statuses: ['unread', 'on_hold'],
      assignees: ['operator-kenta'],
      unread: 'mine',
      messageTypes: ['text'],
      receivedFrom: '2026-08-01',
      receivedTo: null,
      sort: 'waiting_desc',
      due: 'overdue',
    })
    expect(conditions.query).toBe('ペット')
    expect(conditions.channels).toEqual(['line'])
    expect(conditions.statuses).toEqual(['unread', 'on_hold'])
    expect(conditions.assignees).toEqual(['operator-kenta'])
    expect(conditions.unread).toBe('mine')
    expect(conditions.sort).toBe('waiting_desc')
    expect(conditions.due).toBe('overdue')
    expect(conditions.quickFilter).toBe('overdue')
  })

  it('quickFilter は保存された値をそのまま戻す', () => {
    expect(normalizeSavedViewConditions({ version: 1, quickFilter: 'reply' }).quickFilter).toBe('reply')
    expect(normalizeSavedViewConditions({ version: 1, quickFilter: 'overdue' }).quickFilter).toBe('overdue')
    expect(normalizeSavedViewConditions({ version: 1, quickFilter: 'bogus', due: 'overdue' }).quickFilter).toBe('overdue')
    expect(normalizeSavedViewConditions({}).quickFilter).toBe('all')
  })

  it('知らない値は捨てる（そのまま画面へ流さない）', () => {
    const conditions = normalizeSavedViewConditions({
      statuses: ['unread', 'archived'],
      channels: ['line', 'sms'],
      sort: 'oldest',
      due: 'tomorrow',
    })
    expect(conditions.statuses).toEqual(['unread'])
    expect(conditions.channels).toEqual(['line'])
    expect(conditions.sort).toBe('newest')
    expect(conditions.due).toBe('all')
  })

  it('旧形式（all/any）の保存した検索を受け取っても画面が落ちずに表示できる', async () => {
    vi.stubGlobal('fetch', async (input: unknown) => {
      const raw = typeof input === 'string' ? input : String(input)
      const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.pathname.includes('saved-views') || url.pathname.includes('inbox-views')) {
        return json({
          success: true,
          data: [{ id: 'sv-old', name: '旧形式ビュー', conditions: { all: [], any: [] } }],
        })
      }
      if (url.pathname === '/api/chats') return json({ success: true, data: [] })
      if (url.pathname === '/api/support-emails') return json({ success: true, data: [] })
      if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-1', role: 'owner', name: '担当者' } })
      return json({ success: true, data: [] })
    })

    const { container } = render(React.createElement(ChatsPage))
    await waitFor(() => {
      expect(container.textContent).toContain('受信箱')
    })
  })
})
