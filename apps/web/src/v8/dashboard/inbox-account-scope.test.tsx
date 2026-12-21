// @vitest-environment happy-dom
import type { ReactNode } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* ダッシュボードの受信の集計は、選んでいる店の集計だけを出す（店 A→B の切り替え直後に A の件数を残さない）。 */
const account = vi.hoisted(() => ({ id: 'acc-1' as string | null }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: account.id, selectedAccount: null, accounts: [{ id: 'acc-1' }, { id: 'acc-2' }], loading: false }),
}))
vi.mock('@/components/shared/list-navigation', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}))
vi.mock('./sections', () => ({ Loading: () => <p>読み込み中</p> }))

import { useDashboard } from './use-dashboard'
import { InboxSection } from './inbox'
import { flushListUrlState } from '@/components/shared/list-url-state'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

function Harness() {
  const d = useDashboard()
  return <><output aria-label="メールの未対応">{d.mailUnread === null ? 'なし' : String(d.mailUnread)}</output><InboxSection onSummaryChange={d.handleInboxSummary} /></>
}

beforeEach(() => {
  account.id = 'acc-1'
  window.history.replaceState(null, '', '/')
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    const url = new URL(String(input), window.location.origin)
    if (url.pathname === '/api/staff/me') return Promise.resolve(json({ success: true, data: { id: 'staff-a', name: 'Alice', role: 'owner' } }))
    if (url.pathname === '/api/support/inbox') {
      if (url.searchParams.get('account_id') === 'acc-1') {
        return Promise.resolve(json({ success: true, data: { items: [], summary: { total: 3, line: 0, email: 3, emailUnread: 3, oldestWaitMinutes: 5 } } }))
      }
      return new Promise<Response>(() => {})
    }
    return Promise.resolve(new Response(JSON.stringify({ success: false }), { status: 500 }))
  })
})
afterEach(() => { cleanup(); flushListUrlState(); forgetStaffIdentity(); vi.unstubAllGlobals() })

it('店 A のメール件数を出したあと店 B に切り替えると、B の集計が届く前でも A の件数を出さない', async () => {
  const view = render(<Harness />)
  await waitFor(() => expect(screen.getByLabelText('メールの未対応').textContent).toBe('3'))
  account.id = 'acc-2'
  await act(async () => { view.rerender(<Harness />) })
  expect(screen.getByLabelText('メールの未対応').textContent).toBe('なし')
})

it('店を選んでいないときは「問い合わせはありません」と言わず、店を選ぶよう案内する', async () => {
  account.id = null
  render(<InboxSection onSummaryChange={vi.fn()} />)
  expect(await screen.findByText('上のバーでLINE公式アカウントを選んでください')).toBeTruthy()
  expect(screen.queryByText('返信を待っている問い合わせはありません。')).toBeNull()
})
