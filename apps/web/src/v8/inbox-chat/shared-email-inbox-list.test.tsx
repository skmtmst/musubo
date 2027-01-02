// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import type { EmailInboxItem } from './inbox-model'

const nav = vi.hoisted(() => ({ history: [''], rerender: null as null | (() => void) }))
vi.mock('next/navigation', () => {
  const go = (mode: 'push' | 'replace') => (url: string) => {
    const search = new URL(url, 'http://localhost').search.slice(1)
    if (mode === 'push') nav.history.push(search); else nav.history[nav.history.length - 1] = search
    nav.rerender?.()
  }
  const router = { push: go('push'), replace: go('replace'), prefetch() {}, back() {}, refresh() {} }
  return { usePathname: () => '/hq/inbox', useSearchParams: () => new URLSearchParams(nav.history.at(-1)), useRouter: () => router }
})
vi.mock('@/components/support/email-thread', () => ({
  default: ({ threadId, onOpened, onChanged }: { threadId: string; onOpened: () => void; onChanged: () => void }) =>
    <section aria-label="開いている会話">{threadId}<button onClick={onOpened}>本文が開いた</button><button onClick={onChanged}>対応を変えた</button></section>,
}))
import SharedEmailInbox from './shared-email-inbox'

type Row = Partial<EmailInboxItem> & { threadId: string }
const row = (value: Row): EmailInboxItem => ({
  id: `email:${value.threadId}`, customerName: value.threadId, subject: '相談', preview: '本文', status: 'unread', revision: 1,
  lastIncomingAt: '2026-12-30T01:00:00.000Z', isUnread: true, unreadCount: 1, ...value,
})
type Reply = (query: URLSearchParams) => Promise<Response> | Response
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } })
const page = (items: EmailInboxItem[], total = items.length) => json({ success: true, data: { items, summary: { total } } })
let inbox: Reply
let asked: string[]

beforeEach(() => {
  nav.history = ['']; nav.rerender = null; asked = []
  clearApiReadCache(); forgetStaffIdentity()
  rememberStaffIdentity({ id: 'hq-owner', name: '統括', role: 'owner', accountScope: 'all', readOnly: false, permissionKeys: [], isActive: true } as unknown as StaffMember)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const url = new URL(String(input), 'http://localhost')
    if (url.pathname === '/api/support/inbox') { asked.push(url.search.slice(1)); return inbox(url.searchParams) }
    if (url.pathname === '/api/operators') return json({ success: true, data: [{ id: 'staff:sato', name: '佐藤' }] })
    return json({ success: true, data: {} })
  })
})
afterEach(() => { cleanup(); clearApiReadCache(); forgetStaffIdentity(); vi.unstubAllGlobals() })

function open(search = '') {
  nav.history = [search]
  const view = render(<SharedEmailInbox />)
  nav.rerender = () => act(() => view.rerender(<SharedEmailInbox />))
  return view
}
const names = () => screen.queryAllByRole('button').filter((button) => button.querySelector('[data-inbox-name]')).map((button) => button.getAttribute('aria-label'))
const last = () => new URLSearchParams(asked.at(-1))

it('未読は赤い丸と件数で出し、件数が分からない時は数を推測しない', async () => {
  inbox = () => page([row({ threadId: '三通', unreadCount: 3 }), row({ threadId: '数なし', unreadCount: undefined }), row({ threadId: '既読', isUnread: false, unreadCount: 0 })])
  open()
  const counted = await screen.findByRole('button', { name: '三通' })
  expect(within(counted).getByLabelText('未読 3件').textContent).toBe('3')
  expect(within(screen.getByRole('button', { name: '数なし' })).getByLabelText('未読').textContent).toBe('')
  expect(within(screen.getByRole('button', { name: '既読' })).queryByLabelText(/未読/)).toBeNull()
})

it('札・絞り込み・並びを口へ渡して URL に残し、戻ると前の条件で読み直す', async () => {
  inbox = () => page([row({ threadId: 'A' })])
  open()
  await screen.findByRole('button', { name: 'A' })
  expect(last().get('status')).toBe('all')
  fireEvent.click(screen.getByRole('tab', { name: '要返信' }))
  await waitFor(() => expect(last().get('quickFilter')).toBe('reply'))
  fireEvent.click(screen.getByRole('button', { name: '並び順' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '新しい順' }))
  await waitFor(() => expect(last().get('sort')).toBe('latest'))
  fireEvent.click(screen.getByRole('button', { name: '絞り込み' }))
  const panel = screen.getByRole('dialog', { name: '絞り込み' })
  expect(within(panel).queryByText('受信経路')).toBeNull()
  expect(within(panel).queryByText(/まだ使えない条件/)).toBeNull()
  fireEvent.click(within(panel).getByRole('checkbox', { name: '未読だけ表示' }))
  await waitFor(() => expect(last().get('unreadOnly')).toBe('1'))
  expect(nav.history.at(-1)).toBe('quick=reply&sort=latest&unread=1')
  nav.history.pop(); nav.rerender!()
  await waitFor(() => expect(last().get('unreadOnly')).toBeNull())
  expect(last().get('quickFilter')).toBe('reply')
})

