// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { accountEmailFixtures } from '@line-crm/shared'
import { contrastRatio, installSharedStyles } from '@/components/shared/shared-style-test-support'
import badgeStyles from '@/components/shared/status-badge.module.css'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import InstagramInbox from './instagram-inbox'
import ChatsPage from './screen'
import StoreEmailInbox from './store-email-inbox'
let removeBadgeStyles: () => void
beforeAll(async () => { removeBadgeStyles = await installSharedStyles([['status-badge', badgeStyles]]) })
afterAll(() => removeBadgeStyles?.())
const nav = vi.hoisted(() => ({ query: '', accountId: 'A', push: vi.fn(), replace: vi.fn() }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(nav.query), usePathname: () => '/chats', useRouter: () => ({ push: nav.push, replace: nav.replace }) }))
vi.mock('./inbox-reply-composer', () => ({ default: ({ messageContent, setMessageContent }: { messageContent: string; setMessageContent: (value: string) => void }) => <textarea aria-label="LINE下書き" value={messageContent} onChange={event => setMessageContent(event.target.value)} /> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: nav.accountId, selectedAccount: { id: nav.accountId }, loading: false, refreshAccounts: vi.fn() }) }))
const success = (data: unknown, extra = {}) => new Response(JSON.stringify({ success: true, data, ...extra }), { headers: { 'Content-Type': 'application/json' } })
const email = accountEmailFixtures('A')
let deadlineRows = false
let deadlineEnabled = false
const rows = () => {
  const common = { id: 'opaque', lineAccountId: nav.accountId, status: 'unread', revision: 1, operatorId: null, friendPictureUrl: null, isUnread: true, lastMessageDirection: 'incoming', lastMessageType: 'text', lastMessageAt: new Date().toISOString(), createdAt: new Date().toISOString(), lastMessageContent: '見本のメッセージ' }
  if (deadlineRows) return [
    { ...common, id: 'done', channel: 'line', friendId: 'done', friendName: '対応済みの相手', status: 'resolved', slaState: 'overdue', slaDueAt: new Date(Date.now() - 60000).toISOString() },
    { ...common, id: 'waiting', channel: 'line', friendId: 'waiting', friendName: '未対応の相手', slaState: 'overdue', slaDueAt: new Date(Date.now() - 60000).toISOString() },
  ]
  return [
    { ...common, channel: 'line', friendId: 'line-sender', friendName: 'LINEの相手' },
    { ...common, channel: 'instagram', instagramId: 'business', friendId: 'ig-sender', friendName: 'IGの相手' },
    { ...common, channel: 'email', friendId: '', friendName: 'メールの相手', emailSource: 'account', threadId: email.thread.thread.id, connectionId: email.thread.connectionId, canReply: false },
  ]
}
let requests: { url: URL; method: string }[]
let nextPage: boolean
let failList: boolean
beforeEach(() => {
  deadlineRows = false; deadlineEnabled = false; nav.query = ''; nav.accountId = 'A'; nav.push.mockReset(); nav.replace.mockReset(); requests = []; nextPage = false; failList = false
  clearApiReadCache(); forgetStaffIdentity()
  vi.stubGlobal('ResizeObserver', undefined)
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('1440'), addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', async (input: string | URL, options?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost'); const method = options?.method ?? 'GET'; requests.push({ url, method })
    if (url.pathname === '/api/staff/me') return success({ id: 'staff', role: 'owner', accountScope: 'all', readOnly: false })
    if (url.pathname === '/api/chats') {
      if (failList) return new Response(JSON.stringify({ success: false, error: 'offline' }), { status: 503 })
      const channel = url.searchParams.get('channel') ?? 'all'
      const list = url.searchParams.has('q') ? [] : rows().filter(row => channel === 'all' || row.channel === channel)
      return success(nextPage && url.searchParams.has('beforeId') ? [...list, { ...list[0], id: 'older', friendId: 'older', friendName: '前の会話' }] : list,
        { nextCursor: nextPage && !url.searchParams.has('beforeId') ? { beforeAt: '2026-12-11T00:00:00Z', beforeId: 'opaque-cursor', ...(url.searchParams.get('sort') === 'unread_first' ? { beforeUnread: '0' } : {}) } : null })
    }
    if (url.pathname === '/api/chats/opaque' && method === 'GET') return success({ ...rows()[0], isAttention: false, notes: null, messages: [], total: 0, hasMoreMessages: false })
    if (url.pathname === '/api/instagram/inbox-status') return success({ state: 'ready' })
    if (url.pathname === '/api/instagram/inbox') return success({ conversations: [{ id: 'ig-row', channel: 'instagram', lineAccountId: nav.accountId, instagramId: 'business', instagramUsername: 'shop', friendId: 'ig-sender', friendName: 'IG専用一覧の相手', lastMessageContent: '営業時間を確認したいです', lastMessageAt: new Date().toISOString(), lastMessageDirection: 'incoming', isUnread: true }], total: 1, nextCursor: null })
    if (url.pathname.endsWith('/connection') && url.pathname.includes('/account-email/')) return success(email.connected)
    if (url.pathname.endsWith('/inbox') && url.pathname.includes('/account-email/')) return success(email.inbox)
    if (url.pathname.includes('/account-email/') && url.pathname.includes('/threads/') && method === 'GET') return success(email.thread)
    if (url.pathname === '/api/instagram/conversations/ig-sender') return success({ messages: [{ id: 'incoming', direction: 'incoming', content: 'Instagram本文', createdAt: new Date().toISOString() }], replyState: 'ready', pendingReply: null, lateEchoNotice: null, reconciliationWarning: null })
    if (url.pathname === '/api/chats/quick-counts') return success({ all: 3, reply: 3, overdue: 0, line: { all: 1, reply: 1, overdue: 0 }, instagram: { all: 1, reply: 1, overdue: 0 }, email: { all: 1, reply: 1, overdue: 0 } })
    if (url.pathname === '/api/chats/stats') return success({ total: 3, unread: 3, assigneeUnread: [] })
    if (url.pathname === '/api/inbox/routing-settings') return success({ enabled: deadlineEnabled })
    if (method !== 'GET') return success({})
    return success([])
  })
})
afterEach(() => { cleanup(); clearApiReadCache(); forgetStaffIdentity(); vi.unstubAllGlobals() })
it('すべては3経路を1本のAPIから読み、メールの別一覧と共有メールを取得しない', async () => {
  render(<ChatsPage />)
  const list = await screen.findByRole('button', { name: 'メールの相手' })
  expect(list).toBeTruthy()
  expect(screen.getByRole('button', { name: 'IGの相手' })).toBeTruthy()
  const request = requests.find(row => row.url.pathname === '/api/chats')!
  expect(request.url.searchParams.get('channel')).toBe('all')
  expect(request.url.searchParams.get('sort')).toBe('latest')
  expect(requests.some(row => row.url.pathname.includes('/api/support/'))).toBe(false)
  expect(requests.some(row => row.url.pathname.endsWith('/inbox') && row.url.pathname.includes('/account-email/'))).toBe(false)
})
it('同じIDでもIG・メールは各専用口で開き、LINEの友だちとして取得しない', async () => {
  render(<ChatsPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'IGの相手' }))
  await screen.findByText('Instagram本文')
  expect(requests.some(row => row.url.pathname === '/api/chats/opaque' || row.url.pathname.includes('/friends/ig-sender'))).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'メールの相手' }))
  await screen.findByText(email.thread.messages[0].body_text)
  expect(requests.some(row => row.url.pathname.includes('/api/support/'))).toBe(false)
})
it.each(['latest', 'unread_first'])('%sの実API形式のカーソルでページ追加しても他経路を消さず、重複しない', async sort => {
  nav.query = `channel=all&sort=${sort}`
  nextPage = true
  render(<ChatsPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'さらに読み込む' }, { timeout: 10_000 }))
  await screen.findByRole('button', { name: '前の会話' }, { timeout: 10_000 })
  fireEvent.click(screen.getByRole('button', { name: 'IGの相手' }))
  await screen.findByText('Instagram本文')
  const list = document.querySelector('[data-inbox-v4="conversation-list"]') as HTMLElement
  expect(within(list).getByRole('button', { name: '前の会話' })).toBeTruthy()
  expect(within(list).getAllByRole('button', { name: 'メールの相手' })).toHaveLength(1)
  expect(within(list).getAllByRole('button', { name: 'IGの相手' })).toHaveLength(1)
  const nextRequest = requests.find(row => row.url.searchParams.get('beforeId') === 'opaque-cursor')!
  expect(nextRequest).toBeTruthy()
  expect(nextRequest.url.searchParams.get('beforeUnread')).toBe(sort === 'unread_first' ? '0' : null)
})

