// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})
import ReservationDetailDialog from './detail-dialog'
import { CancelReservationDialog, EditReservationDialog } from '../restaurant/reservations/dialogs'
import { at, reservation, snapshotOf, tables } from '../restaurant/booking-kit/test-data'
import { pickEntity } from '@/components/shared/entity-picker-test-helpers'
import type { ReservationEditSaveResult } from '../restaurant/reservations/edit-save-result'

vi.mock('@/lib/restaurant-test-api', () => ({
  restaurantTestApi: {
    customerHistory: vi.fn().mockResolvedValue({ data: { visitCount: 1, visits: [] } }),
    seatAvailability: vi.fn().mockResolvedValue({ success: true, data: { tables: [] } }),
  },
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('飲食店の会計金額・席割り当て保存の処理中スピナーと二度押し防止', () => {
  it('会計の金額を入れて「退店にする」を二度押ししても二重に記録されず、スピナー表示と失敗復帰が働く。予約詳細の「予約を有効に戻す」でもスピナーが出る', async () => {
    const snap = snapshotOf()
    const seated = reservation('r-seated', {
      customer_name: '会計確認 太郎',
      status: 'visited',
      arrived_at: at(0, 18),
      starts_at: at(0, 18),
      ends_at: at(0, 20),
      table_id: 't1',
    })

    let resolveDepart!: (value: { error?: unknown }) => void
    const onAttendance = vi.fn(
      () => new Promise<{ error?: unknown }>((resolve) => { resolveDepart = resolve }),
    )

    render(
      <ReservationDetailDialog
        reservation={seated}
        accountId="account-1"
        tables={snap.tables}
        courses={snap.menuItems}
        busy={false}
        canWrite
        onClose={() => {}}
        onCancel={() => {}}
        onRestore={() => {}}
        onEdit={() => {}}
        onAttendance={onAttendance}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '退店にする' }))
    const checkoutDialog = screen.getByRole('dialog', { name: '退店にしますか？' })
    const amountInput = within(checkoutDialog).getByRole('textbox') as HTMLInputElement
    fireEvent.change(amountInput, { target: { value: '8600' } })

    const confirmBtn = within(checkoutDialog).getByRole('button', { name: '退店にする' })
    fireEvent.click(confirmBtn)
    fireEvent.click(confirmBtn)

    expect(onAttendance).toHaveBeenCalledTimes(1)
    expect(onAttendance).toHaveBeenCalledWith(
      'r-seated',
      'depart',
      expect.objectContaining({ checkoutAmount: 8600, requestId: expect.any(String) }),
    )
    await waitFor(() => {
      expect(within(checkoutDialog).getByRole('button', { name: /退店にする|記録中|処理/ }).getAttribute('aria-busy')).toBe('true')
    })

    // 失敗時は入力値を保ったままスピナーが解除され、再試行できる状態に戻る
    await act(async () => {
      resolveDepart({ error: new Error('network') })
    })
    await waitFor(() => {
      const recovered = within(checkoutDialog).getByRole('button', { name: '退店にする' }) as HTMLButtonElement
      expect(recovered.getAttribute('aria-busy')).not.toBe('true')
      expect(recovered.disabled).toBe(false)
    })
    expect(amountInput.value).toBe('8600')

    cleanup()

    // 取消済みの予約詳細（インラインメニュー）で「予約を有効に戻す」を押したときも二度押しされず Promise 完了まで保護される
    const cancelled = reservation('r-cancelled', {
      customer_name: '取消確認 花子',
      status: 'cancelled',
      starts_at: at(0, 19),
      ends_at: at(0, 21),
    })
    let rejectRestore!: (reason?: unknown) => void
    const onRestore = vi.fn(
      () => new Promise<void>((_resolve, reject) => { rejectRestore = reject }),
    )

    render(
      <ReservationDetailDialog
        reservation={cancelled}
        accountId="account-1"
        tables={snap.tables}
        courses={snap.menuItems}
        busy={false}
        canWrite
        onClose={() => {}}
        onCancel={() => {}}
        onRestore={onRestore}
        onEdit={() => {}}
      />,
    )

    const restoreBtn = screen.getByRole('button', { name: '予約を有効に戻す' })
    fireEvent.click(restoreBtn)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /予約を有効に戻す|処理中/ }).getAttribute('aria-busy')).toBe('true')
    })
    // 処理中の二度押しで二重送信しない
    fireEvent.click(screen.getByRole('button', { name: /予約を有効に戻す|処理中/ }))
    expect(onRestore).toHaveBeenCalledTimes(1)

    await act(async () => {
      rejectRestore(new Error('failed'))
    })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '予約を有効に戻す' }).getAttribute('aria-busy')).not.toBe('true')
    })

    cleanup()

    // 予約取消確認窓の「取り消す」でも処理中にスピナー（aria-busy="true"）が出て二重送信しない
    let resolveCancel!: () => void
    const onConfirmCancel = vi.fn(() => new Promise<void>((resolve) => { resolveCancel = resolve }))
    render(
      <CancelReservationDialog
        reservation={seated}
        accountId="account-1"
        busy
        onClose={() => {}}
        onConfirm={onConfirmCancel}
      />,
    )
    expect(screen.getByRole('button', { name: /取り消す|処理/ }).getAttribute('aria-busy')).toBe('true')
    resolveCancel?.()
  })

  it('予約変更で席（卓）の割り当てを変えて「保存する」を二度押ししても二重に記録されず、処理中にスピナーが出て他ボタンと連動せず失敗時に戻る', async () => {
    const target = reservation('r-seat', {
      customer_name: '配席テスト 様',
      status: 'cancelled',
      guest_count: 2,
      table_id: 't1',
      starts_at: '2026-11-02T09:00:00.000Z',
      ends_at: '2026-11-02T11:00:00.000Z',
    })

    let resolveSave!: (value: ReservationEditSaveResult) => void
    const onSave = vi.fn(
      () => new Promise<ReservationEditSaveResult>((resolve) => { resolveSave = resolve }),
    )
    let resolveRestore!: () => void
    const onRestore = vi.fn(
      () => new Promise<void>((resolve) => { resolveRestore = resolve }),
    )

    render(
      <EditReservationDialog
        accountId="account-1"
        reservation={target}
        tables={tables}
        courses={[]}
        busy={false}
        canWrite
        onClose={() => {}}
        onSave={onSave}
        onCancelReservation={() => {}}
        onRestore={onRestore}
      />,
    )

    await pickEntity('卓', /T2/)

    const saveBtn = screen.getByRole('button', { name: '保存する' })
    const restoreBtn = screen.getByRole('button', { name: '予約を有効に戻す' })

    fireEvent.click(saveBtn)
    fireEvent.click(saveBtn)

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ tableId: 't2', expectedVersion: 1 }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /保存する|保存しています/ }).getAttribute('aria-busy')).toBe('true')
    })
    // 隣の「予約を有効に戻す」は連動して回らない
    expect(restoreBtn.getAttribute('aria-busy')).not.toBe('true')

    // 失敗で返ったときは表示と操作可能状態が戻る
    await act(async () => {
      resolveSave({ saved: false })
    })
    await waitFor(() => {
      const recoveredSave = screen.getByRole('button', { name: '保存する' }) as HTMLButtonElement
      expect(recoveredSave.getAttribute('aria-busy')).not.toBe('true')
      expect(recoveredSave.disabled).toBe(false)
    })

    // 逆に「予約を有効に戻す」を押したときは「保存する」は連動して回らない
    fireEvent.click(screen.getByRole('button', { name: '予約を有効に戻す' }))
    expect(onRestore).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /予約を有効に戻す|処理中/ }).getAttribute('aria-busy')).toBe('true')
    })
    expect(screen.getByRole('button', { name: '保存する' }).getAttribute('aria-busy')).not.toBe('true')

    await act(async () => {
      resolveRestore()
    })
  })
})