it('URL の条件で開き、検索語は開いている会話と他の条件を残したまま足す', async () => {
  inbox = () => page([row({ threadId: 'A' })])
  open('status=on_hold&assignee=staff%3Asato&thread=A')
  await screen.findByRole('button', { name: 'A' })
  expect(last().get('status')).toBe('on_hold')
  expect(last().get('assignee')).toBe('staff:sato')
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '請求 ' } })
  await waitFor(() => expect(last().get('q')).toBe('請求'))
  expect(Object.fromEntries(new URLSearchParams(nav.history.at(-1)))).toEqual({ status: 'on_hold', assignee: 'staff:sato', thread: 'A', q: '請求' })
  expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('請求 ')
})

it('条件を続けて変えた時、先の条件の遅い応答で一覧を上書きしない', async () => {
  let releaseReply: (value: Response) => void = () => {}
  inbox = (query) => query.get('quickFilter') === 'reply' ? new Promise((resolve) => { releaseReply = resolve })
    : page([row({ threadId: query.get('quickFilter') === 'overdue' ? '待ち' : '全部' })])
  open()
  await screen.findByRole('button', { name: '全部' })
  fireEvent.click(screen.getByRole('tab', { name: '要返信' }))
  await waitFor(() => expect(last().get('quickFilter')).toBe('reply'))
  expect(names()).toEqual([])
  fireEvent.click(screen.getByRole('tab', { name: '1時間以上待ち' }))
  await screen.findByRole('button', { name: '待ち' })
  await act(async () => { releaseReply(page([row({ threadId: '古い' })], 99)); await Promise.resolve() })
  expect(names()).toEqual(['待ち'])
  expect(screen.queryByRole('button', { name: 'さらに読み込む' })).toBeNull()
})

it('0件は条件のせいだと伝え、絞り込みを外すと全部に戻す。失敗は0件と言わず読み直せる', async () => {
  let broken = false
  inbox = (query) => broken ? new Response('{}', { status: 500 }) : page(query.get('q') ? [] : [row({ threadId: 'A' })])
  open('q=zzz')
  await screen.findByText('条件に一致する会話がありません')
  broken = true
  fireEvent.click(screen.getByRole('button', { name: '絞り込みを外す' }))
  expect((await screen.findByRole('alert')).textContent).toContain('件数は分かりません')
  expect(nav.history.at(-1)).toBe('')
  expect(screen.queryByText('まだ共有メールはありません')).toBeNull()
  broken = false
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
  await screen.findByRole('button', { name: 'A' })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('未読だけの一覧で読んだ会話は一覧から外れ、開いた会話は残り、続きを飛ばさない', async () => {
  const all = Array.from({ length: 22 }, (_, index) => `M${String(index + 1).padStart(2, '0')}`)
  const read = new Set<string>()
  inbox = (query) => {
    const left = all.filter((id) => !read.has(id))
    const offset = Number(query.get('offset') ?? 0)
    return page(left.slice(offset, offset + Number(query.get('limit'))).map((threadId) => row({ threadId })), left.length)
  }
  open('unread=1')
  fireEvent.click(await screen.findByRole('button', { name: 'M01' }))
  read.add('M01')
  fireEvent.click(screen.getByRole('button', { name: '本文が開いた' }))
  await waitFor(() => expect(names()).not.toContain('M01'))
  expect(screen.getByRole('region', { name: '開いている会話' }).textContent).toContain('M01')
  const more = screen.getByRole('button', { name: 'さらに読み込む' })
  const before = asked.length
  fireEvent.click(more); fireEvent.click(more)
  await waitFor(() => expect(names()).toEqual(all.slice(1)))
  expect(asked.length).toBe(before + 1)
  // 対応を変えた後の読み直しでも、足したページを保つ。
  fireEvent.click(screen.getByRole('button', { name: '対応を変えた' }))
  await waitFor(() => expect(asked.length).toBe(before + 2))
  await waitFor(() => expect(names()).toEqual(all.slice(1)))
})

it('会話を開いただけでは一覧を読み直さない', async () => {
  inbox = () => page([row({ threadId: 'A' })])
  open()
  fireEvent.click(await screen.findByRole('button', { name: 'A' }))
  await screen.findByRole('region', { name: '開いている会話' })
  expect(asked).toHaveLength(1)
})