it('混在一覧の取得失敗を3経路の0件にせず、読み直しを案内する', async () => {
  failList = true
  render(<ChatsPage />)
  expect(await screen.findByText(/LINE.*Instagram.*メール.*読み込めませんでした/)).toBeTruthy()
  expect(screen.queryByText('まだ会話がありません')).toBeNull()
})

it('タブでIG・メールへ切り替えて戻ってもLINEの下書きを保持する', async () => {
  const view = render(<ChatsPage />)
  fireEvent.click((await screen.findByText('LINEの相手')).closest('button')!)
  const input = await screen.findByRole('textbox', { name: 'LINE下書き' })
  fireEvent.change(input, { target: { value: 'まだ送っていない返信' } })
  nav.query = 'channel=instagram'; view.rerender(<ChatsPage />)
  await screen.findByRole('button', { name: 'IGの相手' })
  expect(screen.queryByText('LINEの相手')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'IGの相手' }))
  await screen.findByText('Instagram本文')
  nav.query = 'channel=email'; view.rerender(<ChatsPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'メールの相手' }))
  await screen.findByText(email.thread.messages[0].body_text)
  nav.query = 'channel=line'; view.rerender(<ChatsPage />)
  fireEvent.click((await screen.findByText('LINEの相手')).closest('button')!)
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'LINE下書き' }) as HTMLTextAreaElement).value).toBe('まだ送っていない返信'))
  expect(requests.filter(row => row.method === 'POST' && row.url.pathname.endsWith('/send'))).toHaveLength(0)
})
it('URLのIG相手が一覧の先頭ページに無くても明示した組で専用口を開く', async () => {
  nav.query = 'channel=line&igAccount=business&igSender=ig-sender'
  const view = render(<ChatsPage />)
  await screen.findByText('LINEの相手')
  nav.query = 'channel=instagram&igAccount=business&igSender=ig-sender&q=先頭にはない'
  view.rerender(<ChatsPage />)
  await screen.findByText('Instagram本文')
  expect(requests.some(row => row.url.pathname.includes('/friends/ig-sender'))).toBe(false)
})

