// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HqAccessGate from '@/components/hq-access-gate'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import ViewPermissionGate from '@/components/view-permission-gate'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { decideStoreRoute } from '@/lib/store-route-guard'
import HqMailScreen from './screen'

const nav = vi.hoisted(() => ({
  pathname: '/hq/mail',
  params: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => nav.params,
  useRouter: () => ({
    replace: nav.replace,
    push: nav.push,
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  }),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, prefetch: _prefetch, ...props }: { href: string; children?: React.ReactNode; prefetch?: boolean; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: null,
    selectedAccount: null,
    accounts: [],
    loading: false,
  }),
}))

type RequestRecord = { method: string; path: string }

const THREADS = [
  {
    id: 'email:thread-1',
    threadId: 'thread-1',
    customerName: '共有顧客A',
    customerIdentifier: 'a@example.test',
    subject: '未対応の共有問い合わせ',
    preview: '未対応プレビュー',
    status: 'unread',
    revision: 1,
    assignedStaffId: null,
    assignedStaffName: null,
    isUnread: true,
    lastIncomingAt: '2026-09-13T10:30:00.000Z',
    lastMessageAt: '2026-09-13T10:30:00.000Z',
  },
  {
    id: 'email:thread-2',
    threadId: 'thread-2',
    customerName: '共有顧客B',
    customerIdentifier: 'b@example.test',
    subject: '対応中の共有問い合わせ',
    preview: '対応中プレビュー',
    status: 'in_progress',
    revision: 1,
    assignedStaffId: 'hq-owner',
    assignedStaffName: '統括オーナー',
    isUnread: false,
    lastIncomingAt: '2026-09-13T11:30:00.000Z',
    lastMessageAt: '2026-09-13T11:30:00.000Z',
  },
]

const MESSAGES: Record<string, { subject: string; body: string }> = {
  'thread-1': { subject: '未対応の共有問い合わせ', body: 'スレッド1だけの本文です' },
  'thread-2': { subject: '対応中の共有問い合わせ', body: 'スレッド2だけの本文です' },
}

let host: HTMLDivElement
let root: Root
let requests: RequestRecord[]
let apiStatusOverride: number | null = null
let countsPayloadOverride: unknown = undefined
let currentStaff: Record<string, unknown> | null = null

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function setIdentity(overrides: Partial<{
  id: string
  role: 'owner' | 'admin' | 'staff'
  hqRole: 'operator' | 'viewer' | null
  readOnly: boolean
  accountScope: 'all' | 'accounts'
  assignedLineAccountId: string | null
  permissionKeys: string[]
  impersonationMode: 'read' | 'write' | null
}>) {
  const role = overrides.role ?? 'owner'
  const staff = {
    id: overrides.id ?? 'actor-1',
    name: 'テスト担当者',
    email: 'actor@example.test',
    role,
    hqRole: overrides.hqRole ?? null,
    readOnly: overrides.readOnly ?? false,
    accountScope: overrides.accountScope ?? 'all',
    assignedLineAccountId: overrides.assignedLineAccountId ?? null,
    permissionKeys: overrides.permissionKeys ?? [],
    permissionViewKeys: [],
    isActive: true,
  }
  currentStaff = staff
  rememberSessionSnapshot({
    staff,
    impersonation: overrides.impersonationMode
      ? { mode: overrides.impersonationMode, tenantId: 'default' }
      : null,
  })
}

