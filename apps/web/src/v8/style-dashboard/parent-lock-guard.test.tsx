// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    accountId: 'acc-1',
    search: '',
    profileData: { style: 'salon', styleSelected: true } as { style: string; styleSelected: boolean } | null,
    styleDashboardComp: null as React.ComponentType<Record<string, unknown>> | null,
    decideRequest: vi.fn(),
    schedule: vi.fn(),
    summary: vi.fn(),
  }
})

vi.mock('next/dynamic', () => ({
  default: () => {
    const Lazy = (props: Record<string, unknown>) =>
      fx.styleDashboardComp ? React.createElement(fx.styleDashboardComp, props) : null
    return Lazy
  },
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: fx.accountId,
    loading: false,
    error: null,
    accounts: [{ id: 'acc-1', name: '本店' }, { id: 'acc-2', name: '支店' }],
    refreshAccounts: vi.fn(),
  }),
}))
vi.mock('@/hooks/use-account-style', () => ({
  useAccountStyle: () => ({
    status: fx.profileData ? 'ready' : 'loading',
    data: fx.profileData,
    error: null,
    stale: false,
    reload: vi.fn(),
  }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({
  usePermissionAccess: () => true,
  useFeatureAccess: () => true,
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('@/v8/dashboard/index', () => ({ DashboardV8: () => <div>標準ダッシュボード</div> }))
vi.mock('@/v8/dashboard/public/first-steps/index', () => ({
  FirstStepsCard: () => null,
  FirstStepsFeedback: () => null,
  shouldKeepFirstStepsVisible: () => false,
  useFirstSteps: () => ({ visible: false, steps: [], summary: null, guide: { loading: false, phase: 'ready' }, reload: vi.fn() }),
  FirstRunDoneDialog: () => null,
  FirstRunPopup: () => null,
  useFirstRunPopup: () => ({ open: false, close: vi.fn() }),
  MoreGuideCard: () => null,
}))
vi.mock('@/v8/dashboard/public/friend-add/index', () => ({ FriendAddLink: () => null }))
vi.mock('@/v8/onboarding/public/setup-card/index', () => ({ ReservationFormRepairNotices: () => null, setupSummary: () => null }))
vi.mock('@/v8/onboarding/public/use-style-setup/index', () => ({ useStyleSetup: () => ({ status: 'ready', data: null, reload: vi.fn() }) }))
vi.mock('@/v8/onboarding/public/setup-wizard/index', () => ({ useSetupWizard: () => ({ open: vi.fn(), dialog: null }) }))
vi.mock('@/v8/onboarding/public/style-entry/index', () => ({ StyleChangeInline: () => null }))
vi.mock('@/v8/restaurant/dashboard/public/use-store-today/index', () => ({
  useStoreToday: () => ({ store: { id: 'store-1' }, reload: vi.fn().mockResolvedValue(undefined) }),
}))
vi.mock('@/v8/restaurant/front-desk/public/reservation-create-dialog/index', () => ({ ReservationCreateDialog: () => null }))
vi.mock('@/v8/restaurant/front-desk/public/walk-in-dialog/index', () => ({ WalkInDialog: () => null }))
vi.mock('@/v8/restaurant-reservations/public/checkout', () => ({ CheckoutDialog: () => null }))
vi.mock('./adapter', async (original) => {
  const actual = await original<typeof import('./adapter')>()
  return {
    ...actual,
    toToday: () => ({
      dateLabel: '11/2（月）',
      kpis: [],
      alerts: [],
      staffOptions: [],
      rows: [
        {
          id: 'booking:b-1',
          time: '10:00',
          name: '佐藤',
          action: 'approve',
          booking: {
            id: 'b-1',
            kind: 'booking',
            version: 1,
            confirmationRevision: 1,
            updatedAt: null,
            price: 0,
            partySize: 1,
            startsAt: '2026-11-02T10:00:00+09:00',
          },
        },
      ],
      board: { columns: [], rows: [] },
      week: { days: [] },
      month: { weeks: [] },
      side: [],
      cards: [{ id: 'bookings', label: '今日の予約', on: true }],
    }),
  }
})
vi.mock('@/v8/events', () => ({ useEventAbsence: () => ({ allowed: false, open: vi.fn(), notice: null, dialog: null }) }))
vi.mock('@/lib/api/helpers/styles', () => ({
  styleApi: {
    summary: (...args: unknown[]) => fx.summary(...args),
    schedule: (...args: unknown[]) => fx.schedule(...args),
    analytics: vi.fn().mockResolvedValue({ data: { kpis: [], daily: [] } }),
    get: vi.fn().mockResolvedValue({ data: { style: 'salon', styleSelected: true } }),
  },
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    bookingApi: {
      ...actual.bookingApi,
      getPaymentConfig: vi.fn().mockResolvedValue({ data: {} }),
      decideRequest: (...args: unknown[]) => fx.decideRequest(...args),
    },
  }
})

import StyleDashboard from './style-dashboard'
import HomeDashboard from './home'
fx.styleDashboardComp = StyleDashboard as unknown as React.ComponentType<Record<string, unknown>>

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.accountId = 'acc-1'
  fx.search = 'view=list'
  fx.profileData = { style: 'consult', styleSelected: true }
  fx.summary.mockResolvedValue({
    data: {
      kpis: [],
      alerts: [],
      staffOptions: [],
    },
  })
  fx.schedule.mockResolvedValue({
    data: {
      rows: [
        {
          id: 'booking:b-1',
          time: '10:00',
          name: '佐藤',
          action: 'approve',
          booking: {
            id: 'b-1',
            kind: 'booking',
            version: 1,
            confirmationRevision: 1,
            updatedAt: null,
            price: 0,
            partySize: 1,
            startsAt: '2026-11-02T10:00:00+09:00',
          },
        },
      ],
      days: [],
    },
  })
})

afterEach(() => {
  cleanup()
})

describe('HomeDashboard 親の読込早期 return をまたぐ StyleDashboard の予約操作ロック保持', () => {
  it('予約承認の通信中に店切替で HomeLoading（早期 return）を挟んで元の店へ戻っても decideRequest を2回呼ばない', async () => {
    const holdApprove = deferred<{ success: boolean }>()
    fx.decideRequest.mockReturnValue(holdApprove.promise)

    const view = render(<HomeDashboard />)
    fireEvent.click(await screen.findByRole('button', { name: /承認/ }))
    await waitFor(() => expect(fx.decideRequest).toHaveBeenCalledTimes(1))

    // 店切替中に profile.data=null となり HomeDashboard の HomeLoading 早期 return で StyleDashboard が破棄される
    fx.accountId = 'acc-2'
    fx.profileData = null
    view.rerender(<HomeDashboard />)
    expect(screen.queryByRole('button', { name: /承認/ })).toBeNull()

    // 元の店へ戻って StyleDashboard が再マウントされた直後に再度承認を押しても二重送信しない
    fx.accountId = 'acc-1'
    fx.profileData = { style: 'consult', styleSelected: true }
    view.rerender(<HomeDashboard />)
    fireEvent.click(await screen.findByRole('button', { name: /承認/ }))
    expect(fx.decideRequest).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdApprove.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
