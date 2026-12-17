// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StyleRow } from './model'

const fx = vi.hoisted(() => ({
  account: 'acc-1',
  store: 'store-1',
  role: 'owner',
  decide: vi.fn(),
  postVisitMark: vi.fn(),
  attendance: vi.fn(),
  preparingOpen: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: fx.account }),
}))
vi.mock('@/lib/staff-role', () => ({
  useStaffRole: () => fx.role,
}))
vi.mock('@/components/shell/page-chrome', () => ({
  usePageTitle: () => {},
  usePageCrumbs: () => {},
}))
vi.mock('@/v8/restaurant/dashboard/public/use-store-today/index', () => ({
  useStoreToday: () => ({ store: { id: fx.store }, reload: vi.fn().mockResolvedValue(undefined) }),
}))
vi.mock('@/components/shared/preparing-dialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/shared/preparing-dialog')>()),
  PREPARING_TITLE: 'preparing',
  usePreparingDialog: () => ({ open: fx.preparingOpen, dialog: null }),
}))
vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: {
    attendance: (...args: unknown[]) => fx.attendance(...args),
  },
}))
vi.mock('@/lib/api/helpers/styles', () => ({
  styleApi: {
    summary: vi.fn().mockRejectedValue(new Error('unavailable')),
    schedule: vi.fn().mockRejectedValue(new Error('unavailable')),
    analytics: vi.fn().mockRejectedValue(new Error('unavailable')),
    get: vi.fn().mockRejectedValue(new Error('unavailable')),
  },
}))
vi.mock('@/components/shared/toast', () => ({
  notifyToast: fx.toast,
}))
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  bookingApi: {
    getPaymentConfig: vi.fn().mockResolvedValue({ data: {} }),
    decideRequest: fx.decide,
    postVisitMark: fx.postVisitMark,
  },
  eventsApi: {},
}))

import { useStyleDashboard } from './use-style-dashboard'
import { ClosureDialog } from './settings-panels'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const row1: StyleRow = {
  id: 'booking:b-1',
  time: '10:00',
  name: '佐藤',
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
}

const row2: StyleRow = {
  id: 'booking:b-2',
  time: '11:00',
  name: '鈴木',
  booking: {
    id: 'b-2',
    kind: 'booking',
    version: 1,
    confirmationRevision: 1,
    updatedAt: null,
    price: 0,
    partySize: 1,
    startsAt: '2026-11-03T11:00:00+09:00',
  },
}

