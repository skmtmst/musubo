// @vitest-environment happy-dom
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import type { AccountStyle, StaffMember } from '@line-crm/shared'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MENU_SECTIONS } from '@/lib/menu'
import { INBOX_READ_REFRESH_EVENT, UNANSWERED_REFRESH_EVENT } from '@/lib/events'

const fixture = vi.hoisted(() => ({
  summary: vi.fn(), accounts: vi.fn(), getHealth: vi.fn(),
  visibility: vi.fn(),
  get: vi.fn(),
  unansweredCount: vi.fn(),
  accountId: 'account-1',
  emailInboxEnabled: false,
  pathname: '/',
  style: 'restaurant' as AccountStyle,
}))

const localStorageValues = new Map<string, string>()
const testLocalStorage = {
  getItem: (key: string) => localStorageValues.get(key) ?? null,
  setItem: (key: string, value: string) => { localStorageValues.set(key, String(value)) },
  removeItem: (key: string) => { localStorageValues.delete(key) },
  clear: () => { localStorageValues.clear() },
}
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: testLocalStorage })
Object.defineProperty(window, 'localStorage', { configurable: true, value: testLocalStorage })

vi.mock('next/navigation', () => ({ usePathname: () => fixture.pathname }))
vi.mock('next/link', async () => {
  const React = await import('react')
  return { default: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => React.createElement('a', { href, ...props }, children) }
})
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.accountId, selectedAccount: { emailInboxEnabled: fixture.emailInboxEnabled } }) }))
vi.mock('@/lib/use-brand', () => ({ useBrand: () => ({ name: '会社', iconUrl: null }) }))
vi.mock('@/components/layout/sidebar-identity', () => ({ default: () => <div>identity</div> }))
vi.mock('@/components/layout/sidebar-version', () => ({ default: () => <div>version</div> }))
vi.mock('@/components/hq/account-menu', () => ({ default: () => <div>hq</div>, SidebarAccountMenu: ({ hq }: { hq: boolean }) => <div data-testid="sidebar-account">{hq ? 'me-hq' : 'me-store'}</div> }))
vi.mock('@/lib/api', () => ({
  api: {
    featureSettings: {
      visibility: fixture.visibility,
      get: fixture.get,
    },
    chats: { quickCounts: fixture.unansweredCount },
    nenMembers: { overview: vi.fn(async () => ({ success: true, data: { pendingPhotos: 0 } })) },
    health: { summary: fixture.summary, accounts: fixture.accounts, getHealth: fixture.getHealth },
  },
}))

vi.mock('@/hooks/use-account-style', () => ({ useAccountStyle: () => ({ data: { style: fixture.style }, status: 'ready', error: null, reload: vi.fn() }) }))
import Sidebar, { clearSidebarCountCache } from './sidebar'
import { clearFeatureVisibilityCache } from '@/lib/feature-visibility-cache'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** 全部の任意機能を on にした応答（組の出方だけを見るため）。 */
const ALL_FEATURES_ON: Record<string, boolean> = Object.fromEntries(
  MENU_SECTIONS.flatMap((section) => section.items)
    .map((item) => item.featureKey)
    .filter((key): key is string => Boolean(key))
    .map((key) => [key, true]),
)
ALL_FEATURES_ON.specialized_ec_commerce = true

/** : 設定は下の歯車から開く。定義は設定内のナビゲーションに残す。 */

async function renderSidebar(props: { friendAttributesV2Mode?: boolean } = {}) {
  const view = render(<Sidebar {...props} />)
  await waitFor(() => expect(fixture.visibility).toHaveBeenCalled())
  await act(async () => { await Promise.resolve() })
  return view
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  forgetStaffIdentity()
  clearFeatureVisibilityCache()
  clearSidebarCountCache()
  fixture.emailInboxEnabled = false
  fixture.pathname = '/'
  fixture.summary.mockReset().mockResolvedValue({ success: true, data: { warningCount: 2, dangerCount: 3 } })
  fixture.accounts.mockReset()
  fixture.getHealth.mockReset()
  fixture.visibility.mockResolvedValue({ success: true, data: { features: ALL_FEATURES_ON } })
  fixture.get.mockResolvedValue({ success: true, data: { features: ALL_FEATURES_ON, sidebarOrder: null, sidebarItemOrder: null, specializedFeatureKeys: [] } })
  fixture.unansweredCount.mockResolvedValue({ success: true, data: { all: 0, reply: 0, overdue: 0 } })
  window.localStorage.clear()
  window.localStorage.setItem('lh_staff_role', 'owner')
  rememberStaffIdentity({ role: 'owner' } as StaffMember)
})
afterEach(() => { cleanup(); vi.useRealTimers(); delete document.documentElement.dataset.theme })

describe('サイドバーの運用警告', () => {
  it('要約を1回取得し、アカウント別の取得をしない', async () => {
    await renderSidebar()
    await waitFor(() => expect(fixture.summary).toHaveBeenCalledTimes(1))
    expect(fixture.accounts).not.toHaveBeenCalled()
    expect(fixture.getHealth).not.toHaveBeenCalled()
  })
  it('5分ごとと更新の合図で取り直す', async () => {
    await renderSidebar()
    await waitFor(() => expect(fixture.summary).toHaveBeenCalledTimes(1))
    await act(async () => { await vi.advanceTimersByTimeAsync(299999) })
    expect(fixture.summary).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(fixture.summary).toHaveBeenCalledTimes(2)
    await act(async () => { window.dispatchEvent(new Event(UNANSWERED_REFRESH_EVENT)); await Promise.resolve() })
    expect(fixture.summary).toHaveBeenCalledTimes(3)
  })
})

 it('左メニューは選択した店の個人未読会話数を表示し、既読保存後に更新する', async () => {
  fixture.unansweredCount.mockResolvedValue({ success: true, data: { all: 2, reply: 0, overdue: 0 } })
  const view = await renderSidebar()
  const inbox = () => view.container.querySelector('a[href="/chats"]')!
  await waitFor(() => expect(inbox().textContent).toContain('2'))
  expect(fixture.unansweredCount).toHaveBeenCalledWith({ accountId: fixture.accountId, unreadOnly: true, channel: 'line' })
  fixture.unansweredCount.mockResolvedValue({ success: true, data: { all: 0, reply: 0, overdue: 0 } })
  await act(async () => { window.dispatchEvent(new Event(INBOX_READ_REFRESH_EVENT)); await Promise.resolve() })
  await waitFor(() => expect(inbox().textContent).not.toContain('2'))
 })

it('メール有効時はすべての未読会話を数え、無効にしたらLINEだけに戻す', async () => {
  fixture.emailInboxEnabled = true
  fixture.unansweredCount.mockImplementation(async ({channel}) => ({success:true,data:{all:channel==='all'?3:1,reply:0,overdue:0}}))
  const view = await renderSidebar()
  const inbox = () => view.container.querySelector('a[href="/chats"]')!
  await waitFor(() => expect(inbox().getAttribute('data-rail-count')).toBe('3'))
  expect(fixture.unansweredCount).toHaveBeenCalledWith({accountId:fixture.accountId,unreadOnly:true,channel:'all'})
  fixture.emailInboxEnabled = false
  view.rerender(<Sidebar />)
  await waitFor(() => expect(inbox().getAttribute('data-rail-count')).toBe('1'))
  expect(fixture.unansweredCount).toHaveBeenLastCalledWith({accountId:fixture.accountId,unreadOnly:true,channel:'line'})
})