it('同じ期限超過でも対応済みには札を出さず、未読と未対応の説明を開ける', async () => {
  deadlineRows = true
  render(<ChatsPage />)
  const done = await screen.findByRole('button', { name: '対応済みの相手' })
  const waiting = await screen.findByRole('button', { name: '未対応の相手' })
  expect(done.querySelector('[data-sla-badge]')).toBeNull()
  expect(waiting.querySelector('[data-sla-badge="danger"]')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '未読・未対応・期限の説明' }))
  expect(screen.getByRole('note').textContent).toContain('自分がまだ読んでいない会話')
  expect(screen.getByRole('note').textContent).toContain('読んでも対応状況は変わりません')
  expect(screen.getByRole('note').textContent).toContain('件数は一致するとは限りません')
})

it('期限を使う店でも対応済みを急ぎの会話より後ろへ置き、期限超過には含めない', async () => {
  deadlineRows = true; deadlineEnabled = true; nav.query = 'channel=line'
  render(<ChatsPage />)
  await screen.findByText('並び順：期限が近い順（過ぎた物が先）')
  await screen.findByRole('button', { name: '対応済みの相手' })
  const names = () => [...document.querySelectorAll('button[aria-labelledby^="chat-row-name-"]')].map(row => row.getAttribute('aria-labelledby'))
  expect(names()).toEqual(['chat-row-name-waiting', 'chat-row-name-done'])
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  fireEvent.click(await screen.findByRole('button', { name: '期限で絞り込む' }))
  fireEvent.click((await screen.findByRole('option', { name: /期限超過/ })).querySelector('button')!)
  await waitFor(() => expect(names()).toEqual(['chat-row-name-waiting']))
})