beforeEach(() => {
  fx.account = 'acc-1'
  fx.store = 'store-1'
  fx.role = 'owner'
  fx.decide.mockReset()
  fx.postVisitMark.mockReset()
  fx.toast.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('用途別ホームの条件変更時の待ち状態とロック解除', () => {
  it('承認の通信中に日付や担当者を変えると待ち状態が即座に解け、古い通信の完了は新しい条件の待ち状態やロックに触らない', async () => {
    const hold1 = deferred<{ status: string }>()
    const hold2 = deferred<{ status: string }>()
    fx.decide.mockReturnValueOnce(hold1.promise).mockReturnValueOnce(hold2.promise)

    const view = renderHook(() => useStyleDashboard('salon'))

    let firstOp!: Promise<void>
    act(() => {
      firstOp = view.result.current.approve(row1)
    })
    expect(view.result.current.busy).toBe(row1.id)
    expect(view.result.current.busyAction).toBe('approve')

    act(() => {
      view.result.current.setDate('2026-11-03')
    })

    await waitFor(() => {
      expect(view.result.current.busy).toBe('')
      expect(view.result.current.busyAction).toBe('')
    })

    let secondOp!: Promise<void>
    act(() => {
      secondOp = view.result.current.approve(row2)
      void view.result.current.approve(row2)
    })
    expect(fx.decide).toHaveBeenCalledTimes(2)
    expect(view.result.current.busy).toBe(row2.id)
    expect(view.result.current.busyAction).toBe('approve')

    await act(async () => {
      hold1.resolve({ status: 'confirmed' })
      await firstOp
    })

    expect(view.result.current.busy).toBe(row2.id)
    expect(view.result.current.busyAction).toBe('approve')

    act(() => {
      void view.result.current.approve(row2)
    })
    expect(fx.decide).toHaveBeenCalledTimes(2)

    await act(async () => {
      hold2.resolve({ status: 'confirmed' })
      await secondOp
    })

    expect(view.result.current.busy).toBe('')
    expect(view.result.current.busyAction).toBe('')
  })

  it('休みを入れる窓で予約確認の通信中に日付が変わると確認中スピナーが解除される', async () => {
    const holdPreview = deferred<Array<{ time: string; name: string; sub: string }>>()
    const preview = vi.fn(() => holdPreview.promise)

    const view = render(
      <ClosureDialog
        open
        date="2026-11-02"
        targets={{ staff: [{ id: 'st-1', name: '山田' }], seats: [] }}
        seatNoun="担当者"
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
        preview={preview}
        accountId="acc-1"
      />,
    )

    const confirmButton = await screen.findByRole('button', { name: '休みを入れる' })
    fireEvent.click(confirmButton)
    await waitFor(() => expect(confirmButton.getAttribute('aria-busy')).toBe('true'))

    view.rerender(
      <ClosureDialog
        open
        date="2026-11-03"
        targets={{ staff: [{ id: 'st-1', name: '山田' }], seats: [] }}
        seatNoun="担当者"
        busy={false}
        onClose={vi.fn()}
        onSave={vi.fn()}
        preview={preview}
        accountId="acc-1"
      />,
    )

    await act(async () => {
      holdPreview.resolve([])
      await Promise.resolve()
    })

    await waitFor(() => expect(confirmButton.getAttribute('aria-busy')).toBeNull())
    expect((confirmButton as HTMLButtonElement).disabled).toBe(false)
  })

  it('承認や来店印の通信中に担当者を切り替えると別の予約はすぐ操作できるが、元の担当者へ戻しても通信が終わるまで同じ予約へ2回目は送れない', async () => {
    const hold1 = deferred<{ status: string }>()
    const hold2 = deferred<{ status: string }>()
    fx.decide.mockReturnValueOnce(hold1.promise).mockReturnValueOnce(hold2.promise)
    const holdVisit = deferred<{ status: string }>()
    fx.postVisitMark.mockReturnValueOnce(holdVisit.promise)

    const view = renderHook(() => useStyleDashboard('salon'))

    let firstApprove!: Promise<void>
    act(() => {
      firstApprove = view.result.current.approve(row1)
    })
    expect(view.result.current.busy).toBe(row1.id)
    expect(view.result.current.busyAction).toBe('approve')
    expect(fx.decide).toHaveBeenCalledTimes(1)

    act(() => {
      view.result.current.setStaff('staff-2')
    })

    await waitFor(() => {
      expect(view.result.current.busy).toBe('')
      expect(view.result.current.busyAction).toBe('')
    })

    let secondApprove!: Promise<void>
    act(() => {
      secondApprove = view.result.current.approve(row2)
    })
    expect(fx.decide).toHaveBeenCalledTimes(2)
    expect(view.result.current.busy).toBe(row2.id)

    act(() => {
      view.result.current.setStaff('all')
    })
    await waitFor(() => expect(view.result.current.busy).toBe(''))

    act(() => {
      void view.result.current.approve(row1)
      void view.result.current.markVisit(row1)
    })
    expect(fx.decide).toHaveBeenCalledTimes(2)
    expect(fx.postVisitMark).not.toHaveBeenCalled()

    await act(async () => {
      hold1.resolve({ status: 'confirmed' })
      hold2.resolve({ status: 'confirmed' })
      await Promise.all([firstApprove, secondApprove])
    })

    let visitAfterFinish!: Promise<void> | undefined
    act(() => {
      visitAfterFinish = view.result.current.markVisit(row1)
    })
    expect(fx.postVisitMark).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdVisit.resolve({ status: 'visited' })
      await visitAfterFinish
    })
    expect(view.result.current.busy).toBe('')
  })

  it('休みを入れる窓で保存通信中に店を切り替えて戻しても通信完了まで同じ休みを二重送信しない', async () => {
    const holdSave = deferred<void>()
    const onSave = vi.fn(() => holdSave.promise)
    const preview = vi.fn(async () => ({ rows: [{ time: '19:00', name: 'お客さま', sub: '1名' }], snapshot: 'snap-1' }))

    const view = render(
      <ClosureDialog
        open
        date="2026-11-02"
        targets={{ staff: [{ id: 'st-1', name: '山田' }], seats: [] }}
        seatNoun="担当者"
        busy={false}
        onClose={vi.fn()}
        onSave={onSave}
        preview={preview}
        accountId="acc-1"
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '休みを入れる' }))
    await screen.findByRole('dialog', { name: /重なる予約が/ })
    fireEvent.click(screen.getByRole('button', { name: '休みを入れる' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))

    view.rerender(
      <ClosureDialog
        open={false}
        date="2026-11-02"
        targets={{ staff: [{ id: 'st-1', name: '山田' }], seats: [] }}
        seatNoun="担当者"
        busy={false}
        onClose={vi.fn()}
        onSave={onSave}
        preview={preview}
        accountId="acc-2"
      />,
    )
    view.rerender(
      <ClosureDialog
        open
        date="2026-11-02"
        targets={{ staff: [{ id: 'st-1', name: '山田' }], seats: [] }}
        seatNoun="担当者"
        busy={false}
        onClose={vi.fn()}
        onSave={onSave}
        preview={preview}
        accountId="acc-1"
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: '休みを入れる' }))
    await screen.findByRole('dialog', { name: /重なる予約が/ })
    fireEvent.click(screen.getByRole('button', { name: '休みを入れる' }))
    expect(onSave).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve()
      await Promise.resolve()
    })
  })

  it('会計・返金・支払いの窓の開閉と保存は予約操作用のロックや条件リセットに巻き込まれず base と同じ動きをする', async () => {
    const holdApprove = deferred<{ status: string }>()
    const holdCheckout = deferred<{ ok: boolean }>()
    fx.decide.mockReturnValueOnce(holdApprove.promise)
    fx.attendance.mockReturnValueOnce(holdCheckout.promise)

    const view = renderHook(() => useStyleDashboard('restaurant'))

    // 返金案内窓を開いた状態で条件（日付）を変えても base と同じく勝手に閉じない
    act(() => {
      view.result.current.setRefundRow(row1)
    })
    expect(view.result.current.refundRow).toBe(row1)
    act(() => {
      view.result.current.setDate('2026-11-03')
    })
    expect(view.result.current.refundRow).toBe(row1)

    // 予約承認の通信中でも、支払いの窓・会計の窓の開閉と保存は予約ロックや共有 busy に巻き込まれない
    let approvePromise!: Promise<void>
    act(() => {
      approvePromise = view.result.current.approve(row1)
    })
    act(() => {
      view.result.current.openPayment()
      view.result.current.openCheckout(row2)
    })
    expect(fx.preparingOpen).toHaveBeenCalledWith('お支払い')
    expect(view.result.current.checkoutRow).toBe(row2)

    let checkoutPromise!: Promise<void>
    act(() => {
      checkoutPromise = view.result.current.saveCheckout(4500, 'req-checkout-1')
    })
    expect(fx.attendance).toHaveBeenCalledTimes(1)

    // 会計保存の通信中に条件（日付）を変えても base と同じく会計自身の busy は勝手に消えず新たな会計窓を開かない
    act(() => {
      view.result.current.setDate('2026-11-04')
    })
    act(() => {
      view.result.current.openCheckout(row1)
    })
    expect(view.result.current.checkoutRow).toBeNull()

    await act(async () => {
      holdCheckout.resolve({ ok: true })
      holdApprove.resolve({ status: 'confirmed' })
      await Promise.all([checkoutPromise, approvePromise])
    })
  })
})
