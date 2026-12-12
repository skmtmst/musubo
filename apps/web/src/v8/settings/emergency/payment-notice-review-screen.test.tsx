// @vitest-environment happy-dom
/*
 * 運用状態の健全性チェックに「決済通知の要確認」のカードがつながっているか。
 *
 * - 確かめていることの表の下、止めた回数などの数の帯の上に置く。
 * - 本人の役割で読めるかを決める。閲覧のみのオーナー・管理者は読み、スタッフは取りに行かない。
 * - 「いますぐ確かめる」でカードも読み直す。
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:9'
})

const state = vi.hoisted(() => ({
  identity: { role: 'owner', readOnly: true } as { role: string; readOnly: boolean } | null,
  reviews: [] as string[],
}))

vi.mock('@/contexts/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())
vi.mock('@/components/layout/settings-inner-nav', () => ({ default: () => null }))
vi.mock('@/lib/staff-role', async (original) => {
  const actual = await original<typeof import('@/lib/staff-role')>()
  return {
    ...actual,
    useStaffRole: () => actual.effectiveStaffRole(state.identity as never),
    useStaffIdentity: () => state.identity,
  }
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/emergency',
  useSearchParams: () => new URLSearchParams('tab=health'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ accounts: [], selectedAccountId: 'account-1', selectedAccount: null, loading: false }),
}))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  const empty = { overallStatus: 'unknown', latestRun: null, lastCheckedAt: null, nextCheckAt: null, serverNow: '2026-12-11T10:48:00Z' }
  return {
    ...actual,
    api: {
      ...actual.api,
      health: { ...actual.api.health, accounts: () => Promise.resolve({ success: true, data: [] }) as Promise<never> },
      operations: {
        ...actual.api.operations,
        health: () => Promise.resolve({ success: true, data: empty }) as Promise<never>,
        runHealth: () => Promise.resolve({ success: true, data: empty }) as Promise<never>,
        alerts: () => Promise.resolve({ success: true, data: [] }) as Promise<never>,
        history: () => Promise.resolve({ success: true, data: [] }) as Promise<never>,
        lineReceipts: () => Promise.resolve({ success: true, data: [] }) as Promise<never>,
        stripeReviews: (accountId: string) => {
          state.reviews.push(accountId)
          return Promise.resolve({ success: true, data: { items: [], hasMore: false, nextCursor: null } }) as Promise<never>
        },
      },
    },
  }
})

import EmergencyScreen from './screen'

beforeEach(() => {
  state.identity = { role: 'owner', readOnly: true }
  state.reviews = []
})
afterEach(cleanup)

async function renderHealth() {
  render(<EmergencyScreen renderControl={() => null} renderHistory={() => null} />)
  await act(async () => { await Promise.resolve() })
}

describe('運用状態の決済通知の要確認', () => {
  it('閲覧のみのオーナーも、確かめていることの表と数の帯の間で要確認を読む', async () => {
    await renderHealth()
    const region = await screen.findByRole('region', { name: '決済通知の要確認' })
    await within(region).findByText(/要確認はありません/)
    expect(state.reviews).toEqual(['account-1'])
    const table = screen.getByRole('table', { name: '確かめていること', exact: true })
    expect(table.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(region.compareDocumentPosition(screen.getByText('止めた回数')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('スタッフには取りに行かず、見られる人を説明する', async () => {
    state.identity = { role: 'staff', readOnly: false }
    await renderHealth()
    const region = await screen.findByRole('region', { name: '決済通知の要確認' })
    expect(within(region).getByText(/オーナーと管理者だけが確認できます/)).toBeTruthy()
    expect(state.reviews).toEqual([])
  })

  it('「いますぐ確かめる」でカードも読み直す', async () => {
    state.identity = { role: 'owner', readOnly: false }
    await renderHealth()
    const region = await screen.findByRole('region', { name: '決済通知の要確認' })
    await within(region).findByText(/要確認はありません/)
    fireEvent.click(screen.getByRole('button', { name: 'いますぐ確かめる' }))
    await waitFor(() => expect(state.reviews).toEqual(['account-1', 'account-1']))
  })
})
