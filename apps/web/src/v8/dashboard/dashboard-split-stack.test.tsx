// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DashboardCardId } from '@line-crm/shared'

const fixture = vi.hoisted(() => ({
  main: [
    { id: 'friend-trend' as DashboardCardId, visible: true },
    { id: 'pending-inbox' as DashboardCardId, visible: true },
    { id: 'friend-add' as DashboardCardId, visible: true },
  ],
  visibleRight: [
    { id: 'send-quota' as DashboardCardId },
    { id: 'operational-alerts' as DashboardCardId },
    { id: 'support-mark-status' as DashboardCardId },
    { id: 'connection-status' as DashboardCardId },
    { id: 'friend-status' as DashboardCardId },
    { id: 'monthly-delivery' as DashboardCardId },
    { id: 'recent-results' as DashboardCardId },
  ],
  handleInboxSummary: vi.fn(),
  shipmentSummary: null as { today: number; soon: number; scanLimited: boolean; scanLimit: number } | null,
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
  useRouter: () => ({ replace() {}, push() {} }),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ refreshAccounts: vi.fn(), selectedAccountId: 'A', selectedAccount: null, loading: false }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
  useStaffIdentity: () => null,
}))
vi.mock('@/v8/onboarding/public/use-style-setup/index', () => ({
  useStyleSetup: () => ({ data: null, status: 'ready', error: null, reload: vi.fn() }),
}))
vi.mock('@/v8/onboarding/public/setup-wizard/index', () => ({
  useSetupWizard: () => ({ qrRequested: false, dialog: null }),
}))
vi.mock('./first-steps', async (original) => ({
  ...(await original<typeof import('./first-steps')>()),
  useFirstSteps: () => ({ summary: null, status: 'ready', steps: [], starter: null, error: null, guide: { loading: false, phase: 'done' } }),
}))
vi.mock('./first-run-popup', async (original) => ({
  ...(await original<typeof import('./first-run-popup')>()),
  useFirstRunPopup: () => ({ open: false, close() {} }),
}))
vi.mock('./starter-retry', async (original) => ({
  ...(await original<typeof import('./starter-retry')>()),
  useStarterRetryResult: () => ({ inserted: null, record() {}, clear() {} }),
}))
vi.mock('@/components/dashboard/shipment-panel', () => ({
  default: () => <div data-testid="shipment-panel"><h2>出荷予定</h2></div>,
}))
vi.mock('./ec-summary', () => ({
  default: () => <div data-testid="ec-summary" />,
}))
vi.mock('./inbox', () => ({
  InboxSection: ({ onSummaryChange }: { onSummaryChange: (summary: unknown) => void }) => {
    React.useEffect(() => {
      onSummaryChange({ lineUnread: 1, mailUnread: 0 })
    }, [onSummaryChange])
    return <div><h2>対応が必要な受信</h2></div>
  },
}))
vi.mock('./use-dashboard', async (original) => ({
  ...(await original<typeof import('./use-dashboard')>()),
  useDashboard: () => ({
    bodyRef: { current: null },
    supplementGate: false,
    selectedAccountId: 'A',
    selectedAccount: null,
    period: 'today',
    selectPeriod: vi.fn(),
    editorOpen: false,
    openEditor: vi.fn(),
    closeEditor: vi.fn(),
    data: {
      friends: { total: 10, active: 9, blockedByThem: 1, hiddenByUs: 0, blockedBoth: 0 },
      delivery: { push: 4, reply: 2 },
      conversions: { byPoint: [], total: 0 },
      inbox: { unanswered: 1, inProgress: 0, onHold: 0, resolved: 5 },
      trend: [],
      metrics: {
        officialProfileUrl: { value: 'https://lin.ee/example', state: 'available', reason: null, asOf: null, period: 'now' },
        monthlyQuota: { value: { used: 10, limit: 200, remaining: 190 }, state: 'available', reason: null, asOf: null, period: 'this-month' },
      },
      sections: {},
    },
    displayedPeriod: 'today',
    periodNotice: '',
    loading: false,
    error: '',
    load: vi.fn(),
    preferences: { main: fixture.main, right: [] },
    preferenceVersion: 0,
    preferenceSaving: false,
    preferenceSaveError: null,
    visibleToday: [],
    visibleRight: fixture.visibleRight,
    handleShipmentSummary: vi.fn(),
    handleInboxSummary: fixture.handleInboxSummary,
    shipmentSummary: fixture.shipmentSummary,
    shipmentState: 'ready',
    pendingPhotos: 0,
    pendingPhotosState: 'ready',
    bookings: [],
    bookingsFailed: false,
    todayActiveBookings: null,
    displayedBookings: [],
    todayBookings: [],
    upcomingBookings: [],
    supplementLoading: false,
    supplementLoadedAt: null,
    healthFailed: false,
    healthIssueCount: 0,
    displayedHealthRisk: 'normal',
    displayedTwoFactor: null,
    supportMarkAutoOnInbound: true,
    sectionAvailable: () => true,
    activeFriends: 9,
    lineUnread: 1,
    mailUnread: 0,
    pendingTotal: 1,
    pendingDetailState: 'ready',
    pendingOldest: null,
    notifications: [],
    notificationFailed: false,
    staffName: null,
    today: '2026-10-28',
    reference: null,
  }),
}))

