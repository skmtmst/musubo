import { api } from '@/lib/api'
// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
const fixture = vi.hoisted(() => ({ link: vi.fn(), role: 'owner' as string }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: { reservationLink: fixture.link } }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'account' }) }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffIdentity: () => ({ id: 'owner' }), useStaffRole: () => fixture.role, canManageRole: (role: string) => ['owner', 'admin'].includes(role) }))
vi.mock('@/components/shared/style-gate', () => ({ useNewBookingLockReason: () => null }))
import { HeadControls } from './reservations'
const props = { storePicker: null, day: new Date('2026-12-10'), storeId: 'store', busy: false, canWrite: true, onCreate: vi.fn(), onHold: vi.fn() }
const writeText = vi.fn()
beforeEach(() => {
  vi.spyOn(api.accountSettings, 'getAllergyOptions').mockResolvedValue({success:true,data:{options:['卵','乳'],version:1}})
 fixture.role = 'owner'
 fixture.link.mockResolvedValue({ success: true, data: { url: 'https://liff.line.me/fixture?page=restaurant&token=entry' } })
 Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })
it('予約台帳のその他操作から現在の店舗の席予約リンクをコピーする', async () => {
 render(<HeadControls {...props} />)
 fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
 fireEvent.click(await screen.findByText('LINE予約のリンクをコピー'))
 await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://liff.line.me/fixture?page=restaurant&token=entry'))
 expect(fixture.link).toHaveBeenCalledWith('account', 'store')
})
it('店舗を切り替えた後に届いた古いリンクはコピーしない', async () => {
 let resolve!: (value: unknown) => void
 fixture.link.mockReturnValue(new Promise(done => { resolve = done }))
 const view = render(<HeadControls {...props} />)
 fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
 fireEvent.click(await screen.findByText('LINE予約のリンクをコピー'))
 view.rerender(<HeadControls {...props} storeId="other" />)
 await act(async () => { resolve({ success: true, data: { url: 'https://liff.line.me/old' } }) })
 expect(writeText).not.toHaveBeenCalled()
})
it('スタッフには管理者専用のリンク発行を出さない', async () => {
 fixture.role = 'staff'
 render(<HeadControls {...props} />)
 fireEvent.click(screen.getByRole('button', { name: '予約台帳のその他操作' }))
 expect(screen.queryByText('LINE予約のリンクをコピー')).toBeNull()
})