it('すべて・各経路タブ・専用一覧のどの場所でも経路の札を同じ色の組で描画する', async () => {
  const view = render(<ChatsPage />)
  await screen.findByRole('button', { name: 'メールの相手' })

  const allLine = screen.getByLabelText('受信経路：LINE')
  const allIg = screen.getByLabelText('受信経路：Instagram')
  const allMail = screen.getByLabelText('受信経路：メール')
  expect(allLine.getAttribute('data-tone')).toBe('success')
  expect(allIg.getAttribute('data-tone')).toBe('instagram')
  expect(allMail.getAttribute('data-tone')).toBe('neutral')

  const baseColors = {
    line: { color: getComputedStyle(allLine).color, bg: getComputedStyle(allLine).backgroundColor },
    instagram: { color: getComputedStyle(allIg).color, bg: getComputedStyle(allIg).backgroundColor },
    email: { color: getComputedStyle(allMail).color, bg: getComputedStyle(allMail).backgroundColor },
  }
  for (const pair of Object.values(baseColors)) {
    expect(contrastRatio(pair.color, pair.bg)).toBeGreaterThanOrEqual(4.5)
  }

  for (const [channel, label, tone, expected] of [
    ['line', '受信経路：LINE', 'success', baseColors.line],
    ['instagram', '受信経路：Instagram', 'instagram', baseColors.instagram],
    ['email', '受信経路：メール', 'neutral', baseColors.email],
  ] as const) {
    nav.query = `channel=${channel}`
    view.rerender(<ChatsPage />)
    const badge = await screen.findByLabelText(label)
    expect(badge.getAttribute('data-tone')).toBe(tone)
    expect(getComputedStyle(badge).color).toBe(expected.color)
    expect(getComputedStyle(badge).backgroundColor).toBe(expected.bg)
  }
  view.unmount()

  nav.query = 'channel=instagram'
  const igView = render(<InstagramInbox />)
  const igBadge = await screen.findByLabelText('受信経路：Instagram')
  expect(igBadge.getAttribute('data-tone')).toBe('instagram')
  expect(getComputedStyle(igBadge).color).toBe(baseColors.instagram.color)
  expect(getComputedStyle(igBadge).backgroundColor).toBe(baseColors.instagram.bg)
  igView.unmount()

  nav.query = 'channel=email'
  const mailView = render(<StoreEmailInbox />)
  const mailBadge = await screen.findByLabelText('受信経路：メール')
  expect(mailBadge.getAttribute('data-tone')).toBe('neutral')
  expect(getComputedStyle(mailBadge).color).toBe(baseColors.email.color)
  expect(getComputedStyle(mailBadge).backgroundColor).toBe(baseColors.email.bg)
  mailView.unmount()
})

