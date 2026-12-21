// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'

const fixture = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
  return {
    snapshot: vi.fn(),
    decideApproval: vi.fn(),
    role: 'owner' as string | null,
  }
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }),
}))
vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: { snapshot: fixture.snapshot, decideApproval: fixture.decideApproval },
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fixture.role,
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
}))

import ApprovalsV8 from './approvals'

const twoPendingSnapshot = {
  organization: { id: 'org', name: '試験組織' },
  stores: [{ id: 'store', name: '試験店', code: 'S', status: 'active', line_account_id: 'account-1', capacity: 10 }],
  approvals: [
    {
      id: 'apr-1',
      store_id: 'store',
      kind: 'menu_change',
      title: '春のコース価格改定',
      status: 'pending',
      requested_by: '店長',
      review_comment: null,
      created_at: '2026-09-29T09:40:00Z',
      payload_json: JSON.stringify({ before: '¥3,800', after: '¥4,200' }),
    },
    {
      id: 'apr-2',
      store_id: 'store',
      kind: 'menu_change',
      title: '夏のコース価格改定',
      status: 'pending',
      requested_by: '店長',
      review_comment: null,
      created_at: '2026-09-28T09:40:00Z',
      payload_json: JSON.stringify({ before: '¥4,500', after: '¥4,800' }),
    },
  ],
  memberships: [],
  reservations: [],
  tables: [],
  inventory: [],
  menuItems: [],
  connectors: [],
  reviews: [],
  posts: [],
  lineFlows: [],
}

beforeEach(() => {
  fixture.role = verifiedStaffRole('owner')
  fixture.snapshot.mockResolvedValue({ data: twoPendingSnapshot })
})

afterEach(() => {
  cleanup()
  verifiedStaffRole(null)
  vi.resetAllMocks()
})

it('承認待ちカードが2件あるとき、1件目の「承認する」を二度押ししても1回しか呼ばれず、押したカードだけスピナーが出て2件目は連動して回らず、失敗時に戻る', async () => {
  let rejectApprove!: (reason?: unknown) => void
  fixture.decideApproval.mockImplementationOnce(
    () => new Promise((_resolve, reject) => { rejectApprove = reject }),
  )

  render(<ApprovalsV8 />)
  await screen.findByText('春のコース価格改定')
  const buttons = screen.getAllByRole('button', { name: '承認する' })
  expect(buttons).toHaveLength(2)

  fireEvent.click(buttons[0]!)
  fireEvent.click(buttons[0]!)

  expect(fixture.decideApproval).toHaveBeenCalledTimes(1)
  expect(fixture.decideApproval).toHaveBeenCalledWith('account-1', 'apr-1', 'approve', undefined)

  await waitFor(() => {
    expect(buttons[0]!.getAttribute('aria-busy')).toBe('true')
  })
  // 2枚目のカードは連動して回らない
  expect(buttons[1]!.getAttribute('aria-busy')).not.toBe('true')
  expect((buttons[1] as HTMLButtonElement).disabled).toBe(true)

  await act(async () => {
    rejectApprove(new Error('network'))
  })

  await waitFor(() => {
    expect(buttons[0]!.getAttribute('aria-busy')).not.toBe('true')
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(false)
    expect((buttons[1] as HTMLButtonElement).disabled).toBe(false)
  })
})
