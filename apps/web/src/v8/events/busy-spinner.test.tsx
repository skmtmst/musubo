// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    accountId: 'acc-1',
    getEvent: vi.fn(),
    listSlots: vi.fn(),
    listOccurrenceSelector: vi.fn(),
    getApplicants: vi.fn(),
    decideBooking: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/events/bookings',
  useSearchParams: () => new URLSearchParams('id=ev-1'),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.accountId, accounts: [{ id: 'acc-1', name: '本店' }] }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
  canManageRole: (role: string | null) => role === 'owner' || role === 'admin',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {} }))
vi.mock('./booking-records', () => ({ default: () => null }))
vi.mock('./use-event-absence', () => ({
  useEventAbsence: () => ({ allowed: true, lockedReason: undefined, open: vi.fn(), notice: null, dialog: null }),
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    eventsApi: {
      ...actual.eventsApi,
      getEvent: (...args: unknown[]) => fx.getEvent(...args),
      listSlots: (...args: unknown[]) => fx.listSlots(...args),
      listOccurrenceSelector: (...args: unknown[]) => fx.listOccurrenceSelector(...args),
      getOccurrenceApplicants: (...args: unknown[]) => fx.getApplicants(...args),
      decideBooking: (...args: unknown[]) => fx.decideBooking(...args),
    },
  }
})

import EventBookingsV8 from './bookings'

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
  fx.accountId = 'acc-1'
  fx.getEvent.mockResolvedValue({ id: 'ev-1', name: '体験会', status: 'published' })
  fx.listSlots.mockResolvedValue([
    { id: 'slot-1', starts_at: '2026-10-12T05:00:00.000Z', ends_at: '2026-10-12T06:00:00.000Z', capacity: 10, is_active: 1 },
  ])
  fx.listOccurrenceSelector.mockResolvedValue({
    items: [
      { id: 'slot-1', starts_at: '2026-10-12T05:00:00.000Z', ends_at: '2026-10-12T06:00:00.000Z', capacity: 10, is_active: 1 },
    ],
  })
  fx.getApplicants.mockResolvedValue({
    occurrence: { id: 'slot-1', startsAt: '2026-10-12T05:00:00.000Z', capacity: 10 },
    applicants: [
      { id: 'bk-1', source: 'booking', status: 'requested', displayName: '申込者A', partySize: 1, firstParticipation: { isFirst: true } },
      { id: 'bk-2', source: 'booking', status: 'requested', displayName: '申込者B', partySize: 1, firstParticipation: { isFirst: false } },
    ],
    waitlistHistory: [],
    summary: { confirmedSeats: 0, requestedSeats: 2, waitingSeats: 0, offeredSeats: 0 },
    attendance: { attendedSeats: 0, noShowSeats: 0, entries: [] },
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('イベント申込者一覧の処理中スピナーと連動回転防止', () => {
  it('複数行の「承認する」があるとき、押した行だけスピナーが出て他行は連動せず、二度押しを防ぎ失敗時に戻る', async () => {
    const hold = deferred<unknown>()
    fx.decideBooking.mockReturnValueOnce(hold.promise)

    render(<EventBookingsV8 />)
    const approveButtons = await screen.findAllByRole('button', { name: '承認する' })
    expect(approveButtons).toHaveLength(2)

    fireEvent.click(approveButtons[0])
    fireEvent.click(approveButtons[0])

    await waitFor(() => expect(approveButtons[0].getAttribute('aria-busy')).toBe('true'))
    expect(approveButtons[1].getAttribute('aria-busy')).toBeNull()
    expect(fx.decideBooking).toHaveBeenCalledTimes(1)
    expect(fx.decideBooking).toHaveBeenCalledWith('acc-1', 'ev-1', 'bk-1', 'confirm', undefined)

    await act(async () => {
      hold.reject(new Error('decide failed'))
      await Promise.resolve()
    })

    await waitFor(() => expect(approveButtons[0].getAttribute('aria-busy')).toBeNull())
    expect((approveButtons[0] as HTMLButtonElement).disabled).toBe(false)
  })

  it('申込の承認通信中に店を切り替えて元の店へ戻しても通信完了まで同じ申込へ二重送信しない', async () => {
    const hold = deferred<unknown>()
    fx.decideBooking.mockReturnValue(hold.promise)

    const view = render(<EventBookingsV8 />)
    const approveButtons = await screen.findAllByRole('button', { name: '承認する' })
    fireEvent.click(approveButtons[0])
    await waitFor(() => expect(fx.decideBooking).toHaveBeenCalledTimes(1))

    fx.accountId = 'acc-2'
    view.rerender(<EventBookingsV8 />)
    fx.accountId = 'acc-1'
    view.rerender(<EventBookingsV8 />)

    const approveButtonsAfter = await screen.findAllByRole('button', { name: '承認する' })
    fireEvent.click(approveButtonsAfter[0])
    expect(fx.decideBooking).toHaveBeenCalledTimes(1)

    await act(async () => {
      hold.resolve({})
      await Promise.resolve()
    })
  })

  it('申込の承認通信中にアカウント未選択（早期 return）を挟んで元の店へ戻してもフック順序が崩れず通信完了まで二重送信しない', async () => {
    const hold = deferred<unknown>()
    fx.decideBooking.mockReturnValue(hold.promise)

    const view = render(<EventBookingsV8 />)
    const approveButtons = await screen.findAllByRole('button', { name: '承認する' })
    fireEvent.click(approveButtons[0])
    await waitFor(() => expect(fx.decideBooking).toHaveBeenCalledTimes(1))

    fx.accountId = null as unknown as string
    view.rerender(<EventBookingsV8 />)
    expect(screen.getByText('LINEアカウントを選択してください')).toBeTruthy()

    fx.accountId = 'acc-1'
    view.rerender(<EventBookingsV8 />)
    const approveButtonsAfter = await screen.findAllByRole('button', { name: '承認する' })
    fireEvent.click(approveButtonsAfter[0])
    expect(fx.decideBooking).toHaveBeenCalledTimes(1)

    await act(async () => {
      hold.resolve({})
      await Promise.resolve()
    })
  })
})
