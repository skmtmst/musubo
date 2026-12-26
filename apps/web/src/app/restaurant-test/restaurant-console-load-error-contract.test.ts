// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  accountId: 'account-1' as string | null,
}))

const stableTableDef = { begin: () => 1, accept: () => {}, tableDefinition: undefined }
const emptyAccounts: never[] = []
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: fixture.accountId, accounts: emptyAccounts }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', useIsStoreDevice: () => false }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: { snapshot: fixture.snapshot } }))
vi.mock('@/v8/restaurant/booking-kit/use-table-definition', () => ({
  useTableDefinition: () => stableTableDef,
}))

import RestaurantShell from '@/v8/restaurant/booking-kit/shell'

const baseSnapshot = {
  organization: { id: 'org-1', account_id: 'account-1', tenant_id: null, tenant_name: null, name: 'テスト組織', status: 'active' },
  stores: [{ id: 'store-1', organization_id: 'org-1', name: '銀座店', code: 'GINZA', area: null, capacity: 10, timezone: 'Asia/Tokyo', status: 'active', line_status: 'connected', google_status: 'unconfigured', line_account_id: 'account-1', line_account_name: '銀座' }],
  memberships: [], tables: [], menuItems: [], reservations: [], reservationTotal: 0, inventory: [], approvals: [], connectors: [], reviews: [], posts: [], lineFlows: [],
}

beforeEach(() => {
  fixture.accountId = 'account-1'
  fixture.snapshot.mockReset()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('飲食店コンソールの読み込み失敗と未登録の区別', () => {
  it('取得失敗時は未登録画面に落とさず失敗表示と再読込口を出し、再読込で復旧する', async () => {
    fixture.snapshot
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: baseSnapshot })

    render(
      React.createElement(
        RestaurantShell,
        {
          boardId: 'TEST',
          title: 'テスト画面',
          description: '説明',
        } as Omit<React.ComponentProps<typeof RestaurantShell>, 'children'>,
        ((ctx) => React.createElement('div', null, `読み込み完了:${ctx.store?.name}`)) as unknown as React.ReactNode,
      ),
    )

    const retry = await screen.findByRole('button', { name: 'もう一度読み込む' })
    expect(screen.queryByText('店舗が登録されていません')).toBeNull()
    fireEvent.click(retry)
    await waitFor(() => expect(screen.getByText('読み込み完了:銀座店')).toBeTruthy())
    expect(fixture.snapshot).toHaveBeenCalledTimes(2)
  })

  it('未登録の組織のときは未登録の案内を出す', async () => {
    fixture.snapshot.mockResolvedValue({ data: { ...baseSnapshot, organization: null, stores: [] } })

    render(
      React.createElement(
        RestaurantShell,
        {
          boardId: 'TEST',
          title: 'テスト画面',
          description: '説明',
        } as Omit<React.ComponentProps<typeof RestaurantShell>, 'children'>,
        (() => React.createElement('div', null, '本体')) as unknown as React.ReactNode,
      ),
    )

    expect(await screen.findByText('店舗が登録されていません')).toBeTruthy()
    expect(screen.getByText('統括から店舗を登録してください。')).toBeTruthy()
  })
})
