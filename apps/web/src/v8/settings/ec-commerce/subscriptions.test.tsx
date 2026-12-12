// @vitest-environment happy-dom
/*
 * 定期便のページ送りと、タブの件数。**本物の React でマウントする。**
 *
 * 検証する仕様：
 *   - 2ページ目以降は `offset` を送って 101 件目以降も取得できること。
 *   - 「N件中M件」の N にはサーバが数えた全件総数を出し、取得済み件数だけに丸めないこと。
 *   - タブ件数のために別リクエストを二重発行しないこと。
 */
import React from 'react'
import { resetListUrlState } from '@/components/shared/list-url-state'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { PERMISSION_LOCK_REASON } from '@/components/shared/permission-lock'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const fixture = vi.hoisted(() => ({
  subscriptions: vi.fn(),
  overview: vi.fn(),
  identities: vi.fn(),
}))


vi.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error { status = 0 },
  api: {
    ecCommerce: {
      subscriptions: (...args: unknown[]) => fixture.subscriptions(...args),
      overview: (...args: unknown[]) => fixture.overview(...args),
      operationIdentityCandidates: (...args: unknown[]) => fixture.identities(...args),
    },
  },
}))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) =>
    React.createElement('a', { href }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/ec-commerce',
}))

const SubscriptionsPanel = (await import('./subscriptions')).default
const { EcTabsV8: EcTabsView } = await import('./screen')

/** 契約900件のうち、要求された窓ぶんだけ返す。 */
function page(offset: number, limit: number, total = 900) {
  const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({
    id: `c${offset + i}`, friendId: `f${offset + i}`, ownerName: `お客様${offset + i}`,
    petName: null, contractNumber: null, status: 'active', statusLabel: '続いています',
    riskReason: null, nextShippingAt: '2026-10-01', cycle: null, items: null,
    amount: 1000, continuedCount: 1, startedAt: null, cancelledAt: null,
    cancellationReason: null, syncedAt: '2026-09-01',
  }))
  return {
    success: true,
    data: {
      items,
      summary: {
        total, active: total, paused: 0, atRisk: 0, cancelled: 0, monthlyAmount: null,
        startedThisMonth: 0, cancelledThisMonth: 0, cancellationTopReason: null, monthlyStats: [],
      },
      skipped: { malformedSnapshots: 0 },
      risk: { source: 'payment_status', ruleVersion: 'v1', calculatedAt: null, predictiveScoreAvailable: false },
    },
    pagination: { total, limit, offset },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetListUrlState()
  window.history.replaceState(null, '', '/ec-commerce')
  verifiedStaffRole('owner')
  /* 完全切り替え：V8 だけ。1ページ20件が既定。 */
  fixture.subscriptions.mockImplementation(async (params: { offset?: number; limit?: number }) =>
    page(params.offset ?? 0, params.limit ?? 20))
  fixture.overview.mockResolvedValue({ success: true, data: { total: 12, subscriptions: 900 } })
  fixture.identities.mockResolvedValue({ success: true, data: { summary: { unmatched: 3 } } })
})

afterEach(() => {
  cleanup()
  resetListUrlState()
  window.history.replaceState(null, '', '/ec-commerce')
  verifiedStaffRole(null)
})

describe('定期便のページ送りとタブの件数', () => {
  test('総数はサーバが数えた数を出し、2ページ目は offset を送って取りに行く', async () => {
    render(<SubscriptionsPanel accountId="account-a" />)
    await screen.findByText(/900件中/)
    const footer = screen.getByText(/900件中/).textContent ?? ''
    console.log('AUDIT-WEB フッター(1ページ目) =', footer)
    expect(footer).toContain('1〜20件')
    expect(fixture.subscriptions.mock.calls[0][0]).toMatchObject({ limit: 20, offset: 0 })

    // 2ページ目へ。**offset が乗ること**が要点。
    const next = screen.getByRole('button', { name: '2ページ目へ' })
    await act(async () => { fireEvent.click(next) })
    await waitFor(() => {
      expect(fixture.subscriptions.mock.calls.length).toBeGreaterThan(1)
    })
    const second = fixture.subscriptions.mock.calls.at(-1)![0]
    console.log('AUDIT-WEB 2ページ目の要求 =', JSON.stringify(second))
    expect(second).toMatchObject({ limit: 20, offset: 20 })
    await screen.findByText(/21〜40件/)
  })

  test('9ページ目(161件目以降)へも行ける', async () => {
    /* 20件×9ページ=180件で、最終ページへ直接行ける。 */
    fixture.subscriptions.mockImplementation(async (params: { offset?: number; limit?: number }) =>
      page(params.offset ?? 0, params.limit ?? 20, 180))
    render(<SubscriptionsPanel accountId="account-a" />)
    await screen.findByText(/180件中/)
    const last = screen.getByRole('button', { name: '9ページ目へ' })
    await act(async () => { fireEvent.click(last) })
    await waitFor(() => {
      expect(fixture.subscriptions.mock.calls.at(-1)![0]).toMatchObject({ offset: 160 })
    })
    const footer = await screen.findByText(/161〜180件/)
    console.log('AUDIT-WEB フッター(9ページ目) =', footer.textContent)
    expect(footer.textContent).toContain('161〜180件')
  })

  test('タブの件数は overview から取り、定期便の口を別に叩かない', async () => {
    render(<EcTabsView accountId="account-a" active="subscriptions" />)
    await screen.findByText('取り込みの記録 12')
    expect(screen.getByText('会員のつき合わせ 3')).toBeTruthy()
    // 同じ数を2回取らない。
    expect(fixture.subscriptions).not.toHaveBeenCalled()
  })

  test('読めなかったスナップショットがあることを画面に出す', async () => {
    fixture.subscriptions.mockImplementation(async () => {
      const base = page(0, 100, 12)
      base.data.skipped.malformedSnapshots = 2
      return base
    })
    render(<SubscriptionsPanel accountId="account-a" />)
    const footer = await screen.findByText(/数えていません/)
    console.log('AUDIT-WEB 弾いた件数の知らせ =', footer.textContent)
    expect(footer.textContent).toContain('2 件は数えていません')
  })
})


