// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { expectPermissionLocked } from '@/test-utils/permission-locked-control'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const api = vi.hoisted(() => ({ list: vi.fn(), history: vi.fn(), operate: vi.fn(), grant: vi.fn() }))
vi.mock('@/lib/api/helpers/booking-entitlements', () => ({ bookingEntitlementsApi: api }))
vi.mock('@/lib/line-accounts-cache', () => ({ loadLineAccounts: async () => ({ success: true, data: [{ id: 'account-a', name: '確認用の店' }] }) }))
vi.mock('@/lib/use-running-version', () => ({ useRunningVersion: () => ({ detail: { deploy_env: 'staging' }, statusText: '' }) }))

import EntitlementsCard from './entitlements'

const ticket = {
  id: 'ticket-1',
  line_account_id: 'account-a',
  friend_id: 'friend-a',
  menu_id: null,
  name: 'カット券',
  kind: 'ticket' as const,
  remaining: 5,
  monthly_limit: null,
  valid_from: '2026-01-01T00:00:00.000Z',
  expires_at: '2027-01-01T00:00:00.000Z',
  status: 'active' as const,
  version: 3,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  monthUsed: 0,
  monthAllowance: null,
  monthRemaining: null,
  periodStart: '2026-12-01T00:00:00.000Z',
  periodEnd: '2027-01-01T00:00:00.000Z',
}

beforeEach(() => {
  verifiedStaffRole('owner')
  api.list.mockResolvedValue({ success: true, data: [ticket] })
  api.history.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  verifiedStaffRole(null)
})

it.each(['viewer', 'staff'] as const)('変更権限がない%sにも手で入れる・行メニューの変更操作を灰色＋理由で残し、履歴だけ開けてAPIを呼ばない', async (currentRole) => {
  verifiedStaffRole(currentRole)
  render(<EntitlementsCard accountId="account-a" friendId="friend-a" friendName="確認用の友だち" canEdit={false} />)
  await screen.findByText('カット券')

  const addButton = screen.getByRole('button', { name: '手で入れる' })
  await expectPermissionLocked(addButton)
  expect(screen.queryByRole('dialog', { name: '回数券を手で入れる' })).toBeNull()

  const rowMenuButton = screen.getByRole('button', { name: 'カット券の操作' })
  fireEvent.click(rowMenuButton)
  const historyItem = await screen.findByRole('menuitem', { name: '履歴を見る' })
  expect(historyItem.getAttribute('aria-disabled')).toBeNull()

  for (const label of ['回数を足す', '残りを編集する', '期限を延ばす', '取り消す']) {
    await expectPermissionLocked(screen.getByRole('menuitem', { name: label }))
  }
  expect(screen.queryByRole('dialog', { name: '回数券を手で入れる' })).toBeNull()

  fireEvent.click(historyItem)
  const drawer = await screen.findByRole('dialog', { name: 'カット券' })
  await expectPermissionLocked(within(drawer).getByRole('button', { name: '手で入れる' }))
  expect(screen.queryByRole('dialog', { name: '回数券を手で入れる' })).toBeNull()
  expect(api.grant).not.toHaveBeenCalled()
  expect(api.operate).not.toHaveBeenCalled()
})
