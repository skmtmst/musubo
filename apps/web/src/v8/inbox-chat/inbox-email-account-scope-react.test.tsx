// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ChatsPage from '@/app/chats/page'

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

const net = vi.hoisted(() => ({ supportCalls: [] as URLSearchParams[] }))

vi.mock('next/link', () => ({ default: () => null }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => fixture.params,
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
  usePathname: () => '/chats',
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
const SHARED_MAIL = [email('mail-shared', '共有の送り主', '共有のお問い合わせ')]

function respond(path: string): unknown {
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
  vi.stubGlobal('localStorage', new Map<string, string>() as unknown as Storage)
  vi.stubGlobal('fetch', async (input: unknown) => {
    const raw = typeof input === 'string' ? input : String(input)
    const path = raw.startsWith('http') ? raw.slice(new URL(raw).origin.length) : raw
    return new Response(JSON.stringify(respond(path)), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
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
