// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import DetailDialog from '../../restaurant-reservations/detail-dialog'
import ListDrawer from './list-detail-drawer'
import DeviceDrawer from './store-device-detail-drawer'
import { reservation, tables, menuItems } from '../booking-kit/test-data'
const api = vi.hoisted(() => ({ customerHistory: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', async original => ({ ...await original<typeof import('@/lib/restaurant-test-api')>(), restaurantTestApi: api }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account-1', accounts: [] }) }))
vi.mock('@/lib/staff-role', () => ({ useStaffIdentity: () => ({ id: 'staff-1' }), useStaffRole: () => 'owner', canManageRole: () => true }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

for (const [name, Component] of [['詳細の窓', DetailDialog], ['一覧の引き出し', ListDrawer], ['店内端末の引き出し', DeviceDrawer]] as const) {
  it.each([0, 2])(`${name}は今の予約を除いた来店回数を、来店前・来店中・退店後で保つ（過去%s回）`, async pastVisits => {
    for (const state of ['before', 'during', 'after']) {
      const current = reservation('current', { customer_phone: '09000000000', status: state === 'before' ? 'confirmed' : 'visited', departed_at: state === 'after' ? '2027-01-01T12:00:00+09:00' : null })
      api.customerHistory.mockImplementation(async (_account, _store, contact) => {
        const countedCurrent = state !== 'before' && contact.excludeReservationId !== current.id
        return { data: { visitCount: pastVisits + Number(countedCurrent), visits: [] } }
      })
      const view = render(<Component reservation={current} dayReservations={[current]} accountId="account-1" tables={tables} courses={menuItems} busy={false} canWrite={false} onClose={() => {}} onCancel={() => {}} onRestore={() => {}} onEdit={() => {}} />)
      await waitFor(() => {
        expect(api.customerHistory).toHaveBeenLastCalledWith('account-1', 'store-1', { reservationId: 'current', excludeReservationId: 'current' })
        expect(document.body.textContent).toMatch(new RegExp(`${pastVisits}\\s*回`))
        if (pastVisits === 0) expect(document.body.textContent).toContain('はじめて')
      })
      view.unmount()
    }
  })
}
