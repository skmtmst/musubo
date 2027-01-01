// @vitest-environment happy-dom
/*
 * 電話の画面の「対応」（/m/todo）。
 * - 返事を待っているトーク（受信箱の未対応）と、まだ読んでいないエラーのお知らせをカード 1 列で出す。
 * - 受信箱を見る権限が無い人にはトークの段を出さない（口も呼ばない）。
 * - /m に当たる画面が無いお知らせは PC の画面で開く。押すと既読を付ける。
 * - 段ごとの失敗は 0 件と分けて出す。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  canView: true,
  chatStatus: 200,
  calls: [] as string[],
}))

vi.mock('next/link', () => ({
  default: ({ href, children, onClick, ...props }: { href: string; children: React.ReactNode; onClick?: () => void }) => (
    <a href={href} onClick={(event) => { event.preventDefault(); onClick?.() }} {...props}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/m/todo',
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
}))
vi.mock('@/components/auth-guard', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('@/contexts/account-context', () => ({
  AccountProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useOptionalAccount: () => null,
  useAccount: () => ({
    accounts: [{ id: 'account-a', name: '店A', displayName: '店A', iconUrl: null, pictureUrl: null, basicId: null }],
    selectedAccountId: 'account-a',
    setSelectedAccountId() {},
    loading: false,
  }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'staff',
}))
vi.mock('@/lib/staff-capability', () => ({
  canViewFeature: () => fixture.canView,
  canEditFeature: () => fixture.canView,
}))

import MobileShell from '@/components/mobile/mobile-shell'
import MobileTodoScreen from './todo-screen'

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

const notices = [
  { id: 'n-1', eventType: 'broadcast_failed', category: 'error', title: '配信が止まりました', body: '5 件に届きませんでした', metadata: null, isRead: false, createdAt: '2026-10-26T01:00:00.000Z' },
  { id: 'n-2', eventType: 'broadcast_failed', category: 'error', title: '既に読んだエラー', body: '', metadata: null, isRead: true, createdAt: '2026-10-25T01:00:00.000Z' },
]

function responseFor(url: URL, init?: RequestInit): Response {
  fixture.calls.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)
  if (url.pathname === '/api/chats') {
    return fixture.chatStatus === 200
      ? json({ success: true, data: [{ id: 'friend-a', friendId: 'friend-a', friendName: '山田', status: 'unread', isUnread: true, lastMessageAt: '2026-10-26T01:00:00.000Z', lastMessageContent: '予約できますか', lastMessageType: 'text', lastMessageDirection: 'incoming' }] })
      : json({ success: false, error: 'boom' }, fixture.chatStatus)
  }
  if (url.pathname === '/api/notifications/center') return json({ success: true, data: { items: notices, counts: { all: 2, error: 2, update: 0, unread: 1 }, unreadCount: 1 } })
  if (url.pathname === '/api/inbox/unanswered/count') return json({ success: true, data: { total: 1, byAccount: [] } })
  if (url.pathname === '/api/auth/session') return json({ success: true, data: { impersonation: null } })
  return json({ success: true, data: null })
}

async function eventually(check: () => void, timeout = 2_000): Promise<void> {
  const started = Date.now()
  while (true) {
    try { check(); return } catch (error) {
      if (Date.now() - started >= timeout) throw error
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    }
  }
}

describe('電話の画面の対応', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(fixture, { canView: true, chatStatus: 200, calls: [] })
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} })
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => responseFor(new URL(String(input), 'http://localhost'), init))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const show = async () => { await act(async () => root.render(<MobileShell><MobileTodoScreen /></MobileShell>)) }

  it('お知らせの相対時刻は開いたまま1分ごとに進む', async () => {
    let refresh: (() => void) | undefined
    vi.spyOn(window, 'setInterval').mockImplementation(((callback: TimerHandler, delay?: number) => { if (delay === 60_000) refresh = callback as () => void; return 1 }) as typeof window.setInterval)
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-26T01:00:30.000Z'))
    await show()
    await eventually(() => expect(host.textContent).toContain('配信が止まりました'))
    const time = host.querySelector('a[aria-label="配信が止まりました（PC の画面で開く）"] time')!
    expect(time.textContent).toBe('たった今')
    now.mockReturnValue(Date.parse('2026-10-26T01:01:30.000Z'))
    await act(async () => { refresh?.() })
    expect(time.textContent).toBe('1分前')
  })

  it('返事を待っているトークと、まだ読んでいないエラーだけをカードで出す', async () => {
    await show()
    await eventually(() => expect(host.querySelector('a[href="/m/chats?friend=friend-a"]')).not.toBeNull())
    expect(fixture.calls.some((call) => call.startsWith('GET /api/chats?') && call.includes('status=unread') && call.includes('lineAccountId=account-a'))).toBe(true)
    expect(host.textContent).toContain('配信が止まりました')
    expect(host.textContent).not.toContain('既に読んだエラー')
  })

  it('新しい既読エラーが20件あっても、その後の未読エラーを表示する', async () => {
    const errors = [
      ...Array.from({ length: 20 }, (_, index) => ({ ...notices[0], id: `read-${index}`, title: `既読のエラー${index}`, isRead: true })),
      { ...notices[0], id: 'unread-21', title: '21件目の未読エラー', isRead: false },
    ]
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname !== '/api/notifications/center') return responseFor(url, init)
      fixture.calls.push(`GET ${url.pathname}${url.search}`)
      const filtered = url.searchParams.get('unread') === '1' ? errors.filter((item) => !item.isRead) : errors
      const limit = Number(url.searchParams.get('limit') ?? 20)
      const offset = Number(url.searchParams.get('offset') ?? 0)
      return json({ success: true, data: { items: filtered.slice(offset, offset + limit), total: filtered.length, counts: { all: 21, error: 21, update: 0, unread: 1 }, unreadCount: 1 } })
    })
    await show()
    await eventually(() => expect(host.textContent).toContain('21件目の未読エラー'))
    expect(host.textContent).not.toContain('既読のエラー')
    const request = fixture.calls.find((call) => call.startsWith('GET /api/notifications/center?'))!
    const params = new URL(request.slice(4), 'http://localhost').searchParams
    expect(params.get('lineAccountId')).toBe('account-a')
    expect(params.get('category')).toBe('error')
    expect(params.get('unread')).toBe('1')
    expect(params.get('limit')).toBe('20')
    expect(params.get('offset')).toBe('0')
  })

  it('/m に無い行き先のお知らせは PC の画面で開き、押すと既読を付ける', async () => {
    await show()
    const card = await (async () => {
      await eventually(() => expect(host.querySelector('a[aria-label="配信が止まりました（PC の画面で開く）"]')).not.toBeNull())
      return host.querySelector<HTMLAnchorElement>('a[aria-label="配信が止まりました（PC の画面で開く）"]')!
    })()
    expect(card.getAttribute('href')?.startsWith('/m')).toBe(false)
    expect(card.textContent).toContain('PC の画面で開く')
    await act(async () => { card.click() })
    await eventually(() => expect(fixture.calls).toContain('POST /api/notifications/center/n-1/read'))
  })

  it('受信箱を見る権限が無い人にはトークの段を出さず、口も呼ばない', async () => {
    fixture.canView = false
    await show()
    await eventually(() => expect(host.textContent).toContain('配信が止まりました'))
    expect(host.textContent).not.toContain('返事を待っているトーク')
    expect(fixture.calls.some((call) => call.startsWith('GET /api/chats?'))).toBe(false)
  })

  it('トークが読めない時は 0 件と言わず、失敗ともう一度試すを出す', async () => {
    fixture.chatStatus = 500
    await show()
    await eventually(() => expect(host.textContent).toContain('トークを読み込めませんでした'))
    expect(host.textContent).not.toContain('返事を待っているトークはありません')
  })
})
