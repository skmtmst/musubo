// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  calls: [] as string[],
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('friend=friend_direct_1'),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/chats',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, loading: false }),
}))

import ChatsPage from './page'

beforeEach(() => {
  fx.calls.length = 0
  vi.stubGlobal('fetch', async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
    fx.calls.push(`${url.pathname}${url.search}`)
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url.pathname === '/api/friends/friend_direct_1') {
      return json({
        success: true,
        data: { id: 'friend_direct_1', displayName: '直接リンクの顧客', lineAccountId: 'account-a', isFollowing: true, tags: [] },
      })
    }
    if (url.pathname === '/api/chats/friend_direct_1') {
      return json({
        success: true,
        data: {
          id: 'friend_direct_1', friendId: 'friend_direct_1', friendName: '直接リンクの顧客',
          friendRealName: null, friendPictureUrl: null, operatorId: null, status: 'unread',
          messages: [], hasMore: false, nextCursor: null, tags: [], support: null,
        },
      })
    }
    if (url.pathname === '/api/chats') return json({ success: true, data: [] })
    if (url.pathname === '/api/support-emails') return json({ success: true, data: [] })
    if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-1', role: 'owner', name: '担当者' } })
    return json({ success: true, data: [] })
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('受信箱の深いリンク導線と大量友だち取得の排除', () => {
  it('?friend= 指定で対象会話を開き、800件の友だち一括取得を行わない', async () => {
    const { container } = render(React.createElement(ChatsPage))
    await waitFor(() => {
      expect(container.textContent).toContain('直接リンクの顧客')
    })
    expect(fx.calls.some((c) => c.startsWith('/api/chats/friend_direct_1'))).toBe(true)
    expect(fx.calls.some((c) => c.includes('limit=800'))).toBe(false)
  })
})
