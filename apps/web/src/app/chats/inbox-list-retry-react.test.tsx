// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import ChatsPage from './page'

/*
 * N-030: LINE一覧の取得に失敗したとき「もう一度お試しください」とだけ
 * 出ていて、直す手段がページ全体の再読み込みしかなかった。
 * 失敗した一覧の場所に再読み込みボタンを出し、同じ条件で取り直せる
 * ことを、本物の ChatsPage + 本物の api.ts + 握り潰した fetch で確かめる。
 */

const fixture = vi.hoisted(() => ({ accountId: 'account-a', params: new URLSearchParams() }))
vi.mock('next/link', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => fixture.params,
  usePathname: () => '/chats',
  useRouter: () => ({ push() {}, replace() {} }),
}))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({
  selectedAccountId: fixture.accountId, selectedAccount: { emailInboxEnabled: true }, loading: false,
}) }))

let root: Root
let host: HTMLDivElement
let calls: URL[]
let handler: (url: URL) => Promise<Response> | Response
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json' },
})
const linePayload = (names: string[] = []) => ({ success: true, data: names.map((name) => ({
  id: `chat-${name}`, friendId: `friend-${name}`, friendName: name, operatorId: 'operator-a',
  status: 'unread', isUnread: true, lastMessageAt: '2026-09-01T00:00:00.000Z',
  lastMessageContent: name, lastMessageType: 'text', lastMessageDirection: 'incoming',
})) })
const emailPayload = (names: string[] = []) => ({ success: true, data: names.map((name) => ({
  id: `email:${name}`, channel: 'email', emailSource: 'account', lineAccountId: 'account-a',
  connectionId: 'conn-a', threadId: `mail-${name}`, friendId: '', friendName: name, operatorId: null,
  status: 'unread', isUnread: true, canReply: false, revision: 1, lastMessageAt: '2026-09-01T00:00:00.000Z',
  lastMessageContent: name, lastMessageType: 'text', lastMessageDirection: 'incoming',
})) })
function base(url: URL) {
  if (url.pathname === '/api/account-email/account-a/connection') {
    return response({ success: true, data: { status: 'connected', connectionId: 'conn-a', canReply: false, checkedAt: '2026-09-01T00:00:00Z' } })
  }
  if (url.pathname === '/api/chats') return response(linePayload())
  if (url.pathname === '/api/support/inbox') return response({ success: true, data: { items: [], summary: { total: 0 } } })
  if (url.pathname === '/api/operators') return response({ success: true, data: [{ id: 'operator-a', name: '担当A' }] })
  if (url.pathname === '/api/chats/stats') return response({ success: true, data: {
    total: 0, unread: 0, assigneeUnread: [], waiting: 0, waitingOverAnHour: 0,
  } })
  return response({ success: true, data: [] })
}
const list = () => host.querySelector<HTMLElement>('[data-inbox-v4="conversation-list"]')!
const retryButton = () => [...host.querySelectorAll('button')]
  .find((item) => item.textContent?.trim() === 'もう一度読み込む')
async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}
async function eventually(check: () => void, timeout = 1000) {
  const started = Date.now()
  while (true) {
    try { check(); return } catch (error) {
      if (Date.now() - started >= timeout) throw error
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)) })
    }
  }
}
beforeEach(() => {
  calls = []; handler = base
  fixture.accountId = 'account-a'; fixture.params = new URLSearchParams()
  const values = new Map<string, string>()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, String(value)) },
    removeItem: (key: string) => { values.delete(key) },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    calls.push(url)
    return handler(url)
  }))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

test('LINE一覧の失敗は一覧の中に再読み込みボタンつきで出る', async () => {
  handler = (url) => url.pathname === '/api/chats'
    ? response({ success: false, error: 'server exploded' }, 503)
    : base(url)
  await act(async () => root.render(<ChatsPage />))
  await settle()
  await eventually(() => expect(retryButton()).toBeTruthy())
  expect(list().textContent).toContain('LINE の会話とInstagram の会話とメールを読み込めませんでした。')
  // APIの内部文言はそのまま出さない
  expect(list().textContent).not.toContain('server exploded')
  // 0件表示に化けない
  expect(list().querySelector('[data-inbox-list-state="empty"]')).toBeNull()
})