import DashboardV8 from './dashboard'

beforeEach(() => {
  fixture.main = [
    { id: 'friend-trend', visible: true },
    { id: 'pending-inbox', visible: true },
    { id: 'friend-add', visible: true },
  ]
  fixture.shipmentSummary = null
  fixture.handleInboxSummary.mockReset()
  document.documentElement.dataset.theme = 'v8'
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ success: false }), { headers: { 'Content-Type': 'application/json' } })),
  )
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.theme
  vi.unstubAllGlobals()
})

it('places the three main cards in one left stack and the five paired status cards in one independent right stack', () => {
  const { container } = render(<DashboardV8 />)
  const splitRows = container.querySelectorAll('[data-template-region="row"][data-main-stack]')
  expect(splitRows).toHaveLength(1)

  const splitRow = splitRows[0]
  const mainCards = [...splitRow.querySelectorAll('[data-template-region="main-stack"] > [data-design-part="card"]')]
  const asideCards = [...splitRow.querySelectorAll('[data-template-region="aside"] > [data-design-part="card"]')]

  expect(mainCards).toHaveLength(3)
  expect(mainCards.map((card) => card.querySelector('h2, h3')?.textContent?.trim())).toEqual([
    '友だち数の推移',
    '対応が必要な受信',
    '友だち追加リンク',
  ])

  expect(asideCards).toHaveLength(5)
  expect(asideCards.map((card) => card.querySelector('h2, h3')?.textContent?.trim())).toEqual([
    '今月の送信枠',
    '運用アラート',
    '現在の対応状況',
    '接続状態',
    '友だちの状態',
  ])

  // No nested cards anywhere in the dashboard
  expect(container.querySelector('[data-design-part="card"] [data-design-part="card"]')).toBeNull()
})

it('keeps hidden inbox summary subscription active and lets unpaired right cards fall through to overview columns', () => {
  fixture.main = [
    { id: 'friend-trend', visible: true },
    { id: 'pending-inbox', visible: false },
    { id: 'friend-add', visible: true },
  ]
  const { container } = render(<DashboardV8 />)
  expect(fixture.handleInboxSummary).toHaveBeenCalled()

  const splitRow = container.querySelector('[data-template-region="row"][data-main-stack]')!
  const mainCards = [...splitRow.querySelectorAll('[data-template-region="main-stack"] > [data-design-part="card"]')]
  const asideCards = [...splitRow.querySelectorAll('[data-template-region="aside"] > [data-design-part="card"]')]

  expect(mainCards).toHaveLength(2)
  expect(asideCards.map((card) => card.querySelector('h2, h3')?.textContent?.trim())).toEqual([
    '今月の送信枠',
    '運用アラート',
    '友だちの状態',
  ])
  expect(container.querySelector('[data-design-part="card"] [data-design-part="card"]')).toBeNull()
})

it('preserves user-configured order on EC dashboard when visible shipment row sits between main cards', () => {
  fixture.main = [
    { id: 'friend-trend', visible: true },
    { id: 'shipment', visible: true },
    { id: 'pending-inbox', visible: true },
    { id: 'friend-add', visible: true },
  ]
  fixture.shipmentSummary = { today: 1, soon: 2, scanLimited: false, scanLimit: 100 }

  const { container } = render(<DashboardV8 usageStyle="ec" />)
  const splitRows = [...container.querySelectorAll('[data-template-region="row"][data-main-stack]')]
  expect(splitRows).toHaveLength(2)

  const shipmentPanel = container.querySelector('[data-testid="shipment-panel"]')!
  // Document order must be: splitRows[0] (friend-trend) -> shipmentPanel -> splitRows[1] (pending-inbox, friend-add)
  expect(Boolean(splitRows[0].compareDocumentPosition(shipmentPanel) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)
  expect(Boolean(shipmentPanel.compareDocumentPosition(splitRows[1]) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

  expect(
    [...splitRows[0].querySelectorAll('[data-template-region="main-stack"] > [data-design-part="card"]')].map((c) =>
      c.querySelector('h2, h3')?.textContent?.trim(),
    ),
  ).toEqual(['友だち数の推移'])
  expect(
    [...splitRows[1].querySelectorAll('[data-template-region="main-stack"] > [data-design-part="card"]')].map((c) =>
      c.querySelector('h2, h3')?.textContent?.trim(),
    ),
  ).toEqual(['対応が必要な受信', '友だち追加リンク'])
})
