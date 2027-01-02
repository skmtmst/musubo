// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StaffMember } from '@line-crm/shared'

// 役割・理由・帯は本物の部品を通し、外へ出る通信だけを数える。
const net = vi.hoisted(() => ({ contextId: null as string | null, me: vi.fn(), list: vi.fn(), context: vi.fn(), select: vi.fn(), media: vi.fn(), save: vi.fn(), link: vi.fn(), notice: vi.fn(), saveNotice: vi.fn(), fetchApi: vi.fn() }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/settings/booking-media', useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a' }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {}, useHideSettingsNav: () => {} }))
vi.mock('@/lib/api', async load => {
  const real = await load<typeof import('@/lib/api')>()
  return { ...real, api: { ...real.api, staff: { ...real.api.staff, me: net.me } }, fetchApi: net.fetchApi }
})
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: {
  listStores: net.list, storeContext: net.context, selectStore: net.select,
  mediaLinks: net.media, saveMediaLink: net.save, reservationLink: net.link,
  closeNotificationSettings: net.notice, saveCloseNotificationSettings: net.saveNotice,
  snapshot: async () => ({ data: { memberships: [] } }),
} }))
import BookingMedia from './screen'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { READ_ONLY_MESSAGE } from '@/components/shared/read-only-notice'

const SHOW = 'この店舗を表示店舗にする'
const viewer = { role: 'staff', readOnly: true, roleBundle: 'view_only' }
const medium = (code: string, name: string, closeOnBooking: boolean) => ({ code, name, acceptsReservations: true, emailImportSupported: true, pageUrl: null, loginUrl: null, closeOnBooking, version: 1 })
function signIn(identity: object) {
  const member = { id: 'm', name: '担当', ...identity } as StaffMember
  net.me.mockResolvedValue({ success: true, data: member })
  rememberStaffIdentity(member)
}
const calls = () => Object.entries(net).flatMap(([name, fn]) => typeof fn === 'function' ? [[name, fn.mock.calls.length]] : [])
const reasonOf = (button: HTMLElement) => (button.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent ?? '').join('')
const bands = () => document.querySelectorAll('[data-read-only-notice]')

beforeEach(() => {
  vi.resetAllMocks(); net.contextId = null
  net.list.mockResolvedValue({ data: { stores: [{ id: 'current', name: '現在の店', line_account_id: 'a', status: 'active' }] } })
  net.context.mockImplementation(async () => ({ data: { selectedStore: net.contextId ? { id: net.contextId, name: '店' } : null } }))
  net.select.mockImplementation(async (_account, id) => { net.contextId = id; return { data: { selectedStore: { id, name: '店' } } } })
  net.media.mockResolvedValue({ data: [medium('hotpepper', 'ホットペッパー', true), medium('tabelog', '食べログ', false)] })
  net.fetchApi.mockResolvedValue({ data: [{ code: 'hotpepper', emailImportEnabled: false, emailImportVersion: 2, heldCount: 2, upcomingExpiringCount: 2, daysUntilNearestUpcomingHeldExpiry: 5 }] })
  net.link.mockResolvedValue({ data: { url: 'https://fixture.invalid/reserve', html: '', available: true } })
  net.notice.mockResolvedValue({ data: { notifyReopen: true, recipientMode: 'responsible', membershipIds: [], version: 1 } })
})
afterEach(() => { cleanup(); forgetStaffIdentity() })

it('閲覧のみには変えるボタンを消さず灰色と理由で出し、押しても何も送らず窓も開かない', async () => {
  signIn(viewer)
  render(<BookingMedia />)
  await screen.findAllByText('ホットペッパー')
  const buttons = [
    await screen.findByRole('button', { name: SHOW }),
    await screen.findByRole('button', { name: 'つなぎ直す・保管を選ぶ' }),
    await screen.findByRole('button', { name: '全部の媒体にする' }),
    document.querySelector<HTMLElement>('[aria-label="ほかの予約サイトの空きを閉じるお知らせ"] button[aria-haspopup="dialog"]')!,
  ]
  await act(async () => {})
  const before = calls()
  for (const button of buttons) {
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(reasonOf(button)).toContain(PERMISSION_LOCK_REASON.viewer)
    await act(async () => { fireEvent.click(button); fireEvent.keyDown(button, { key: 'Enter' }); fireEvent.keyDown(button, { key: ' ' }) })
  }
  expect(calls()).toEqual(before)
  expect(net.select).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: '保存する' })).toBeNull()
})

it('閲覧のみの帯は、設定が見える時も店舗が違う時も1回だけ出す', async () => {
  signIn(viewer)
  const view = render(<BookingMedia />)
  await screen.findAllByText('ホットペッパー')
  expect(bands()).toHaveLength(1)
  expect(bands()[0].textContent).toContain(READ_ONLY_MESSAGE)
  view.unmount()
  net.contextId = 'other'
  render(<BookingMedia />)
  await screen.findByRole('button', { name: 'この店舗に切り替えて表示する' })
  expect(bands()).toHaveLength(1)
})

it.each(['owner', 'admin', 'staff'])('%s は帯なしで、今までどおり表示店舗にできる', async role => {
  signIn({ role })
  render(<BookingMedia />)
  const button = await screen.findByRole('button', { name: SHOW })
  expect(button.getAttribute('aria-disabled')).not.toBe('true')
  expect(bands()).toHaveLength(0)
  fireEvent.click(button)
  await waitFor(() => expect(net.select).toHaveBeenCalledExactlyOnceWith('a', 'current'))
  await waitFor(() => expect(screen.queryByRole('button', { name: SHOW })).toBeNull())
})

it('役割を確かめている間は、表示店舗のボタンも帯も出さない', async () => {
  net.me.mockReturnValue(new Promise(() => {}))
  render(<BookingMedia />)
  await screen.findAllByText('ホットペッパー')
  expect(screen.queryByRole('button', { name: SHOW })).toBeNull()
  expect(bands()).toHaveLength(0)
})