test('再読み込みボタンで同じ条件の一覧を取り直し、成功したら失敗行が消える', async () => {
  let fail = true
  handler = (url) => {
    if (url.pathname === '/api/chats') {
      return fail ? response({ success: false }, 503) : response(linePayload(['田中']))
    }
    return base(url)
  }
  await act(async () => root.render(<ChatsPage />))
  await settle()
  await eventually(() => expect(retryButton()).toBeTruthy())
  expect(list().textContent).not.toContain('田中')

  fail = false
  await act(async () => { retryButton()!.click() })
  await settle()
  await eventually(() => expect(list().textContent).toContain('田中'))
  expect(retryButton()).toBeUndefined()
  expect(list().textContent).not.toContain('読み込めませんでした。')
  // 取り直しのリクエストが実際に出ている
  expect(calls.filter((url) => url.pathname === '/api/chats').length).toBeGreaterThanOrEqual(2)
})

test.each(['all', 'email'])('メール接続確認の失敗は共通の知らせで示し、同じ経路を読み直せる（%s）', async channel => {
  fixture.params = new URLSearchParams(`channel=${channel}`)
  let fail = true
  handler = url => {
    if (url.pathname === '/api/account-email/account-a/connection' && fail) return response({ success: false }, 503)
    return base(url)
  }
  await act(async () => root.render(<ChatsPage />))
  await eventually(() => expect(retryButton()).toBeTruthy())
  expect(list().textContent).toContain('メールを読み込めませんでした。')
  expect(list().querySelector('[data-inbox-list-state="empty"]')).toBeNull()
  const before = calls.filter(url => url.pathname === '/api/account-email/account-a/connection').length
  fail = false
  await act(async () => { retryButton()!.click() })
  await eventually(() => expect(retryButton()).toBeUndefined())
  expect(calls.filter(url => url.pathname === '/api/account-email/account-a/connection')).toHaveLength(before + 1)
  expect(list().textContent).not.toContain('メールを読み込めませんでした。')
})

test('LINE とメールの両方が失敗しても知らせは1つで、押せばメールも読み直す', async () => {
  let fail = true
  handler = (url) => {
    if (fail && (url.pathname === '/api/chats' || url.pathname === '/api/account-email/account-a/connection')) return response({ success: false }, 503)
    return base(url)
  }
  await act(async () => root.render(<ChatsPage />))
  await settle()
  await eventually(() => expect(retryButton()).toBeTruthy())
  expect(list().querySelectorAll('[role="alert"]').length).toBe(1)
  const emailCalls = () => calls.filter((url) => url.pathname === '/api/account-email/account-a/connection').length
  const before = emailCalls()

  fail = false
  await act(async () => { retryButton()!.click() })
  await settle()
  await eventually(() => expect(retryButton()).toBeUndefined())
  expect(emailCalls()).toBeGreaterThan(before)
})

test('メールだけ見ている画面ではLINE一覧の失敗行を出さない', async () => {
  fixture.params = new URLSearchParams('channel=email')
  handler = (url) => url.pathname === '/api/chats' && url.searchParams.get('channel') !== 'email'
    ? response({ success: false }, 503)
    : base(url)
  await act(async () => root.render(<ChatsPage />))
  await settle()
  await eventually(() => expect(
    list().querySelector('[data-inbox-list-state="empty"], [data-inbox-list-state="filtered-empty"], [role="alert"]'),
  ).toBeTruthy())
  expect(retryButton()).toBeUndefined()
  expect(list().textContent).not.toContain('LINE の会話を読み込めませんでした。')
})

