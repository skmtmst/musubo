// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { snapshotOf } from '../booking-kit/test-data'

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  storeContext: vi.fn(),
  createMenu: vi.fn(),
  updateMenu: vi.fn(),
}))
const role = vi.hoisted(() => ({ value: 'owner' as string | null }))
const fetchApi = vi.hoisted(() => vi.fn())
const nav = vi.hoisted(() => ({ push: vi.fn(), params: new URLSearchParams() }))

vi.mock('@/components/shared/allergy-field', () => ({ default: () => null }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }),
}))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => role.value,
  canManageRole: (r: string | null) => r === 'owner' || r === 'admin', canAdministerRole: (r: string | null) => r === 'owner' || r === 'admin',
}))
vi.mock('@/lib/api', async (load) => ({ ...(await load<typeof import('@/lib/api')>()), fetchApi }))
vi.mock('@/components/shell/page-chrome', async (load) => ({
  ...(await load<typeof import('@/components/shell/page-chrome')>()),
  usePageTitle: vi.fn(),
}))
vi.mock('next/navigation', async (load) => ({
  ...(await load<typeof import('next/navigation')>()),
  useRouter: () => ({ push: nav.push, replace: nav.push, back: vi.fn(), prefetch: vi.fn(), refresh: vi.fn(), forward: vi.fn() }),
  useSearchParams: () => nav.params,
  usePathname: () => '/restaurant-test/menu',
}))

import MenuPage from './menu'

describe('飲食店メニュー一覧の共通構成と変更予定価格の表示', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    role.value = verifiedStaffRole('owner')
    nav.params = new URLSearchParams()
    fixture.storeContext.mockResolvedValue({ data: { selectedStore: null } })
    fixture.updateMenu.mockResolvedValue({ success: true })
    fetchApi.mockResolvedValue({ success: true })
  })

  afterEach(() => {
    cleanup()
  })

  it('アレルギー件数を共通の案内帯で示し、カード外枠のない共通表で名前を1行に保ちながら変更予定価格を落とさない', async () => {
    const data = snapshotOf()
    data.menuItems = [
      {
        ...data.menuItems[0],
        id: 'm-approved',
        allergens_json: '["卵"]',
        name: '秋の鹿肉コース',
        price: 8800,
        status: 'active',
        pendingPrice: 9900,
        pendingEffectiveAt: '2099-01-01T00:00:00Z',
        priceChangeStatus: 'approved',
      },
      {
        ...data.menuItems[1],
        id: 'm-pending',
        allergens_json: '[]',
        name: 'ランチコース',
        kind: 'course',
        duration_minutes: 90,
        price: 4200,
        status: 'active',
        pendingPrice: 4500,
        pendingEffectiveAt: null,
        priceChangeStatus: 'pending',
      },
    ]
    fixture.snapshot.mockResolvedValue({ data })

    render(<MenuPage />)

    const table = await screen.findByRole('table', { name: 'メニュー一覧' })
    expect(table.closest('[data-design-part="card"]')).toBeNull()

    const createButton = screen.getByRole('button', { name: /メニューを作る/ })
    expect(createButton.getAttribute('data-guide-anchor')).toBe('menu.create')
    expect(createButton.closest('[data-shared-part="list-toolbar"]')).not.toBeNull()

    const allergyText = screen.getByText('アレルギー登録 1件')
    const allergyNotice = allergyText.closest('[data-design-part="notice"]')
    expect(allergyNotice?.getAttribute('data-tone')).toBe('info')

    expect(table.querySelectorAll('[data-list-name-description]')).toHaveLength(0)

    const approvedRow = screen.getByRole('row', { name: /秋の鹿肉コース/ })
    expect(within(approvedRow).getByText('1名 ¥8,800')).toBeTruthy()
    expect(within(approvedRow).getByText(/変更後 1名 ¥9,900/)).toBeTruthy()
    expect(within(approvedRow).getByText(/2099/)).toBeTruthy()
    expect(within(approvedRow).getByText('開始待ち')).toBeTruthy()

    const pendingRow = screen.getByRole('row', { name: /ランチコース/ })
    expect(within(pendingRow).getByText('1名 ¥4,200')).toBeTruthy()
    expect(within(pendingRow).getByText('申請価格 1名 ¥4,500・日時未定')).toBeTruthy()
    expect(within(pendingRow).getByText('申請中')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'メニュー一覧の説明' }))
    expect(await screen.findByText(/参照中のメニューは削除できません/)).toBeTruthy()
  })
})
