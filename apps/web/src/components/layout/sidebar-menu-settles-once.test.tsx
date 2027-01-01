// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountStyle, StaffMember } from '@line-crm/shared'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { MENU_SECTIONS } from '@/lib/menu'

const fixture = vi.hoisted(() => ({
  visibility: vi.fn(), get: vi.fn(), connection: vi.fn(),
  account: { id: 'account-1' as string | null, loading: false },
  style: { data: null as { style: AccountStyle } | null, status: 'loading' as string },
}))
const values = new Map<string, string>()
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, String(value)) }, removeItem: (key: string) => { values.delete(key) }, clear: () => values.clear() }
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })

vi.mock('next/navigation', () => ({ usePathname: () => '/' }))
vi.mock('next/link', () => ({ default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a href={href} {...props}>{children}</a> }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.account.id, loading: fixture.account.loading }) }))
vi.mock('@/lib/use-brand', () => ({ useBrand: () => ({ name: '会社', iconUrl: null }) }))
vi.mock('@/components/layout/sidebar-identity', () => ({ default: () => null }))
vi.mock('@/components/layout/sidebar-version', () => ({ default: () => null }))
vi.mock('@/components/hq/account-menu', () => ({ default: () => null, SidebarAccountMenu: () => null }))
vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ ...fixture.style, error: null, reload: vi.fn() }) }))
vi.mock('@/lib/api/helpers/line-delivery', () => ({ lineDeliveryApi: { connection: fixture.connection } }))
vi.mock('@/lib/api', () => ({ api: {
  featureSettings: { visibility: fixture.visibility, get: fixture.get },
  chats: { quickCounts: vi.fn(async () => ({ success: true, data: { all: 0, reply: 0, overdue: 0 } })) },
  nenMembers: { overview: vi.fn(async () => ({ success: true, data: { pendingPhotos: 0 } })) },
  health: { summary: vi.fn(async () => ({ success: true, data: { warningCount: 0, dangerCount: 0 } })) },
} }))
import Sidebar, { clearSidebarCountCache } from './sidebar'
import { clearFeatureVisibilityCache } from '@/lib/feature-visibility-cache'

const features = Object.fromEntries(MENU_SECTIONS.flatMap(section => section.items).flatMap(item => item.featureKey ? [[item.featureKey, true]] : []))
const settings = { success: true, data: { features, sidebarOrder: null, sidebarItemOrder: null, specializedFeatureKeys: [] } }
function later<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const nav = () => document.querySelector('nav')!
const hrefs = () => [...nav().querySelectorAll('a')].map(link => link.getAttribute('href'))
const pass = (ms: number) => act(async () => { await new Promise(done => setTimeout(done, ms)) })

beforeEach(() => {
  values.clear(); values.set('lh_staff_role', 'owner'); values.set('lh-sidebar-collapsed', '0')
  forgetStaffIdentity(); rememberStaffIdentity({ role: 'owner' } as StaffMember)
  clearFeatureVisibilityCache(); clearSidebarCountCache()
  fixture.account = { id: 'account-1', loading: false }
  fixture.style = { data: null, status: 'loading' }
  fixture.visibility.mockReset().mockResolvedValue({ success: true, data: { features } })
  fixture.get.mockReset().mockResolvedValue(settings)
  fixture.connection.mockReset().mockResolvedValue({ data: { connectedAt: null } })
  document.documentElement.dataset.theme = 'v8'
})
afterEach(() => { cleanup(); delete document.documentElement.dataset.theme })

it('飲食店：業種・配達のつながり・並びがそろうまで行の形で待ち、出た項目は後から増えない', async () => {
  const order = later<typeof settings>(), delivery = later<unknown>()
  fixture.get.mockReturnValue(order.promise); fixture.connection.mockReturnValue(delivery.promise)
  const view = render(<Sidebar />)
  await pass(400)
  expect(hrefs()).toEqual([])
  expect(screen.getAllByLabelText('メニューを読み込んでいます')[0].getAttribute('aria-busy')).toBe('true')

  fixture.style = { data: { style: 'restaurant' }, status: 'ready' }
  view.rerender(<Sidebar />)
  await pass(400)
  expect(hrefs()).toEqual([])
  delivery.resolve({ data: { connectedAt: '2026-12-01T00:00:00Z' } })
  await pass(400)
  expect(hrefs()).toEqual([])
  order.resolve(settings)
  await waitFor(() => expect(hrefs().length).toBeGreaterThan(5), { timeout: 4000 })
  const first = hrefs()
  expect(first.length).toBeGreaterThan(5)
  expect(screen.queryByLabelText('メニューを読み込んでいます')).toBeNull()
  await pass(500)
  expect(hrefs()).toEqual(first)
})

it('並びや配達のつながりを読めない時は待ち続けず、元の並びで項目を出す', async () => {
  fixture.style = { data: { style: 'restaurant' }, status: 'ready' }
  fixture.get.mockRejectedValue(new Error('failed')); fixture.connection.mockRejectedValue(new Error('failed'))
  render(<Sidebar />)
  await waitFor(() => expect(hrefs().length).toBeGreaterThan(5), { timeout: 4000 })
  expect(hrefs().length).toBeGreaterThan(5)
  expect(screen.queryByLabelText('メニューを読み込んでいます')).toBeNull()
})

it('開いた直後、アカウントが決まる前は一部の項目を先に出さず、決まってから全部をまとめて出す', async () => {
  fixture.account = { id: null, loading: true }
  fixture.style = { data: null, status: 'idle' }
  const view = render(<Sidebar />)
  expect(hrefs()).toEqual([])
  await pass(400)
  expect(hrefs()).toEqual([])
  fixture.account = { id: 'account-1', loading: false }
  fixture.style = { data: { style: 'restaurant' }, status: 'ready' }
  view.rerender(<Sidebar />)
  await waitFor(() => expect(hrefs().length).toBeGreaterThan(5), { timeout: 4000 })
})

it('アカウントを読み終えても選べる物が無い時は、待ち続けずに必ず出す項目を出す', async () => {
  fixture.account = { id: null, loading: false }
  fixture.style = { data: null, status: 'idle' }
  render(<Sidebar />)
  await pass(400)
  expect(hrefs()).toContain('/')
})
