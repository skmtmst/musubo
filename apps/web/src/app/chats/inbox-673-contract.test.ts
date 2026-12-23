// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  calls: [] as string[],
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => fx.params,
  useRouter: () => ({ push: vi.fn(), replace: fx.replace, refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/chats',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', name: '本店' }, loading: false }),
}))

import ChatsPage from './page'

function installFetch(chatGetStatus = 404) {
  vi.stubGlobal('fetch', async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw.startsWith('http') ? raw : `https://worker.example.com${raw}`)
    fx.calls.push(url.pathname)
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.pathname === '/api/chats') {
      return json({
        success: true,
        data: [{
          id: 'friend-other', friendId: 'friend-other', friendName: '別の顧客', status: 'unread',
          lastMessage: 'こんにちは', lastMessageAt: '2026-12-01T00:00:00Z', unreadCount: 1,
          lineAccountId: 'account-a',
        }],
      })
    }
    if (url.pathname.startsWith('/api/chats/')) {
      const id = url.pathname.split('/').pop()
      if (id === 'friend-other') {
        return json({
          success: true,
          data: {
            id: 'friend-other', friendId: 'friend-other', friendName: '別の顧客',
            friendRealName: null, friendPictureUrl: null, operatorId: null, status: 'unread',
            messages: [], hasMore: false, nextCursor: null, tags: [], support: null,
          },
        })
      }
      return json({ success: false, error: 'Not found' }, chatGetStatus)
    }
    if (url.pathname.startsWith('/api/friends/')) {
      return json({ success: false, error: 'Not found' }, chatGetStatus)
    }
    if (url.pathname === '/api/support-emails') return json({ success: true, data: { items: [], total: 0 } })
    if (url.pathname === '/api/staff/me') return json({ success: true, data: { id: 'staff-1', role: 'owner', name: '担当者' } })
    return json({ success: true, data: [] })
  })
}

beforeEach(() => {
  fx.params = new URLSearchParams()
  fx.replace.mockReset()
  fx.calls.length = 0
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('受信箱のURL対象指定と異常系ガード', () => {
  it('不正な文字を含むfriend指定はAPIを呼ばず別人を開かず案内を出し、一覧へ戻るとURL指定を外す', async () => {
    fx.params = new URLSearchParams('friend=../bad/path')
    installFetch()

    const { container } = render(React.createElement(ChatsPage))
    await waitFor(() => {
      expect(container.textContent).toContain('URLの指定が正しくありません')
    })
    expect(container.textContent).toContain('会話を開けませんでした')
    expect(fx.calls.some((p) => p.includes('bad'))).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '受信箱の一覧へ戻る' }))
    expect(fx.replace).toHaveBeenCalled()
  })

  it('存在しないfriend指定では別の会話を自動選択せず案内を出し、別の会話を選ぶと案内を消す', async () => {
    fx.params = new URLSearchParams('friend=missing_friend_99')
    installFetch(404)

    const { container } = render(React.createElement(ChatsPage))
    await waitFor(() => {
      expect(container.textContent).toContain('存在しないか、見る権限がありません')
    })
    expect(container.textContent).toContain('会話を開けませんでした')
    expect(screen.getByRole('button', { name: '受信箱の一覧へ戻る' })).toBeTruthy()

    // 手動で別の会話を選ぶと古い案内が消える
    const otherChat = await screen.findByText('別の顧客')
    fireEvent.click(otherChat)
    await waitFor(() => {
      expect(container.textContent).not.toContain('会話を開けませんでした')
    })
  })
})