beforeEach(() => {
  nav.pathname = '/hq/mail'
  nav.params = new URLSearchParams()
  nav.replace.mockReset()
  nav.push.mockReset()
  requests = []
  apiStatusOverride = null
  countsPayloadOverride = undefined
  currentStaff = null
  forgetSessionSnapshot()

  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : String(input)
    const url = new URL(raw, 'http://localhost')
    const method = (init?.method ?? 'GET').toUpperCase()
    requests.push({ method, path: url.pathname + url.search })

    if (url.pathname === '/api/staff/me') {
      return json({ success: true, data: currentStaff })
    }

    if (apiStatusOverride !== null && url.pathname.startsWith('/api/hq/mail')) {
      return json({ success: false, error: '共有メールは統括の権限があるメンバーだけが利用できます' }, apiStatusOverride)
    }
    if (url.pathname === '/api/hq/mail/counts') {
      if (countsPayloadOverride !== undefined) {
        return json({ success: true, data: countsPayloadOverride })
      }
      return json({
        success: true,
        data: {
          all: 2,
          reply: 2,
          overdue: 1,
          byStatus: { unread: 1, in_progress: 1, on_hold: 0, resolved: 0 },
        },
      })
    }
    if (url.pathname === '/api/hq/mail') {
      const status = url.searchParams.get('status') ?? 'all'
      const items = status === 'all' ? THREADS : THREADS.filter((item) => item.status === status)
      return json({ success: true, data: { items, summary: { total: items.length, email: items.length } } })
    }
    if (url.pathname === '/api/hq/mail/operators') {
      return json({ success: true, data: [{ id: 'hq-owner', name: '統括オーナー' }] })
    }
    const detail = url.pathname.match(/^\/api\/hq\/mail\/threads\/([^/]+)$/)
    if (detail) {
      const entry = MESSAGES[detail[1]]
      if (!entry) return json({ success: false, error: '見つかりません' }, 404)
      return json({
        success: true,
        data: {
          thread: {
            id: detail[1],
            subject: entry.subject,
            customer_name: detail[1] === 'thread-1' ? '共有顧客A' : '共有顧客B',
            customer_email: `${detail[1]}@example.test`,
            status: detail[1] === 'thread-1' ? 'unread' : 'in_progress',
            assigned_staff_id: null,
            notes: null,
            revision: 1,
          },
          messages: [{
            id: `msg-${detail[1]}`,
            direction: 'incoming',
            body_text: entry.body,
            sent_by_staff_name: null,
            created_at: '2026-09-13T10:30:00.000Z',
          }],
        },
      })
    }
    if (url.pathname.endsWith('/read')) {
      return json({ success: true, data: { updated: true } })
    }
    if (url.pathname === '/api/templates') {
      return json({ success: true, data: [] })
    }
    return json({ success: true, data: [] })
  })

  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  forgetSessionSnapshot()
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('直接 URL（/hq/mail）の認可と /chats の境界', () => {
  it('店舗限定メンバーが /hq/mail を直接開くと入れず、/api/hq/mail を呼ばない', async () => {
    setIdentity({ role: 'owner', accountScope: 'accounts' })
    await act(async () => {
      root.render(
        <HqAccessGate>
          <ViewPermissionGate>
            <HqMailScreen />
          </ViewPermissionGate>
        </HqAccessGate>,
      )
    })
    await settle()
    expect(nav.replace).toHaveBeenCalledWith('/')
    expect(requests.filter((r) => r.path.startsWith('/api/hq/mail'))).toEqual([])
    expect(host.textContent).not.toContain('スレッド1だけの本文です')
  })

  it('/chats 権限だけの非統括スタッフが /hq/mail を直接開くと権限不足表示になり、/api/hq/mail を呼ばない', async () => {
    setIdentity({ role: 'staff', hqRole: null, accountScope: 'all', permissionKeys: ['/chats'] })
    await act(async () => {
      root.render(
        <HqAccessGate>
          <ViewPermissionGate>
            <HqMailScreen />
          </ViewPermissionGate>
        </HqAccessGate>,
      )
    })
    await settle()
    expect(requests.filter((r) => r.path.startsWith('/api/hq/mail'))).toEqual([])
    expect(host.textContent).toContain('見る権限がありません')
    expect(host.textContent).not.toContain('スレッド1だけの本文です')
  })

  it('/chats は引き続き店舗選択を必須のまま維持し、統括専用の入口と分離されている', () => {
    expect(decideStoreRoute('/chats', false, null)).toBe('block-unselected')
    expect(decideStoreRoute('/hq/mail', false, null)).toBe('show')
  })
})

describe('統括専用の共有メール画面（件数・本文の範囲・閲覧専用）', () => {
  it('件数をサーバー集計から表示し、選んだスレッドの本文だけを表示する', async () => {
    setIdentity({ role: 'owner', accountScope: 'all' })
    await act(async () => {
      root.render(<HqMailScreen />)
    })
    await settle()

    expect(host.textContent).toContain('2 件')
    expect(host.textContent).toContain('未対応1')
    expect(host.textContent).toContain('対応中1')
    expect(host.textContent).toContain('未対応の共有問い合わせ')
    expect(host.textContent).not.toContain('スレッド1だけの本文です')

    const row1 = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.includes('未対応の共有問い合わせ'))
    expect(row1).toBeTruthy()
    await act(async () => {
      row1!.click()
    })
    await settle()

    expect(host.textContent).toContain('スレッド1だけの本文です')
    expect(host.textContent).not.toContain('スレッド2だけの本文です')
  })

  it('サーバーから 403 が返った場合は権限不足を表示し、件数や本文を出さない', async () => {
    apiStatusOverride = 403
    setIdentity({ role: 'owner', accountScope: 'all' })
    await act(async () => {
      root.render(<HqMailScreen />)
    })
    await settle()

    expect(host.textContent).toContain('見る権限がありません')
    expect(host.textContent).not.toContain('未対応の共有問い合わせ')
    expect(host.textContent).not.toContain('スレッド1だけの本文です')
  })

  it('閲覧のみの統括メンバーには操作ボタンを隠さず灰色表示と理由を出し、更新 API を呼ばない', async () => {
    setIdentity({ role: 'staff', hqRole: 'viewer', readOnly: true, accountScope: 'all' })
    nav.params = new URLSearchParams('thread=thread-1')
    await act(async () => {
      root.render(<HqMailScreen />)
    })
    await settle()

    expect(host.textContent).toContain('スレッド1だけの本文です')
    expect(host.textContent).toContain('閲覧のみ')

    const lockedLabels = ['テンプレートを選択', '内部メモ', 'メールで返信']
    for (const label of lockedLabels) {
      const button = Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.includes(label))
      expect(button, label).toBeTruthy()
      expect(button?.getAttribute('aria-disabled'), label).toBe('true')
      expect(button?.hasAttribute('data-permission-locked'), label).toBe(true)
      const reasonId = button?.getAttribute('aria-describedby')
      expect(reasonId, label).toBeTruthy()
      expect(document.getElementById(reasonId!)?.textContent, label).toBe(PERMISSION_LOCK_REASON.viewer)
      await act(async () => {
        button!.click()
      })
    }

    const mutations = requests.filter((r) => r.method !== 'GET')
    expect(mutations).toEqual([])
  })

  it('件数応答の形が欠けていても落ちずに一覧を表示する', async () => {
    countsPayloadOverride = []
    setIdentity({ role: 'owner', accountScope: 'all' })
    await act(async () => {
      root.render(<HqMailScreen />)
    })
    await settle()

    expect(host.textContent).toContain('共有メール')
    expect(host.textContent).toContain('未対応の共有問い合わせ')
    expect(host.querySelector('[data-hq-mail-total]')).toBeNull()
  })
})