test('接続確認後のメール一覧の失敗は一覧で知らせ、同じ条件で取り直して回復する', async () => {
  fixture.params = new URLSearchParams('channel=email&status=unread')
  let fail = true
  handler = (url) => {
    if (url.pathname === '/api/chats' && url.searchParams.get('channel') === 'email') {
      return fail ? response({ success: false, error: 'email list down' }, 503) : response(emailPayload(['佐藤メール']))
    }
    return base(url)
  }
  await act(async () => root.render(<ChatsPage />))
  await settle()
  await eventually(() => expect(retryButton()).toBeTruthy())
  expect(list().textContent).toContain('メールを読み込めませんでした。')
  expect(list().textContent).not.toContain('email list down')
  expect(list().querySelector('[data-inbox-list-state="empty"]')).toBeNull()
  const emailListCalls = () => calls.filter((url) => url.pathname === '/api/chats' && url.searchParams.get('channel') === 'email')
  const before = emailListCalls().length
  expect(before).toBeGreaterThanOrEqual(1)
  expect(emailListCalls().at(-1)?.searchParams.get('status')).toBe('unread')

  fail = false
  await act(async () => { retryButton()!.click() })
  await settle()
  await eventually(() => expect(list().textContent).toContain('佐藤メール'))
  expect(retryButton()).toBeUndefined()
  expect(list().textContent).not.toContain('メールを読み込めませんでした。')
  expect(emailListCalls().length).toBe(before + 1)
  expect(emailListCalls().at(-1)?.searchParams.get('status')).toBe('unread')
  expect(emailListCalls().at(-1)?.searchParams.get('lineAccountId')).toBe('account-a')
})

test('接続確認後のメール一覧が不正データのときも失敗として扱い、再読み込みで回復する', async () => {
  fixture.params = new URLSearchParams('channel=email')
  let malformed = true
  handler = (url) => {
    if (url.pathname === '/api/chats' && url.searchParams.get('channel') === 'email') {
      return malformed ? response({ success: true, data: null }, 200) : response(emailPayload(['高橋メール']))
    }
    return base(url)
  }
  await act(async () => root.render(<ChatsPage />))
  await settle()
  await eventually(() => expect(retryButton()).toBeTruthy())
  expect(list().textContent).toContain('メールを読み込めませんでした。')
  expect(list().querySelector('[data-inbox-list-state="empty"]')).toBeNull()

  malformed = false
  await act(async () => { retryButton()!.click() })
  await settle()
  await eventually(() => expect(list().textContent).toContain('高橋メール'))
  expect(retryButton()).toBeUndefined()
  expect(list().textContent).not.toContain('メールを読み込めませんでした。')
})

test('同条件の読み直しでは会話を残し、遅い更新だけ「更新中」を出す', async () => {
  handler = url => url.pathname === '/api/chats' ? response(linePayload(['残して読む会話'])) : base(url)
  await act(async () => root.render(<ChatsPage />))
  await eventually(() => expect(list().textContent).toContain('残して読む会話'))
  let complete!: (value: Response) => void
  handler = url => url.pathname === '/api/chats' ? new Promise(resolve => { complete = resolve }) : base(url)
  const { UNANSWERED_REFRESH_EVENT } = await import('@/lib/events')
  act(() => window.dispatchEvent(new Event(UNANSWERED_REFRESH_EVENT)))
  await settle()
  expect(list().textContent).toContain('残して読む会話')
  expect(list().querySelector('[data-inbox-list-state="loading"]')).toBeNull()
  await eventually(() => expect(list().textContent).toContain('更新中'))
  await act(async () => complete(response(linePayload(['更新した会話']))))
  await eventually(() => expect(list().textContent).toContain('更新した会話'))
})

test('最初の一覧が遅いときは、読み上げの文を残したまま0.3秒後に行の形の骨組みを出す', async () => {
  let complete!: (value: Response) => void
  handler = url => url.pathname === '/api/chats' ? new Promise(resolve => { complete = resolve }) : base(url)
  await act(async () => root.render(<ChatsPage />))
  await settle()
  const loading = list().querySelector('[data-inbox-list-state="loading"]')
  expect(loading?.getAttribute('role')).toBe('status')
  expect(loading?.querySelector('.sr-only')?.textContent).toBe('会話を読み込んでいます…')
  expect(loading?.querySelector('[data-skeleton-reserve] [data-skeleton]')).not.toBeNull()
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 330)) })
  const shown = list().querySelector('[data-inbox-list-state="loading"]')
  expect(shown?.querySelector('[data-skeleton-reserve]')).toBeNull()
  expect(shown?.querySelector('[data-skeleton]')).not.toBeNull()
  await act(async () => complete(response(linePayload(['届いた会話']))))
  await eventually(() => expect(list().textContent).toContain('届いた会話'))
  expect(list().querySelector('[data-inbox-list-state="loading"]')).toBeNull()
})
