// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatsPage from '@/app/chats/page'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'

/**
 * 店を選んでいる受信箱のメールは、その店に設定したメールだけを出す。
 * 本物の受信箱の画面を mount し、通信（fetch）・店の文脈・道順だけを差し替える。
 * 擬似の口は Worker と同じく、account_id があるときは店のメールだけ、
 * 無いときはどの店にもひもづかない共有メールを返す。
 */

const fixture = vi.hoisted(() => ({
  accountId: 'store-a' as string | null,
  params: new URLSearchParams('channel=email'),
}))

const net = vi.hoisted(() => ({
  supportCalls: [] as URLSearchParams[],
  role: 'owner',
  /** 店ごとに応答を止めておく。値を呼ぶと応答が届く。 */
  held: new Map<string, Promise<void>>(),
  pushes: [] as string[],
  /** 読み込みを失敗させる店。 */
  failing: new Set<string>(),
  threadRenders: [] as { threadId: string; account: string | null }[],
}))

vi.mock('next/link', () => ({ default: () => null }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => fixture.params,
  useRouter: () => ({ push: (href: string) => { net.pushes.push(href) }, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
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
    selectedAccount: fixture.accountId ? { id: fixture.accountId, name: fixture.accountId, emailInboxEnabled: true } : null,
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

const STORE_MAIL: Record<string, ReturnType<typeof email>[]> = {
  'store-a': [email('mail-a', '店Aのお客さま', '店Aへの予約の相談')],
  'store-b': [],
}
let SHARED_MAIL = [email('mail-shared', '共有の送り主', '共有のお問い合わせ')]

function respond(path: string): unknown {
  if (path.startsWith('/api/staff/me')) {
    return { success: true, data: { id: 'me', name: '担当', email: 'me@example.test', role: net.role, isActive: true } }
  }
  if (path.startsWith('/api/support/inbox')) {
    const query = new URLSearchParams(path.split('?')[1] ?? '')
    net.supportCalls.push(query)
    const account = query.get('account_id')
    const items = account ? (STORE_MAIL[account] ?? []) : SHARED_MAIL
    return { success: true, data: { items, summary: { total: items.length } } }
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
  fixture.params = new URLSearchParams('channel=email')
  net.supportCalls.length = 0
  net.role = 'owner'
  net.held.clear()
  net.failing.clear()
  net.pushes.length = 0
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

describe('店を選んだ受信箱のメール', () => {
  it('メールの読み込みに選んでいる店の account_id が付く', async () => {
    await render()
    await settle()
    expect(net.supportCalls.length).toBeGreaterThan(0)
    for (const query of net.supportCalls) expect(query.get('account_id')).toBe('store-a')
  })

  it('どの店にもひもづかない共有メールは出さず、店のメールだけを出す', async () => {
    await render()
    await settle()
    expect(host.textContent).toContain('店Aへの予約の相談')
    expect(host.textContent).not.toContain('共有のお問い合わせ')
  })

  it('店を切り替えると前の店のメールは出ず、空なら店のメールが無いと案内する', async () => {
    await render()
    await settle()
    expect(host.textContent).toContain('店Aへの予約の相談')

    fixture.accountId = 'store-b'
    await render()
    await settle()
    expect(net.supportCalls.at(-1)?.get('account_id')).toBe('store-b')
    expect(host.textContent).not.toContain('店Aへの予約の相談')
    expect(host.textContent).not.toContain('共有のお問い合わせ')
    expect(host.textContent).toContain('この店に設定したメールはありません')
    expect(host.textContent).toContain('メールを設定する')
  })
})

function holdStore(account: string): () => void {
  let release = () => {}
  net.held.set(account, new Promise<void>((resolve) => { release = resolve }))
  return () => { net.held.delete(account); release() }
}

function settingsButton(): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((button) => button.textContent?.includes('メールを設定する'))
}

describe('店の切り替えと遅れて届く応答', () => {
  it('店を切り替えた最初の描画から、前の店で開いていたメールを出さない', async () => {
    fixture.params = new URLSearchParams('channel=email&thread=mail-a')
    await render()
    await settle()
    expect(host.querySelector('[data-test-email-thread="mail-a"]')).not.toBeNull()

    fixture.accountId = 'store-b'
    await render()
    await settle()
    expect(net.threadRenders.filter((entry) => entry.account === 'store-b')).toEqual([])
    expect(host.querySelector('[data-test-email-thread]')).toBeNull()
  })

  it('切り替えた店の応答が届くまで、前の店のメールを一覧に出さない', async () => {
    await render()
    await settle()
    expect(host.textContent).toContain('店Aへの予約の相談')

    const releaseB = holdStore('store-b')
    fixture.accountId = 'store-b'
    await render()
    await settle()
    expect(host.textContent).not.toContain('店Aへの予約の相談')
    expect(host.textContent).not.toContain('共有のお問い合わせ')

    releaseB()
    await settle()
    expect(host.textContent).toContain('この店に設定したメールはありません')
  })

  it('前の店の応答が切り替えのあとに遅れて届いても、前の店のメールを出さない', async () => {
    const releaseA = holdStore('store-a')
    await render()
    await settle()

    fixture.accountId = 'store-b'
    await render()
    await settle()
    releaseA()
    await settle()
    expect(host.textContent).not.toContain('店Aへの予約の相談')
    expect(host.textContent).not.toContain('共有のお問い合わせ')
    expect(host.textContent).toContain('この店に設定したメールはありません')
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

  it('店を選んでいるとき、その店の一覧にあるメールは開く', async () => {
    fixture.params = new URLSearchParams('channel=email&thread=mail-a')
    await render()
    await settle()
    expect(host.querySelector('[data-test-email-thread="mail-a"]')).not.toBeNull()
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
    fixture.params = new URLSearchParams('channel=email&thread=mail-a')
    await render()
    await settle()
    expect(net.threadRenders).toEqual([])
    expect(host.textContent).toContain('メールの一覧を読み込めなかったためです')
    expect(host.textContent).not.toContain('いま選んでいる店のメールではありません')
  })

  it('店を選ばない統括では、共有メールも開く', async () => {
    fixture.accountId = null
    fixture.params = new URLSearchParams('channel=email&thread=mail-shared')
    await render()
    await settle()
    expect(host.querySelector('[data-test-email-thread="mail-shared"]')).not.toBeNull()
  })
})

describe('統括（店を選ばない）の受信箱', () => {
  it('店の指定を付けずに読み、共有メールを出す', async () => {
    fixture.accountId = null
    await render()
    await settle()
    expect(net.supportCalls.length).toBeGreaterThan(0)
    for (const query of net.supportCalls) expect(query.has('account_id')).toBe(false)
    expect(host.textContent).toContain('共有のお問い合わせ')
  })

  it('0件のときは統括向けの空の案内を出し、店のメールの案内とボタンは出さない', async () => {
    fixture.accountId = null
    SHARED_MAIL = []
    await render()
    await settle()
    expect(host.textContent).toContain('メールが届くとここに出ます。')
    expect(host.textContent).not.toContain('この店に設定したメールはありません')
    expect(settingsButton()).toBeUndefined()
  })
})

describe('「すべて」のタブ', () => {
  it('店を選んでいるとき、共有メールを混ぜずに店のメールだけを出す', async () => {
    fixture.params = new URLSearchParams('channel=all')
    await render()
    await settle()
    expect(net.supportCalls.length).toBeGreaterThan(0)
    for (const query of net.supportCalls) expect(query.get('account_id')).toBe('store-a')
    expect(host.textContent).toContain('店Aへの予約の相談')
    expect(host.textContent).not.toContain('共有のお問い合わせ')
  })
})

describe('「メールを設定する」ボタン', () => {
  it('閲覧のみの人には押せない形と理由を出し、押しても進まない', async () => {
    net.role = 'viewer'
    fixture.accountId = 'store-b'
    await render()
    await settle()
    const button = settingsButton()
    expect(button?.hasAttribute('data-permission-locked')).toBe(true)
    expect(button?.parentElement?.textContent).toContain(PERMISSION_LOCK_REASON.viewer)
    await act(async () => { button?.click() })
    expect(net.pushes).toEqual([])
  })

  it('オーナーは押すとメールの設定へ進む', async () => {
    fixture.accountId = 'store-b'
    await render()
    await settle()
    const button = settingsButton()
    expect(button?.hasAttribute('data-permission-locked')).toBe(false)
    await act(async () => { button?.click() })
    expect(net.pushes).toEqual(['/settings/sns'])
  })

  it('閲覧の代理ログイン中はオーナーでも押せない形と代理ログインの理由を出す', async () => {
    rememberSessionSnapshot({ impersonation: { id: 'proxy', tenantId: 'tenant', mode: 'read', piiRevealed: false, startedAt: '' }, unfamiliarAt: null, stepUpMethod: 'none' })
    fixture.accountId = 'store-b'
    await render()
    await settle()
    const button = settingsButton()
    expect(button?.hasAttribute('data-permission-locked')).toBe(true)
    expect(button?.parentElement?.textContent).toContain(PERMISSION_LOCK_REASON.impersonation)
    await act(async () => { button?.click() })
    expect(net.pushes).toEqual([])
  })
})
