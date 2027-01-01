// @vitest-environment happy-dom
/* 予約サイトの知らせは管理画面とメールで届ける。メールが届かない人は、知らせる相手の横と選ぶ窓で理由を出す。 */
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ mode: 'responsible' as string, ids: [] as string[] }))
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams() }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a' }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {}, useHideSettingsNav: () => {} }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/lib/api', async load => ({ ...await load<typeof import('@/lib/api')>(), fetchApi: async () => ({ data: [] }) }))
const member = (id: string, staff_name: string, role: string, emailUnavailableReason: string | null, line_uid: string | null = 'U1') =>
  ({ id, staff_name, role, emailUnavailableReason, line_uid, store_id: 'current', status: 'active' })
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: {
  listStores: async () => ({ data: { stores: [{ id: 'current', name: '現在の店', line_account_id: 'a', status: 'active' }] } }),
  storeContext: async () => ({ data: { selectedStore: { id: 'current', name: '現在の店' } } }),
  mediaLinks: async () => ({ data: [{ code: 'fixture', name: '人工媒体', acceptsReservations: true, pageUrl: null, loginUrl: null, closeOnBooking: false, version: 1 }] }),
  reservationLink: async () => ({ data: { url: 'https://fixture.invalid/reserve', html: '', available: true } }),
  closeNotificationSettings: async () => ({ data: { notifyReopen: true, recipientMode: net.mode, membershipIds: net.ids, version: 1 } }),
  snapshot: async () => ({ data: { memberships: [
    member('m1', '店長の見本', 'store_manager', null, null),
    member('m2', '担当の見本', 'staff', 'メールが無いため届きません'),
    member('m3', '未確認の見本', 'staff', 'メールが未確認のため届きません'),
  ] } }),
} }))
import BookingMedia from './screen'
afterEach(cleanup)

const open = async (mode: string, ids: string[] = []) => {
  net.mode = mode; net.ids = ids
  render(<BookingMedia />)
  await screen.findByText('管理画面とスタッフのメールに届きます')
  return screen.getByRole('region', { name: 'ほかの予約サイトの空きを閉じるお知らせ' })
}

it('選んだ人のうち、メールが届かない人だけを名前と理由で出す', async () => {
  const section = await open('selected', ['m1', 'm2'])
  await within(section).findByText('担当の見本：メールが無いため届きません')
  expect(section.textContent).toContain('メールが届かない人が 1 人います。管理画面のお知らせには出ます。')
  expect(section.textContent).not.toContain('未確認の見本')
})

it('店長だけに知らせるときは店長を見て、全員に届くなら帯を出さない', async () => {
  const section = await open('manager')
  await within(section).findByRole('button', { name: '店長' })
  expect(section.textContent).not.toContain('メールが届かない人が')
})

it('当日の責任者は日によって変わるので、この店の担当全員から見る', async () => {
  const section = await open('responsible')
  await within(section).findByText('担当の見本：メールが無いため届きません')
  expect(section.textContent).toContain('未確認の見本：メールが未確認のため届きません')
})

it('選ぶ窓は、LINEのつながりではなくメールの理由を名前の下に出す', async () => {
  const section = await open('selected', ['m1'])
  fireEvent.click(await within(section).findByRole('button', { name: /店長の見本/ }))
  const dialog = await screen.findByRole('dialog', { name: '知らせる相手' })
  expect(dialog.textContent).toContain('メールが無いため届きません（管理画面には出ます）')
  expect(dialog.textContent).not.toContain('LINE とつないでいません')
})
