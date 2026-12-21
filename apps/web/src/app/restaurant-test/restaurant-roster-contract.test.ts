// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  storeGroups: vi.fn(),
  loginMembers: vi.fn(),
  listIntakeAddresses: vi.fn(),
  createMembership: vi.fn(),
  notifySaved: vi.fn(),
}))

const emptyAccounts: never[] = []
const stableStepUp = { gate: vi.fn(), cancel: vi.fn(), prompt: null }
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: emptyAccounts }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner', canManageRole: () => true }))
vi.mock('@/components/step-up-prompt', () => ({
  useStepUpGate: () => stableStepUp,
  isStepUpRequired: () => false,
}))
vi.mock('@/components/shared/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/toast')>()),
  notifySaved: fixture.notifySaved,
}))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: fixture }))

import OrganizationV8 from '@/v8/restaurant/organization/organization'

const snapshotData = {
  organization: { id: 'org-1', account_id: 'account-1', tenant_id: null, tenant_name: null, name: 'テスト組織', status: 'active' },
  stores: [{ id: 'store-1', organization_id: 'org-1', name: '銀座店', code: 'GINZA', area: null, capacity: 10, timezone: 'Asia/Tokyo', status: 'active', line_status: 'connected', google_status: 'unconfigured', line_account_id: 'account-1', line_account_name: '銀座' }],
  memberships: [{ id: 'm-1', organization_id: 'org-1', store_id: 'store-1', staff_name: '店長太郎', email: null, role: 'store_manager', line_uid: null, google_email: null, status: 'active' }],
  tables: [], menuItems: [], reservations: [], reservationTotal: 0, inventory: [], approvals: [], connectors: [], reviews: [], posts: [], lineFlows: [],
}

beforeEach(() => {
  fixture.snapshot.mockResolvedValue({ data: snapshotData })
  fixture.storeGroups.mockResolvedValue({ data: [] })
  fixture.loginMembers.mockResolvedValue({ data: [] })
  fixture.listIntakeAddresses.mockResolvedValue({ data: [] })
  fixture.createMembership.mockResolvedValue({ success: true })
  fixture.notifySaved.mockReset()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('飲食店向けユーザー一覧は名簿と明示する', () => {
  it('一覧は権限適用ではなく名簿と説明し、店舗管理者に承認権限ありと書かない', async () => {
    render(React.createElement(OrganizationV8))
    expect(await screen.findByText(/この一覧は名簿です/)).toBeTruthy()
    expect(screen.getByText(/ログイン中のスタッフの役割（オーナー・管理者・スタッフ）/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('権限は飲食店向け領域の中だけに適用します')
    expect(document.body.textContent).not.toContain('承認権限あり')
  })

  it('ユーザー追加の完了文は権限付与と読めない書き方にする', async () => {
    render(React.createElement(OrganizationV8))
    fireEvent.click(await screen.findByRole('button', { name: 'ユーザーを追加する' }))
    const nameInput = document.querySelector('input[name="staffName"]') as HTMLInputElement
    expect(nameInput).toBeTruthy()
    fireEvent.change(nameInput, { target: { value: '鈴木 花子' } })
    fireEvent.submit(nameInput.form!)
    await waitFor(() => expect(fixture.createMembership).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(fixture.notifySaved).toHaveBeenCalledWith(expect.stringContaining('飲食店向けの名簿へ追加しました')))
  })
})
