// @vitest-environment happy-dom
import React, { act } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BillingSummary } from '@/lib/hq-billing'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

const mocks = vi.hoisted(() => ({
  summary: vi.fn(),
  invoices: vi.fn(),
  checkout: vi.fn(),
  portal: vi.fn(),
  metrics: vi.fn(),
  push: vi.fn(),
  role: 'owner' as string | null,
  tenantWide: true,
}))

vi.mock('@/lib/api/helpers/hq-billing', () => ({ fetchHqBillingMetrics: mocks.metrics }))
vi.mock('@/lib/api', async (importOriginal: () => Promise<typeof import('@/lib/api')>) => {
  const actual = await importOriginal()
  return {
    ...actual,
    api: {
      ...actual.api,
      hqBilling: {
        ...actual.api.hqBilling,
        summary: mocks.summary,
        invoices: mocks.invoices,
        checkout: mocks.checkout,
        portal: mocks.portal,
      },
    },
  }
})
vi.mock('@/lib/staff-role', async (importOriginal: () => Promise<typeof import('@/lib/staff-role')>) => ({
  ...(await importOriginal()),
  useStaffRole: () => mocks.role,
  useTenantAdministratorAccess: () => mocks.tenantWide,
}))
vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href, ...rest }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/hq/billing',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))

import { ApiError } from '@/lib/api'
import { forgetSessionSnapshot, rememberSessionSnapshot } from '@/lib/session-snapshot'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import HqBillingV8 from './billing'

const musuboActiveSummary = (over?: Partial<NonNullable<BillingSummary['newPricing']>>): BillingSummary => ({
  state: 'active',
  planKey: null,
  planInterval: 'month',
  planName: 'musubo',
  planStatus: 'active',
  trialEndsAt: null,
  trialEndsLabel: null,
  trialDaysLeft: null,
  trialMonthlyImages: 20,
  currentPeriodEndsAt: '2026-11-01T00:00:00Z',
  currentPeriodEndsLabel: '11/01',
  canSend: true,
  canGenerate: true,
  blockedReason: null,
  paymentFailure: null,
  dataRetentionDays: 90,
  stripeReady: true,
  portalAvailable: true,
  plans: [],
  newPricing: {
    status: 'active',
    billingInterval: 'month',
    activeLines: [{ id: 'line-1', name: '公式LINE 本店' }],
    trialLastFreeDate: null,
    firstChargeDate: '2026-10-01',
    quoteId: null,
    estimatedPrice: {
      monthlyTotalYen: 5900,
      annualLineChargeYen: 63720,
      optionsMonthlyYen: 0,
      lineBasicMonthlyYen: 5900,
      headquartersMonthlyYen: 0,
      friendOverageMonthlyYen: 0,
      linkedAccountSlotsMonthlyYen: 0,
    },
    contractedCore: null,
    terminationPhase: 'none',
    terminationEffectiveAt: null,
    lineRemoval: null,
    ...over,
  },
})

const legacyPastDueSummary = (): BillingSummary => ({
  state: 'past_due',
  planKey: 'standard',
  planInterval: 'month',
  planName: 'スタンダード',
  planStatus: 'past_due',
  trialEndsAt: null,
  trialEndsLabel: null,
  trialDaysLeft: null,
  trialMonthlyImages: 20,
  currentPeriodEndsAt: '2026-11-01T00:00:00Z',
  currentPeriodEndsLabel: '11/01',
  canSend: true,
  canGenerate: true,
  blockedReason: null,
  paymentFailure: {
    failedAt: '2026-10-01T00:00:00Z',
    graceDeadlineAt: '2026-10-08T00:00:00Z',
    state: 'grace',
  },
  dataRetentionDays: 90,
  stripeReady: true,
  portalAvailable: true,
  plans: [],
})