it('Instagramタブの一覧と会話の見出しに @ユーザー名 とプロフィール写真を出し、検索欄でユーザー名を探せる', async () => {
  vi.stubGlobal('fetch', async (input: string | URL, options?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost'); const method = options?.method ?? 'GET'; requests.push({ url, method })
    if (url.pathname === '/api/staff/me') return success({ id: 'staff', role: 'owner', accountScope: 'all', readOnly: false })
    if (url.pathname === '/api/instagram/inbox-status') return success({ state: 'ready' })
    if (url.pathname === '/api/chats') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase()
      const igRows = [
        {
          id: 'ig-1',
          channel: 'instagram',
          lineAccountId: 'A',
          instagramId: 'business',
          friendId: '9001',
          friendName: '@sakura_pet',
          friendPictureUrl: 'https://cdn.example.test/sakura.jpg',
          status: 'unread',
          revision: 0,
          operatorId: null,
          isUnread: true,
          lastMessageDirection: 'incoming',
          lastMessageType: 'text',
          lastMessageAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
          lastMessageContent: '予約したいです',
        },
        {
          id: 'ig-2',
          channel: 'instagram',
          lineAccountId: 'A',
          instagramId: 'business',
          friendId: '9002',
          friendName: 'Instagramユーザー',
          friendPictureUrl: null,
          status: 'unread',
          revision: 0,
          operatorId: null,
          isUnread: false,
          lastMessageDirection: 'incoming',
          lastMessageType: 'text',
          lastMessageAt: new Date(Date.now() - 60000).toISOString(),
          createdAt: new Date(Date.now() - 60000).toISOString(),
          lastMessageContent: '質問です',
        },
      ].filter(row => !q || row.friendName.toLowerCase().includes(q))
      return success(igRows, { nextCursor: null })
    }
    if (url.pathname === '/api/instagram/conversations/9001') {
      return success({
        messages: [{ id: 'm1', direction: 'incoming', content: '予約したいです', createdAt: new Date().toISOString() }],
        replyState: 'ready',
        friendName: '@sakura_pet',
        friendPictureUrl: 'https://cdn.example.test/sakura.jpg',
        pendingReply: null,
        lateEchoNotice: null,
        reconciliationWarning: null,
      })
    }
    if (url.pathname === '/api/chats/quick-counts') return success({ all: 2, reply: 1, overdue: 0, line: { all: 0, reply: 0, overdue: 0 }, instagram: { all: 2, reply: 1, overdue: 0 }, email: { all: 0, reply: 0, overdue: 0 } })
    if (url.pathname === '/api/chats/stats') return success({ total: 2, unread: 1, assigneeUnread: [] })
    if (url.pathname === '/api/inbox/routing-settings') return success({ enabled: false })
    if (method !== 'GET') return success({})
    return success([])
  })

  nav.query = 'channel=instagram'
  const { container } = render(<ChatsPage />)
  const sakuraRow = await screen.findByRole('button', { name: '@sakura_pet' })
  const fallbackRow = screen.getByRole('button', { name: 'Instagramユーザー' })
  expect(sakuraRow.querySelector('[data-avatar="image"] img')?.getAttribute('src')).toBe('https://cdn.example.test/sakura.jpg')
  expect(fallbackRow.querySelector('[data-avatar="initials"]')?.textContent).toBe('I')

  fireEvent.click(sakuraRow)
  await waitFor(() => {
    const head = container.querySelector('[data-inbox-v8="conversation-head"]') as HTMLElement
    expect(head?.textContent).toContain('@sakura_pet')
    expect(head?.querySelector('[data-avatar="image"] img')?.getAttribute('src')).toBe('https://cdn.example.test/sakura.jpg')
  })

  const searchInput = screen.getByRole('searchbox', { name: '名前・メールアドレス・内容で検索' })
  fireEvent.change(searchInput, { target: { value: 'sakura' } })
  await waitFor(() => {
    expect(requests.some(row => row.url.pathname === '/api/chats' && row.url.searchParams.get('q') === 'sakura')).toBe(true)
    expect(screen.getByRole('button', { name: '@sakura_pet' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Instagramユーザー' })).toBeNull()
  })
})
