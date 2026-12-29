// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import type { DeliveryOrdersData } from '@/lib/restaurant-delivery-api'

const fixture = vi.hoisted(() => ({
  orders: vi.fn(),
  snapshot: vi.fn(),
  ubereatsConnection: vi.fn(),
  stopIntake: vi.fn(),
  resumeIntake: vi.fn(),
  role: { value: 'staff' as string | null },
}))

vi.mock('@/lib/restaurant-delivery-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-delivery-api')>()
  return {
    ...actual,
    restaurantDeliveryApi: {
      ...actual.restaurantDeliveryApi,
      ubereatsConnection: fixture.ubereatsConnection,
      orders: fixture.orders,
      stopIntake: fixture.stopIntake,
      resumeIntake: fixture.resumeIntake,
    },
  }
})

vi.mock('@/lib/restaurant-test-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/restaurant-test-api')>()
  return { ...actual, restaurantTestApi: { ...actual.restaurantTestApi, snapshot: fixture.snapshot } }
})

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-1',
    setSelectedAccountId: vi.fn(),
    accounts: [],
    loading: false,
  }),
}))

vi.mock('@/lib/staff-role', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staff-role')>()
  return {
    ...actual,
    useStaffRole: () => fixture.role.value,
    useStaffIdentityLoad: () => ({ identity: null, failed: false, retry: vi.fn() }),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {} }),
  usePathname: () => '/restaurant-test/delivery',
  useSearchParams: () => new URLSearchParams(),
}))

import DeliveryPage from './delivery'

const sampleOrdersData: DeliveryOrdersData = {
  store: { id: 'store-1', name: '見本 カフェ本店' },
  services: [
    { service: 'ubereats', label: 'Uber Eats', connectionStatus: 'connected', intakeStatus: 'open', stopUntil: null, todayCount: 3, todayAmount: 8400 },
    { service: 'demaecan', label: '出前館', connectionStatus: 'connected', intakeStatus: 'open', stopUntil: null, todayCount: 2, todayAmount: 4200, version: 1, target: 'target-demaecan' },
    { service: 'rocketnow', label: 'ロケットナウ', connectionStatus: 'connected', intakeStatus: 'stopped', stopUntil: '2026-10-01T13:00:00Z', todayCount: 1, todayAmount: 1900, version: 1, target: 'target-rocketnow' },
  ],
  kpis: {
    todayCount: 6,
    todayCountDelta: 1,
    handedOverCount: 4,
    todaySales: 14500,
    todaySalesDeltaPercent: 5,
    averageAmount: 2416,
    urgentCount: 0,
    averagePrepMinutes: 11,
    averagePrepMinutesDelta: -1,
  },
  tab: 'new',
  tabCounts: { all: 1, new: 1, cooking: 0, handed_over: 0 },
  orders: [
    {
      id: 'ord-1',
      service: 'demaecan',
      serviceLabel: '出前館',
      orderNumber: 'DM-1001',
      status: 'new',
      statusLabel: '新着',
      totalAmount: 1500,
      itemCount: 1,
      itemSummary: '見本 弁当×1',
      urgency: 'normal',
      urgencyReason: null,
      receivedAt: '2026-10-01T12:00:00Z',
      wantedAt: '2026-10-01T12:30:00Z',
    },
  ],
}

beforeEach(() => {
  fixture.role.value = verifiedStaffRole('staff')
  fixture.snapshot.mockResolvedValue({
    data: {
      stores: [{ id: 'store-1', name: '見本 カフェ本店', line_account_id: 'account-1', timezone: 'Asia/Tokyo' }],
    },
  })
  fixture.orders.mockResolvedValue(sampleOrdersData)
  fixture.ubereatsConnection.mockResolvedValue({ status: 'connected' })
})

afterEach(() => {
  cleanup()
  forgetSessionSnapshot()
  vi.clearAllMocks()
})

describe('デリバリー受注の受付変更権限がない人の［止める］［再開］表示', () => {
  it('権限確認中（role === null）は理由なしの disabled で出し、押しても送信しない', async () => {
    fixture.role.value = verifiedStaffRole(null)
    render(<DeliveryPage />)
    await screen.findByText('#DM-1001')

    const stopBtn = screen.getByRole('button', { name: '出前館の受付を止める' }) as HTMLButtonElement
    const resumeBtn = screen.getByRole('button', { name: 'ロケットナウの受付を再開' }) as HTMLButtonElement
    expect(stopBtn.disabled).toBe(true)
    expect(resumeBtn.disabled).toBe(true)
    fireEvent.click(stopBtn)
    fireEvent.click(resumeBtn)
    expect(fixture.stopIntake).not.toHaveBeenCalled()
    expect(fixture.resumeIntake).not.toHaveBeenCalled()
  })

  it('一般担当者（staff）・閲覧のみ（viewer）・閲覧の代理ログインでは、［止める］［再開］を灰色＋それぞれの理由の吹き出しで出し操作を止める', async () => {
    fixture.role.value = verifiedStaffRole('staff')
    const view = render(<DeliveryPage />)
    await screen.findByText('#DM-1001')

    for (const name of ['Uber Eatsの受付を止める', '出前館の受付を止める', 'ロケットナウの受付を再開']) {
      const btn = screen.getByRole('button', { name })
      expect(btn.getAttribute('aria-disabled')).toBe('true')
      expect(btn.hasAttribute('data-permission-locked')).toBe(true)
      fireEvent.focus(btn)
      expect((await screen.findByRole('tooltip')).textContent).toBe(PERMISSION_LOCK_REASON.manager)
      fireEvent.click(btn)
      fireEvent.keyDown(btn, { key: 'Enter' })
      fireEvent.keyDown(btn, { key: ' ' })
      fireEvent.blur(btn)
    }
    expect(fixture.stopIntake).not.toHaveBeenCalled()
    expect(fixture.resumeIntake).not.toHaveBeenCalled()

    fixture.role.value = verifiedStaffRole('viewer')
    view.rerender(<DeliveryPage />)
    const viewerStop = screen.getByRole('button', { name: '出前館の受付を止める' })
    expect(viewerStop.getAttribute('aria-disabled')).toBe('true')
    fireEvent.focus(viewerStop)
    expect((await screen.findByRole('tooltip')).textContent).toBe(PERMISSION_LOCK_REASON.viewer)
    fireEvent.blur(viewerStop)

    fixture.role.value = verifiedStaffRole('owner')
    rememberSessionSnapshot({
      impersonation: { mode: 'read', tenantId: 'tenant-1', reason: '確認' } as unknown as NonNullable<Parameters<typeof rememberSessionSnapshot>[0]['impersonation']>,
      unfamiliarAt: null,
      stepUpMethod: 'none',
    })
    view.rerender(<DeliveryPage />)
    const impersonationResume = screen.getByRole('button', { name: 'ロケットナウの受付を再開' })
    expect(impersonationResume.getAttribute('aria-disabled')).toBe('true')
    fireEvent.focus(impersonationResume)
    expect((await screen.findByRole('tooltip')).textContent).toBe(PERMISSION_LOCK_REASON.impersonation)
    fireEvent.click(impersonationResume)
    expect(fixture.resumeIntake).not.toHaveBeenCalled()
  })
})
