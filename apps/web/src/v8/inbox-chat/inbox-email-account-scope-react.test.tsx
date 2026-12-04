// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatsPage from '@/app/chats/page'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { forgetSessionSnapshot } from '@/lib/session-snapshot'

/**
 * 店を選んでいる受信箱では、どの店にもひもづかない共有メールを出さない。
 * 本物の受信箱の画面を mount し、通信（fetch）・店の文脈・道順だけを差し替える。
 * 擬似の口は Worker と同じく、account_id があるときはメールを0件で返し（店にひもづくメールの表がまだ無い）、
 * 無いときは見る権限のある共有メールを返す。
 */

const fixture = vi.hoisted(() => ({
  accountId: 'store-a' as string | null,
  emailInboxEnabled: true,
  params: new URLSearchParams('channel=email'),
  push: vi.fn(),
  me: {
    id: 'me',
    name: '担当',
    email: 'me@example.test',
    role: 'owner' as 'owner' | 'admin' | 'staff',
    hqRole: null as 'operator' | 'viewer' | null,
    readOnly: false,
    accountScope: 'all' as 'all' | 'accounts',
    assignedLineAccountId: null as string | null,
    isActive: true,
  },
}))

const net = vi.hoisted(() => ({
  supportCalls: [] as URLSearchParams[],
  /** 店ごとに応答を止めておく。値を呼ぶと応答が届く。 */
  held: new Map<string, Promise<void>>(),
  /** 読み込みを失敗させる店。 */
  failing: new Set<string>(),
  threadRenders: [] as { threadId: string; account: string | null }[],
}))

vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _prefetch, ...props }: { href: string; children?: React.ReactNode; prefetch?: boolean; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => fixture.params,
  useRouter: () => ({ push: fixture.push, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/chats',
}))

vi.mock('@/components/support/email-thread', () => ({
  default: ({ threadId }: { threadId: string }) => {
    net.threadRenders.push({ threadId, account: fixture.accountId })
    return <div data-test-email-thread={threadId}>開いているメール {threadId}</div>
  },
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fixture.accountId,
    selectedAccount: fixture.accountId ? { id: fixture.accountId, name: fixture.accountId, emailInboxEnabled: fixture.emailInboxEnabled } : null,
    accounts: [],
    loading: false,
  }),
}))

function email(id: string, name: string, subject: string) {
  return {
    id, threadId: id, customerName: name, subject, preview: subject, status: 'unread', revision: 1,
    assignedStaffId: null, assignedStaffName: null,
    lastMessageAt: '2026-09-09T00:00:00.000Z', lastIncomingAt: '2026-09-09T00:00:00.000Z', isUnread: true,
  }
}

let SHARED_MAIL = [email('mail-shared', '共有の送り主', '共有のお問い合わせ')]