describe('V8 定期便の表示件数', () => {
  test('20件で開き、50件へ変えた後の次ページはoffset50を使う', async () => {
    render(<SubscriptionsPanel accountId="account-a" />)
    await screen.findByText(/1〜20件/)
    expect(fixture.subscriptions.mock.calls[0][0]).toMatchObject({ limit: 20, offset: 0 })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '表示件数' })) })
    await act(async () => { fireEvent.click(within(screen.getByRole('option', { name: '50件表示' })).getByRole('button')) })
    await screen.findByText(/1〜50件/)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '2ページ目へ' })) })
    await screen.findByText(/51〜100件/)
    expect(fixture.subscriptions.mock.calls.at(-1)![0]).toMatchObject({ limit: 50, offset: 50 })
  })
})

/* 監査 ROOT32：表示条件で0件になっても、条件の切り替えが消えない。 */
test('ROOT32: 表示条件で0件なら「条件に合う」の空と切り替えを残し、外せる', async () => {
  fixture.subscriptions.mockImplementation(async (params: { status?: string; offset?: number; limit?: number }) =>
    params.status ? page(0, 0, 0) : page(params.offset ?? 0, params.limit ?? 20))
  render(<SubscriptionsPanel accountId="acc-1" />)
  await waitFor(() => expect(screen.getByText('お客様0')).toBeTruthy())
  const tab = screen.getAllByRole('button').find((button) => button.textContent?.includes('休止中'))
  expect(tab, '表示条件のタブがある').toBeTruthy()
  await act(async () => { fireEvent.click(tab!) })
  await waitFor(() => expect(screen.getByText('条件に合う定期便はありません')).toBeTruthy())
  expect(screen.queryByText('定期便はまだありません')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '条件を外す' })) })
  await waitFor(() => expect(screen.getByText('お客様0')).toBeTruthy())
  cleanup()
})

test('ページ送りを表の直後へ置き、配信作成の入口は表の前へ置く', async () => {
  const view = render(<SubscriptionsPanel accountId="account-a" />)
  const table = await screen.findByRole('table', { name: '定期便' })
  const pager = screen.getByRole('navigation', { name: '定期便のページ送り' })
  let block: Element = table
  while (block.parentElement && block.parentElement !== view.container) block = block.parentElement
  expect(block.nextElementSibling?.contains(pager)).toBe(true)
  const action = screen.getByRole('link', { name: '対象を選んで送る' })
  expect(action.getAttribute('href')).toBe('/broadcasts/new')
  expect(action.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('閲覧のみでも配信作成の入口を灰色と理由付きで残し、遷移も読み直しもしない', async () => {
  verifiedStaffRole('viewer')
  render(<SubscriptionsPanel accountId="account-a" canEdit={false} />)
  await screen.findByText(/900件中/)
  const action = screen.getByRole('button', { name: '対象を選んで送る' }) as HTMLButtonElement
  expect(action.getAttribute('aria-disabled')).toBe('true')
  expect(action.disabled).toBe(false)
  expect(action.getAttribute('href')).toBeNull()
  const reasonIds = action.getAttribute('aria-describedby')?.split(' ') ?? []
  expect(reasonIds.map(id => document.getElementById(id)?.textContent).join(' ')).toContain(PERMISSION_LOCK_REASON.viewer)
  const calls = fixture.subscriptions.mock.calls.length
  const click = new MouseEvent('click', { bubbles: true, cancelable: true })
  fireEvent(action, click)
  expect(click.defaultPrevented).toBe(true)
  expect(fixture.subscriptions).toHaveBeenCalledTimes(calls)
})

test('本人が分からない間は入口を押せなくし、権限の理由を決めつけない', async () => {
  verifiedStaffRole(null)
  render(<SubscriptionsPanel accountId="account-a" canEdit={false} />)
  await screen.findByText(/900件中/)
  const action = screen.getByRole('button', { name: '対象を選んで送る' }) as HTMLButtonElement
  expect(action.disabled).toBe(true)
  expect(action.hasAttribute('data-permission-locked')).toBe(false)
  expect(action.getAttribute('href')).toBeNull()
})
