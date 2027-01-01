// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  account: 'acc-1',
  friends: vi.fn(),
  history: vi.fn(),
  approvals: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
}))

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: state.account, loading: false }) }))
vi.mock('@/lib/staff-role', async (original) => ({ ...(await original<typeof import('@/lib/staff-role')>()), useStaffRole: () => 'owner' }))
vi.mock('./frame', async (original) => ({
  ...(await original<typeof import('./frame')>()),
  useMileageShell: () => ({ readonly: false, narrow: false, setCount: () => {} }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      mileage: {
        ...actual.api.mileage,
        friendsV6: (...args: unknown[]) => state.friends(...args),
        history: (...args: unknown[]) => state.history(...args),
        adjustmentApprovals: (...args: unknown[]) => state.approvals(...args),
        approveAdjustment: (...args: unknown[]) => state.approve(...args),
        rejectAdjustment: (...args: unknown[]) => state.reject(...args),
      },
    },
  }
})

import BalancesTab from './balances'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const emptyFriends = {
  success: true,
  data: {
    balanceSource: 'musubo' as const,
    measuredAt: '2026-10-01T00:00:00Z',
    items: [],
    summary: {
      totalMembers: 0,
      withBalanceCount: 0,
      available: 0,
      pending: 0,
      monthChange: 0,
      rankCounts: [],
      expiringMiles30d: null,
      nextExpiringAt: null,
    },
    pagination: { total: 0, limit: 20, offset: 0 },
  },
}

beforeEach(() => {
  state.account = 'acc-1'
  state.friends.mockResolvedValue(emptyFriends)
  state.history.mockResolvedValue({ success: true, data: { summary: { byType: [] } } })
  state.approvals.mockResolvedValue({
    success: true,
    data: [
      { id: 'r1', friend_id: 'f1', friend_display_name: '顧客A', direction: 'increase', amount: 500, reason: '補填1', requested_by_staff_name: '担当1', created_at: '2026-09-20T10:00:00+09:00' },
      { id: 'r2', friend_id: 'f2', friend_display_name: '顧客B', direction: 'increase', amount: 300, reason: '補填2', requested_by_staff_name: '担当2', created_at: '2026-09-20T11:00:00+09:00' },
    ],
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('マイル残高の処理中スピナーと連動防止・二度押し防止', () => {
  it('承認待ちの行内「承認する」は押した行だけスピナーが出て、他行は連動せず、二度押しを防ぎ失敗時に戻る', async () => {
    const hold = deferred<{ success: boolean; error?: string }>()
    state.approve.mockReturnValueOnce(hold.promise)

    render(<BalancesTab />)
    const approveButtons = await screen.findAllByRole('button', { name: '承認する' })
    expect(approveButtons).toHaveLength(2)

    fireEvent.click(approveButtons[0])
    fireEvent.click(approveButtons[0])

    await waitFor(() => expect(approveButtons[0].getAttribute('aria-busy')).toBe('true'))
    expect(approveButtons[1].getAttribute('aria-busy')).toBeNull()
    expect(state.approve).toHaveBeenCalledTimes(1)

    await act(async () => {
      hold.reject(new Error('approve failed'))
      await Promise.resolve()
    })

    await waitFor(() => expect(approveButtons[0].getAttribute('aria-busy')).toBeNull())
    expect((approveButtons[0] as HTMLButtonElement).disabled).toBe(false)
  })

  it('読込失敗時の「もう一度読み込む」は「読み込んでいます…」スピナーを出して完了後に消える', async () => {
    state.friends.mockRejectedValueOnce(new Error('load failed'))
    const hold = deferred<typeof emptyFriends>()
    state.friends.mockReturnValueOnce(hold.promise)

    render(<BalancesTab />)
    const retry = await screen.findByRole('button', { name: 'もう一度読み込む' })

    fireEvent.click(retry)

    await waitFor(() => expect(retry.getAttribute('aria-busy')).toBe('true'))
    expect(retry.textContent).toContain('読み込んでいます')
    expect(retry.textContent).not.toContain('保存しています')

    await act(async () => {
      hold.resolve(emptyFriends)
      await Promise.resolve()
    })

    await waitFor(() => expect(screen.queryByRole('button', { name: '読み込んでいます…' })).toBeNull())
    const reloadButton = screen.getByRole('button', { name: /残高を再読み込み/ })
    const holdReload = deferred<typeof emptyFriends>()
    state.friends.mockReturnValueOnce(holdReload.promise)

    fireEvent.click(reloadButton)
    await waitFor(() => expect(reloadButton.getAttribute('aria-busy')).toBe('true'))
    expect(reloadButton.textContent).not.toContain('保存しています')

    await act(async () => {
      holdReload.resolve(emptyFriends)
      await Promise.resolve()
    })
    await waitFor(() => expect(reloadButton.getAttribute('aria-busy')).toBeNull())
  })

  it('承認の業務上の断りを画面へ表示し、申請を残す', async () => {
    state.approve.mockResolvedValue({success:false,error:'利用可能な残高を超えて減らすことはできません'});
    state.approvals.mockResolvedValue({success:true,data:[{id:'r1',friend_id:'f1',friend_display_name:'顧客A',direction:'decrease',amount:500,reason:'補正',requested_by_staff_name:'担当1',created_at:'2026-09-20T10:00:00+09:00'}]});
    render(<BalancesTab />);
    fireEvent.click((await screen.findAllByRole('button',{name:'承認する'}))[0]);
    expect(await screen.findByText('利用可能な残高を超えて減らすことはできません')).toBeTruthy();
    expect(screen.getAllByRole('button',{name:'承認する'}).length).toBeGreaterThan(0);
  })

  it('承認の通信中に店を切り替えて元の店へ戻しても通信完了まで同じ申請へ二重承認を送らない', async () => {
    const hold = deferred<{ success: boolean }>()
    state.approve.mockReturnValue(hold.promise)
    state.approvals.mockImplementation(async (accountId: string) => ({
      success: true,
      data: accountId === 'acc-2'
        ? []
        : [{ id: 'r1', friend_id: 'f1', friend_display_name: '顧客A', direction: 'increase', amount: 500, reason: '補填1', requested_by_staff_name: '担当1', created_at: '2026-09-20T10:00:00+09:00' }],
    }))

    const view = render(<BalancesTab />)
    const approveButtons = await screen.findAllByRole('button', { name: '承認する' })
    fireEvent.click(approveButtons[0])
    await waitFor(() => expect(state.approve).toHaveBeenCalledTimes(1))

    state.account = 'acc-2'
    view.rerender(<BalancesTab />)
    await waitFor(() => expect(screen.queryByRole('button', { name: '承認する' })).toBeNull())

    state.account = 'acc-1'
    view.rerender(<BalancesTab />)

    const approveButtonsAfter = await screen.findAllByRole('button', { name: '承認する' })
    fireEvent.click(approveButtonsAfter[0])
    expect(state.approve).toHaveBeenCalledTimes(1)

    await act(async () => {
      hold.resolve({ success: true })
      await Promise.resolve()
    })
  })
})