function setActor(who: 'owner' | 'admin' | 'viewer' | 'staff', impersonationRead = false) {
  mocks.role = impersonationRead ? 'viewer' : who
  rememberStaffIdentity({
    id: `staff-${who}`,
    name: who,
    role: who === 'viewer' ? 'staff' : who,
    readOnly: who === 'viewer' || impersonationRead,
    ...(who === 'viewer' ? { roleBundle: 'view_only' as const } : {}),
    accountScope: 'all',
  })
  if (impersonationRead) {
    rememberSessionSnapshot({
      impersonation: { mode: 'read' },
    } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
  } else {
    forgetSessionSnapshot()
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setActor('owner', false)
  mocks.metrics.mockResolvedValue({
    success: true,
    data: {
      thisMonthBilledYen: 5900,
      contractCount: 1,
      activeAccountCount: 1,
      trialCount: 0,
      unpaidInvoiceCount: 0,
      nextBillingAt: '2026-11-01T00:00:00Z',
    },
  })
  mocks.invoices.mockResolvedValue({ success: true, data: [] })
  mocks.portal.mockResolvedValue({ success: true, data: { url: 'https://billing.stripe.test/portal' } })
})

afterEach(() => {
  cleanup()
  forgetStaffIdentity()
  forgetSessionSnapshot()
})

describe('統括の請求画面：権限・通信・未設定の案内', () => {
  it('403や担当者には統括の管理者へ頼む案内だけを出し、［もう一度読み込む］を出さない', async () => {
    mocks.summary.mockRejectedValueOnce(new ApiError(403, '内部の権限エラー'))
    const view = render(<HqBillingV8 />)
    const box = await waitForForbidden(view.container)
    expect(box.textContent).toBe('この画面を見る権限がありません統括の管理者に権限を頼んでください。')
    expect(screen.queryByRole('button', { name: /もう一度読み込む/ })).toBeNull()
    expect(view.container.textContent).not.toContain('内部の権限エラー')
  })

  it('新料金を閲覧のみで開くと管理者に頼む案内を出し、請求情報を出さない', async () => {
    setActor('viewer')
    mocks.summary.mockResolvedValue({ success: true, data: musuboActiveSummary() })
    const view = render(<HqBillingV8 />)
    const box = await waitForForbidden(view.container)
    expect(box.textContent).toContain('統括の管理者に権限を頼んでください。')
    expect(screen.queryByRole('heading', { name: '請求書' })).toBeNull()
    expect(mocks.portal).not.toHaveBeenCalled()
  })

  it('管理者はLINE追加とカード変更を押せる一方、最後のLINE利用終了と2回線目の利用終了はオーナー限定の灰色ボタンになる', async () => {
    setActor('admin')
    mocks.summary.mockResolvedValue({ success: true, data: musuboActiveSummary() })
    const view = render(<HqBillingV8 />)

    const addLink = await screen.findByRole('link', { name: 'LINEを追加する' })
    expect(addLink.getAttribute('href')).toBe('/hq/billing/line-addition')
    expect(screen.queryByText(/閲覧のみで見ています/)).toBeNull()

    const endBtn = screen.getByRole('button', { name: '解約' })
    expect(endBtn.getAttribute('aria-disabled')).toBe('true')
    expect(endBtn.hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.pointerEnter(endBtn, { pointerType: 'mouse' })
    expect(screen.getByRole('tooltip').textContent).toBe('この操作はオーナーだけができます。')

    mocks.summary.mockResolvedValue({
      success: true,
      data: musuboActiveSummary({
        activeLines: [
          { id: 'line-1', name: '公式LINE 本店' },
          { id: 'line-2', name: '公式LINE 支店' },
        ],
      }),
    })
    view.unmount()
    render(<HqBillingV8 />)
    const removeButtons = await screen.findAllByRole('button', { name: 'このLINEを終了' })
    expect(removeButtons).toHaveLength(2)
    expect(removeButtons[0].hasAttribute('data-permission-locked')).toBe(true)
    fireEvent.pointerEnter(removeButtons[0], { pointerType: 'mouse' })
    expect(screen.getByRole('tooltip').textContent).toBe('この操作はオーナーだけができます。')
  })

  it('オーナーの代理閲覧でも新料金の変更操作を止め、理由を表示する', async () => {
    setActor('owner', true)
    mocks.role = 'owner'
    mocks.summary.mockResolvedValue({ success: true, data: musuboActiveSummary() })
    render(<HqBillingV8 />)
    const button = await screen.findByRole('button', { name: 'カードを変更' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.pointerEnter(button, { pointerType: 'mouse' })
    expect(screen.getByRole('tooltip').textContent).toContain('代理ログイン中はできません')
    fireEvent.click(button)
    expect(mocks.portal).not.toHaveBeenCalled()
  })

  it('運営の代理閲覧中は代理ログインの帯が出て、旧契約の支払い操作も灰色＋代理閲覧の理由になる', async () => {
    setActor('owner', true)
    mocks.summary.mockResolvedValue({ success: true, data: legacyPastDueSummary() })
    const view = render(<HqBillingV8 />)

    await screen.findByRole('button', { name: '支払い方法を管理' })
    const readOnlyBand = view.container.querySelector('[data-read-only-notice]')
    expect(readOnlyBand).toBeNull()
    for (const label of ['未払いのお支払いを確認', '支払い方法を管理']) {
      const btn = screen.getByRole('button', { name: label })
      expect(btn.getAttribute('aria-disabled')).toBe('true')
      expect(btn.hasAttribute('data-permission-locked')).toBe(true)
      fireEvent.pointerEnter(btn, { pointerType: 'mouse' })
      expect(screen.getByRole('tooltip').textContent).toBe(
        '代理ログイン中はできません。お客さまのオーナーに頼んでください。',
      )
      fireEvent.click(btn)
      fireEvent.pointerLeave(btn, { pointerType: 'mouse' })
    }
    expect(mocks.push).not.toHaveBeenCalled()
    expect(mocks.portal).not.toHaveBeenCalled()
  })

  it.each(['read', 'write'] as const)('代理%sでは旧契約の支払い方法を押しても送信しない', async (mode) => {
    setActor('owner', mode === 'read')
    rememberSessionSnapshot({ impersonation: { mode } } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
    mocks.summary.mockResolvedValue({ success: true, data: legacyPastDueSummary() })
    const view = render(<HqBillingV8 />)
    const button = await screen.findByRole('button', { name: '支払い方法を管理' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.focus(button)
    expect(screen.getByRole('tooltip').textContent).toContain('お客さまのオーナーに頼んでください')
    fireEvent.click(button)
    expect(mocks.portal).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-read-only-notice]')).toBeNull()
  })

  it('代理閲覧で新料金を見られない時は代理の理由だけを出す', async () => {
    setActor('owner', true)
    mocks.summary.mockResolvedValue({ success: true, data: musuboActiveSummary() })
    const view = render(<HqBillingV8 />)
    const box = await waitForForbidden(view.container)
    expect(box.textContent).toContain('代理ログイン（閲覧）')
    expect(view.container.querySelector('[data-read-only-notice]')).toBeNull()
    expect(view.container.textContent).not.toContain('統括の管理者に権限を頼んで')
  })

  it.each(['read', 'write'] as const)('代理%sでは新料金のカード変更と支払いも押せない', async (mode) => {
    setActor('owner')
    rememberSessionSnapshot({ impersonation: { mode } } as unknown as Parameters<typeof rememberSessionSnapshot>[0])
    mocks.summary.mockResolvedValue({ success: true, data: {
      ...musuboActiveSummary({ card: { brand: 'Visa', last4: '4242', expMonth: 4, expYear: 2029 }, unpaidYen: 5900, unpaidCount: 1 }),
      paymentFailure: legacyPastDueSummary().paymentFailure,
    } })
    render(<HqBillingV8 />)
    const pay = await screen.findByRole('button', { name: /で支払う/ })
    expect(pay.getAttribute('aria-disabled')).toBe('true')
    for (const button of screen.getAllByRole('button', { name: /カードを変更|で支払う/ })) {
      expect(button.getAttribute('aria-disabled')).toBe('true')
      fireEvent.pointerEnter(button, { pointerType: 'mouse' })
      expect(screen.getByRole('tooltip').textContent).toContain('代理ログイン中はできません')
      fireEvent.click(button)
      fireEvent.pointerLeave(button, { pointerType: 'mouse' })
    }
    expect(mocks.portal).not.toHaveBeenCalled()
  })

  it('ログイン切れ（401）と料金設定未完了（503）を通信エラーと区別し、次の行動を示す', async () => {
    mocks.summary.mockRejectedValueOnce(new ApiError(401, 'Unauthorized'))
    const first = render(<HqBillingV8 />)
    await screen.findByText('ログインの状態を確認できませんでした')
    expect(screen.getByRole('link', { name: 'ログインし直す' }).getAttribute('href')).toBe('/login')
    expect(screen.getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(first.container.textContent).not.toContain('権限がありません')
    first.unmount()

    mocks.summary.mockRejectedValueOnce(new ApiError(503, '請求の状態を確認できません'))
    const second = render(<HqBillingV8 />)
    await screen.findByText('契約と料金の設定をまだ確認できません')
    const errorBox = second.container.querySelector<HTMLElement>('[data-list-state="error"]')!
    expect(within(errorBox).getByRole('link', { name: 'お問い合わせ' }).getAttribute('href')).toBe('/hq/support')
    expect(within(errorBox).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
    expect(second.container.textContent).not.toContain('通信の状態を確認して')
  })

  it('新料金の支払い履歴で403なら再試行を出さず、通信失敗なら理由と再試行を出す', async () => {
    mocks.summary.mockResolvedValue({ success: true, data: musuboActiveSummary() })
    mocks.invoices.mockRejectedValueOnce(new ApiError(403, 'Forbidden'))
    const first = render(<HqBillingV8 />)
    await screen.findByRole('heading', { name: '請求書' })
    const history1 = screen.getByRole('heading', { name: '請求書' }).closest('section')!
    expect(history1.querySelector('[data-target-missing="forbidden"]')?.textContent).toBe(
      '請求書を見る権限がありません統括の管理者に権限を頼んでください。',
    )
    expect(within(history1).queryByRole('button', { name: /もう一度読み込む|再読み込み/ })).toBeNull()
    first.unmount()

    mocks.invoices.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    render(<HqBillingV8 />)
    await screen.findByRole('heading', { name: '請求書' })
    const history2 = screen.getByRole('heading', { name: '請求書' }).closest('section')!
    expect(within(history2).getByText('請求書を読み込めませんでした')).toBeTruthy()
    expect(within(history2).getByText('通信の状態を確認して、もう一度お試しください。')).toBeTruthy()
    await act(async () => {
      fireEvent.click(within(history2).getByRole('button', { name: 'もう一度読み込む' }))
    })
    expect(mocks.invoices).toHaveBeenCalledTimes(3)
  })
})

async function waitForForbidden(container: HTMLElement): Promise<HTMLElement> {
  for (let i = 0; i < 10; i += 1) {
    const found = container.querySelector<HTMLElement>('[data-target-missing="forbidden"]')
    if (found) return found
    await act(async () => { await Promise.resolve() })
  }
  throw new Error('forbidden state did not render')
}