function respond(path: string): unknown {
  if (path.startsWith('/api/staff/me')) {
    return { success: true, data: fixture.me }
  }
  if (path.startsWith('/api/support/inbox')) {
    const query = new URLSearchParams(path.split('?')[1] ?? '')
    net.supportCalls.push(query)
    const account = query.get('account_id')
    const items = account ? [] : SHARED_MAIL
    return { success: true, data: { items, summary: { total: items.length, email: items.length } } }
  }
  if (path.startsWith('/api/chats/stats')) {
    return { success: true, data: { total: 0, unread: 0, inProgress: 0, onHold: 0, resolved: 0, oldestUnansweredMinutes: null, assigneeUnread: [] } }
  }
  if (path.startsWith('/api/chats/quick-counts')) {
    return { success: true, data: { all: 0, reply: 0, overdue: 0, line: { all: 0, reply: 0, overdue: 0 }, email: { all: 0, reply: 0, overdue: 0 } } }
  }
  if (path.startsWith('/api/inbox/routing-settings')) return { success: true, data: { enabled: false } }
  return { success: true, data: [] }
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  fixture.accountId = 'store-a'
  fixture.emailInboxEnabled = true
  fixture.params = new URLSearchParams('channel=email')
  fixture.push.mockReset()
  fixture.me = {
    id: 'me',
    name: '担当',
    email: 'me@example.test',
    role: 'owner',
    hqRole: null,
    readOnly: false,
    accountScope: 'all',
    assignedLineAccountId: null,
    isActive: true,
  }
  net.supportCalls.length = 0
  net.held.clear()
  net.failing.clear()
  net.threadRenders.length = 0
  SHARED_MAIL = [email('mail-shared', '共有の送り主', '共有のお問い合わせ')]
  forgetSessionSnapshot()
  vi.stubGlobal('localStorage', new Map<string, string>() as unknown as Storage)
  vi.stubGlobal('fetch', async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const path = raw.startsWith('http') ? raw.slice(new URL(raw).origin.length) : raw
    if (path.startsWith('/api/support/inbox')) {
      const hold = net.held.get(new URLSearchParams(path.split('?')[1] ?? '').get('account_id') ?? '')
      if (hold) await hold
      if (net.failing.has(new URLSearchParams(path.split('?')[1] ?? '').get('account_id') ?? '')) {
        return new Response(JSON.stringify({ success: false, error: 'unavailable' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      }
    }
    return new Response(JSON.stringify(respond(path)), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  forgetSessionSnapshot()
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function render() {
  await act(async () => { root.render(<ChatsPage />) })
}

async function settle() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
}

const SHARED_SUBJECT = '共有のお問い合わせ'
const SCOPED_EMPTY = 'この店で選べるメールはまだありません'
const SCOPED_GUIDE = '共有のメールは、統括の共有メールで見られます。'

function holdList(account: string | null): () => void {
  let release = () => {}
  net.held.set(account ?? '', new Promise<void>((resolve) => { release = resolve }))
  return () => { net.held.delete(account ?? ''); release() }
}

function settingsButton(): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('メールを設定する'))
}

describe('店を選んだ受信箱のメール', () => {
  it('メールの読み込みに選んでいる店の account_id が付く', async () => {
    await render()
    await settle()
    expect(net.supportCalls.length).toBeGreaterThan(0)
    for (const query of net.supportCalls) expect(query.get('account_id')).toBe('store-a')
  })

  it('メールは0件で、共有のメールを統括の共有メールで見られると案内し、統括メンバーには入口のリンクを出す', async () => {
    await render()
    await settle()
    expect(host.textContent).not.toContain(SHARED_SUBJECT)
    expect(host.textContent).toContain(SCOPED_EMPTY)
    expect(host.textContent).toContain(SCOPED_GUIDE)
    const link = host.querySelector<HTMLAnchorElement>('a[href="/hq/mail"]')
    expect(link?.textContent).toContain('統括の共有メールを開く')
  })

  it('店舗限定や閲覧のみの非統括メンバーには、入口ボタンを隠さず灰色表示と理由を出す', async () => {
    fixture.me = {
      ...fixture.me,
      role: 'staff',
      hqRole: null,
      readOnly: true,
      accountScope: 'accounts',
      assignedLineAccountId: 'store-a',
    }
    await render()
    await settle()
    expect(host.querySelector('a[href="/hq/mail"]')).toBeNull()
    const locked = Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('統括の共有メールを開く'))
    expect(locked).toBeTruthy()
    expect(locked?.getAttribute('aria-disabled')).toBe('true')
    expect(locked?.hasAttribute('data-permission-locked')).toBe(true)
    const describedBy = locked?.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    expect(document.getElementById(describedBy!)?.textContent).toBe(PERMISSION_LOCK_REASON.hqMail)
  })

  it('店にメールを設定する口が無いので、0件の案内に「メールを設定する」を出さない', async () => {
    await render()
    await settle()
    expect(host.textContent).toContain(SCOPED_EMPTY)
    expect(settingsButton()).toBeUndefined()
  })

  it('メール未設定の店でも0件＋統括への案内になり、「メールを設定する」ボタンを出さない', async () => {
    fixture.emailInboxEnabled = false
    await render()
    await settle()
    expect(host.textContent).not.toContain(SHARED_SUBJECT)
    expect(host.textContent).toContain(SCOPED_EMPTY)
    expect(host.textContent).toContain(SCOPED_GUIDE)
    expect(host.textContent).not.toContain('メールはまだ設定されていません')
    expect(host.textContent).not.toContain('メールを設定すると、問い合わせメールをここで読んで返せます')
    expect(settingsButton()).toBeUndefined()
  })

  it('狭い幅でもメール未設定の店に「メールを設定する」を出さず、0件＋統括への案内にする', async () => {
    fixture.emailInboxEnabled = false
    vi.stubGlobal('ResizeObserver', undefined)
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('1024') && !query.includes('1440'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }))
    await render()
    await settle()
    expect(host.textContent).toContain(SCOPED_EMPTY)
    expect(host.textContent).toContain(SCOPED_GUIDE)
    expect(settingsButton()).toBeUndefined()
  })

  it('「すべて」のタブでも共有メールを混ぜない', async () => {
    fixture.params = new URLSearchParams('channel=all')
    await render()
    await settle()
    expect(net.supportCalls.length).toBeGreaterThan(0)
    for (const query of net.supportCalls) expect(query.get('account_id')).toBe('store-a')
    expect(host.textContent).not.toContain(SHARED_SUBJECT)
  })
})

