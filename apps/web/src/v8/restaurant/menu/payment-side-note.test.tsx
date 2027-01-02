// @vitest-environment happy-dom
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// 日付の見本を作る前に日本時間で固定し、待ち合わせのタイマーは動かす。
vi.hoisted(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
})

const fixture = vi.hoisted(() => ({ snapshot: vi.fn(), createMenu: vi.fn(), updateMenu: vi.fn() }))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const fetchApi = vi.hoisted(() => vi.fn())

const account = vi.hoisted(() => ({ id: 'account-1' }))
vi.mock('@/components/shared/allergy-field', () => ({ default: () => null }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: account.id, accounts: [] }) }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => role.value, canManageRole: (r: string | null) => r === 'owner' || r === 'admin', canAdministerRole: (r: string | null) => r === 'owner' || r === 'admin' }))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi }))
const nav = vi.hoisted(() => ({ push: vi.fn(), params: new URLSearchParams() }))
const chromeTitle = vi.hoisted(() => vi.fn())
vi.mock('@/components/shell/page-chrome', async load => ({ ...(await load<typeof import('@/components/shell/page-chrome')>()), usePageTitle: chromeTitle }))
vi.mock('next/navigation', async (load) => ({
  ...(await load<typeof import('next/navigation')>()),
  useRouter: () => ({ push: nav.push, replace: nav.push, back: vi.fn(), prefetch: vi.fn(), refresh: vi.fn(), forward: vi.fn() }),
  useSearchParams: () => nav.params,
  usePathname: () => '/restaurant-test/menu',
}))

import MenuEditPage from './edit'
import { snapshotOf } from '../booking-kit/test-data'

beforeEach(() => {
  account.id = 'account-1'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T12:00:00+09:00'))
  role.value = verifiedStaffRole('owner')
  nav.params = new URLSearchParams()
  fixture.snapshot.mockResolvedValue({ data: snapshotOf() })
  fixture.createMenu.mockResolvedValue({ success: true })
  fixture.updateMenu.mockResolvedValue({ success: true })
  fetchApi.mockResolvedValue({ success: true })
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, data: {} })))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllGlobals(); verifiedStaffRole(null) })

/* お支払いの欄が出るのは保存済みのコースだけ。説明もその場合ごとに分ける。 */
async function openMenu(query: string) {
  nav.params = new URLSearchParams(query)
  render(<MenuEditPage />)
  await screen.findByLabelText('価格（税込）')
}
const help = () => {
  const button = screen.queryByRole('button', { name: 'お支払いの説明' })
  if (!button) return null
  fireEvent.click(button)
  return document.body.textContent ?? ''
}

it('新しいコースでは、保存するとお支払いの欄が出ることを伝える', async () => {
  await openMenu('store=store-1')
  expect(help()).toContain('保存すると、このページにお支払いの欄が出ます。')
  expect(document.body.textContent).toContain('お支払いの方法は、コースを追加したあとにこのページで決められます。')
})

it('保存済みのコースでは、お支払いの「？」で案内の名前と、お客さまの進み方を伝える', async () => {
  await openMenu('id=m1')
  await screen.findByRole('heading', { name: 'お支払い' })
  const text = help()
  expect(text).toContain('この欄に「お支払いをつなぐ」の案内が出ます。')
  expect(text).toContain('払われないと仮の予約は取り消します。')
  expect(text).not.toContain('保存すると')
})

it('単品にはお支払いの欄が無いので、お支払いの説明を出さない', async () => {
  await openMenu('id=m2')
  expect(screen.queryByRole('heading', { name: 'お支払い' })).toBeNull()
  expect(help()).toBeNull()
})
