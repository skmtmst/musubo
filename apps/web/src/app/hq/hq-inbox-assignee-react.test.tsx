// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { StaffMember } from '@line-crm/shared'
import { clearApiReadCache } from '@/lib/api/transport/read-cache'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import HqInboxPage from './inbox/page'

const nav = vi.hoisted(() => ({
  pathname: '/hq/inbox',
  params: new URLSearchParams(),
  onNavigate: null as null | (() => void),
}))

vi.mock('next/link', () => ({ default: () => null }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: null, selectedAccount: null, loading: false }),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => nav.params,
  useRouter: () => ({
    push(url: string) {
      const parsed = new URL(url, 'http://localhost')
      nav.pathname = parsed.pathname
      nav.params = parsed.searchParams
      nav.onNavigate?.()
    },
    replace(url: string) {
      const parsed = new URL(url, 'http://localhost')
      nav.pathname = parsed.pathname
      nav.params = parsed.searchParams
      nav.onNavigate?.()
    },
    refresh() {},
    back() {},
    forward() {},
    prefetch() {},
  }),
}))

type RecordedCall = { method: string; path: string; search: URLSearchParams; rawBody: string | null }

const at = '2026-12-12T01:00:00.000Z'

beforeEach(() => {
  nav.pathname = '/hq/inbox'
  nav.params = new URLSearchParams()
  nav.onNavigate = null
  clearApiReadCache()
  forgetStaffIdentity()
  rememberStaffIdentity({
    id: 'hq-owner',
    name: '統括 責任者',
    email: null,
    role: 'owner',
    accountScope: 'all',
    readOnly: false,
    lineLinked: false,
    twoFactorEnabled: false,
    isActive: true,
    permissionKeys: [],
    notificationPreferences: {},
    inviteStatus: 'active',
    createdAt: '',
    updatedAt: '',
    assignedLineAccountId: null,
    canAccessDescendantAccounts: true,
  } as StaffMember)
})

afterEach(() => {
  cleanup()
  clearApiReadCache()
  forgetStaffIdentity()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('統括の共有メール画面から会話を選んで既読にし、頭の担当変更を共有メールの担当口へ保存する', async () => {
  const calls: RecordedCall[] = []
  let assignedStaffId: string | null = null
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} })
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = (init?.method ?? 'GET').toUpperCase()
    const rawBody = typeof init?.body === 'string' ? init.body : null
    calls.push({ method, path: url.pathname, search: url.searchParams, rawBody })

    if (url.pathname === '/api/support/inbox') {
      return json({
        success: true,
        data: {
          items: [{
            id: 'email:thread-1',
            threadId: 'thread-1',
            customerName: '共有窓口のお客さま',
            customerIdentifier: 'shared@example.test',
            subject: '請求書について',
            preview: '請求書の宛名を確認したいです',
            status: 'unread',
            assignedStaffId,
            isUnread: true,
            lastIncomingAt: at,
            lastMessageAt: at,
          }],
          summary: { total: 1 },
        },
      })
    }
    if (url.pathname === '/api/operators') {
      return json({ success: true, data: [{ id: 'op-k', name: '見本' }, { id: 'op-m', name: '佐々木' }] })
    }
    if (url.pathname === '/api/support/email/threads/thread-1/read' && method === 'POST') {
      return json({ success: true, data: { isUnread: false } })
    }
    if (url.pathname === '/api/support/email/threads/thread-1/assignee' && method === 'PATCH') {
      const parsed = rawBody ? JSON.parse(rawBody) as { staffId: string | null } : { staffId: null }
      assignedStaffId = parsed.staffId
      return json({ success: true })
    }
    if (url.pathname === '/api/support/email/threads/thread-1') {
      return json({
        success: true,
        data: {
          thread: {
            id: 'thread-1',
            subject: '請求書について',
            customer_name: '共有窓口のお客さま',
            customer_email: 'shared@example.test',
            status: 'unread',
            assigned_staff_id: assignedStaffId,
            notes: null,
            revision: 1,
          },
          messages: [{
            id: 'msg-1',
            direction: 'incoming',
            body_text: '請求書の宛名を確認したいです',
            sent_by_staff_name: null,
            created_at: at,
          }],
        },
      })
    }
    return json({ success: true, data: [] })
  })

  const view = render(<HqInboxPage />)
  nav.onNavigate = () => view.rerender(<HqInboxPage />)

  const row = await screen.findByRole('button', { name: /共有窓口のお客さま/ })
  fireEvent.click(row)
  expect(nav.pathname).toBe('/hq/inbox')
  expect(nav.params.get('thread')).toBe('thread-1')

  expect(await screen.findByText('請求書の宛名を確認したいです')).toBeTruthy()
  await waitFor(() => {
    const readCall = calls.find(call => call.method === 'POST' && call.path === '/api/support/email/threads/thread-1/read')
    expect(readCall?.rawBody).toBe('{}')
  })

  const inboxReadsBeforeAssign = calls.filter(call => call.method === 'GET' && call.path === '/api/support/inbox').length
  fireEvent.click(await screen.findByRole('button', { name: '担当者を変更する' }))
  const dialog = screen.getAllByRole('dialog').at(-1)!
  fireEvent.click(await within(dialog).findByRole('radio', { name: '佐々木' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))

  await waitFor(() => {
    const patch = calls.find(call => call.method === 'PATCH' && call.path === '/api/support/email/threads/thread-1/assignee')
    expect(patch).toBeTruthy()
    expect(JSON.parse(patch!.rawBody!)).toMatchObject({ staffId: 'op-m', revision: 1 })
  })
  await waitFor(() => {
    const inboxReadsAfterAssign = calls.filter(call => call.method === 'GET' && call.path === '/api/support/inbox').length
    expect(inboxReadsAfterAssign).toBeGreaterThan(inboxReadsBeforeAssign)
  })
})