describe('統括（店を選ばない）の受信箱', () => {
  it('「すべて」の画面からメールのタブを押すとメール一覧へ切り替えられる', async () => {
    fixture.accountId = null
    fixture.params = new URLSearchParams()
    await render()
    await settle()
    const tab = Array.from(host.querySelectorAll('[role="tab"]')).find((el) => el.textContent?.trim() === 'メール') as HTMLElement | undefined
    expect(tab).toBeTruthy()
    await act(async () => { tab!.click() })
    expect(fixture.push).toHaveBeenCalledWith(expect.stringContaining('channel=email'))
    expect(host.textContent).not.toContain('接続状態を確認しています。')
  })

  it('店の指定を付けずに読み、見る権限のある共有メールを出す', async () => {
    fixture.accountId = null
    await render()
    await settle()
    expect(net.supportCalls.length).toBeGreaterThan(0)
    for (const query of net.supportCalls) expect(query.has('account_id')).toBe(false)
    expect(host.textContent).toContain(SHARED_SUBJECT)
    expect(host.textContent).not.toContain(SCOPED_EMPTY)
  })

  it('0件のときは統括向けの空の案内を出し、店の案内とボタンは出さない', async () => {
    fixture.accountId = null
    SHARED_MAIL = []
    await render()
    await settle()
    expect(host.textContent).toContain('メールが届くとここに出ます。')
    expect(host.textContent).not.toContain(SCOPED_EMPTY)
    expect(settingsButton()).toBeUndefined()
  })
})

describe('統括から店への切り替え', () => {
  it('統括で開いていた共有メールを、店を選んだ最初の描画から出さない', async () => {
    fixture.accountId = null
    fixture.params = new URLSearchParams('channel=email&thread=mail-shared')
    await render()
    await settle()
    expect(host.querySelector('[data-test-email-thread="mail-shared"]')).not.toBeNull()

    fixture.accountId = 'store-a'
    await render()
    await settle()
    expect(net.threadRenders.filter((entry) => entry.account === 'store-a')).toEqual([])
    expect(host.querySelector('[data-test-email-thread]')).toBeNull()
  })

  it('店の応答が届くまで、統括の共有メールを一覧に出さない', async () => {
    fixture.accountId = null
    await render()
    await settle()
    expect(host.textContent).toContain(SHARED_SUBJECT)

    const releaseStore = holdList('store-a')
    fixture.accountId = 'store-a'
    await render()
    await settle()
    expect(host.textContent).not.toContain(SHARED_SUBJECT)

    releaseStore()
    await settle()
    expect(host.textContent).not.toContain(SHARED_SUBJECT)
    expect(host.textContent).toContain(SCOPED_EMPTY)
  })

  it('統括の応答が店を選んだあとに遅れて届いても、共有メールを出さない', async () => {
    const releaseShared = holdList(null)
    fixture.accountId = null
    await render()
    await settle()

    fixture.accountId = 'store-a'
    await render()
    await settle()
    releaseShared()
    await settle()
    expect(host.textContent).not.toContain(SHARED_SUBJECT)
    expect(host.textContent).toContain(SCOPED_EMPTY)
  })
})

describe('URL で指定したメール', () => {
  it('店を選んでいるとき、共有メールの ID が付いていても開かない', async () => {
    fixture.params = new URLSearchParams('channel=email&thread=mail-shared')
    await render()
    await settle()
    expect(net.threadRenders).toEqual([])
    expect(host.textContent).toContain('いま選んでいる店のメールではありません')
  })

  it('LINE のタブで共有メールの ID を開いても開かず、メールのタブへ移っても開かない', async () => {
    fixture.params = new URLSearchParams('channel=line&thread=mail-shared')
    await render()
    await settle()
    expect(net.threadRenders).toEqual([])

    fixture.params = new URLSearchParams('channel=email&thread=mail-shared')
    await render()
    await settle()
    expect(net.threadRenders).toEqual([])
    expect(host.textContent).toContain('いま選んでいる店のメールではありません')
  })

  it('一覧を読み込めなかったときは、店のメールではないと決めずに読み込めなかったと伝える', async () => {
    net.failing.add('store-a')
    fixture.params = new URLSearchParams('channel=email&thread=mail-shared')
    await render()
    await settle()
    expect(net.threadRenders).toEqual([])
    expect(host.textContent).toContain('メールの一覧を読み込めなかったためです')
    expect(host.textContent).not.toContain('いま選んでいる店のメールではありません')
  })

  it('店を選ばない統括では、共有メールを開く', async () => {
    fixture.accountId = null
    fixture.params = new URLSearchParams('channel=email&thread=mail-shared')
    await render()
    await settle()
    expect(host.querySelector('[data-test-email-thread="mail-shared"]')).not.toBeNull()
  })
})
