// @vitest-environment happy-dom
/* キャンセル待ちの取り消しの窓：送っている間に店を切り替えても、送信中の印を次の店へ持ち込まず、前の店の結果を次の店に出さない。 */
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:9'
})

const fx = vi.hoisted(() => ({ cancelSeatWaitlist: vi.fn(), toast: vi.fn() }))
vi.mock('@/lib/restaurant-test-api', () => ({ restaurantTestApi: { cancelSeatWaitlist: fx.cancelSeatWaitlist } }))
vi.mock('@/components/shared/toast', async (importOriginal) => ({ ...await importOriginal<typeof import('@/components/shared/toast')>(), notifyToast: fx.toast }))

import type { SeatWaitlistEntry } from '@/lib/restaurant-test-api'
import { useSeatWaitlistCancel } from './cancel-dialog'

const entryOf = (storeId: string): SeatWaitlistEntry => ({
  id: `${storeId}-1`, store_id: storeId, starts_at: '2026-10-01T10:00:00Z', guest_count: 2, customer_name: `見本 ${storeId}`, status: 'waiting', hold_minutes: 30,
  table_id: null, invited_at: null, hold_expires_at: null, notified_at: null, created_at: '2026-10-01T00:00:00Z', confirmation_revision: 3,
})

function Harness({ storeId, reload }: { storeId: string; reload: () => Promise<void> }) {
  const cancel = useSeatWaitlistCancel({ accountId: 'fixture-account', storeId, storeName: `見本 ${storeId}店`, scope: JSON.stringify(['fixture-account', storeId]), reload })
  return <><button type="button" onClick={() => cancel.open(entryOf(storeId))}>{`${storeId}の待ちを取り消す`}</button>{cancel.dialog}</>
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const dialog = () => screen.getByRole('alertdialog', { name: 'キャンセル待ちを取り消しますか？' })
/** 確定のボタン。送っている間は文字が「保存しています…」に替わるので、文字ではなく役目の印で探す。 */
const confirmIn = (element: HTMLElement) => {
  const button = element.querySelector<HTMLElement>('button[data-dialog-action="danger"]')
  if (!button) throw new Error('確定のボタンがありません')
  return button
}
const isDisabled = (element: HTMLElement) => element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true' || element.getAttribute('aria-busy') === 'true'

beforeEach(() => { fx.toast.mockReset(); fx.cancelSeatWaitlist.mockReset() })
afterEach(cleanup)

it.each(['成功', '失敗'] as const)('A店の取り消しを送っている間に B店へ切り替え、A が%sで返っても、B の窓は押せて A の結果を B に出さない', async (outcome) => {
  const pending = deferred<unknown>()
  fx.cancelSeatWaitlist.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ success: true, data: { status: 'cancelled' } })
  const reload = vi.fn().mockResolvedValue(undefined)
  const view = render(<Harness storeId="A" reload={reload} />)
  fireEvent.click(screen.getByRole('button', { name: 'Aの待ちを取り消す' }))
  fireEvent.click(confirmIn(dialog()))
  await waitFor(() => expect(fx.cancelSeatWaitlist).toHaveBeenCalledWith('fixture-account', 'A-1', 3))
  await waitFor(() => expect(isDisabled(confirmIn(dialog()))).toBe(true))

  view.rerender(<Harness storeId="B" reload={reload} />)
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await act(async () => {
    if (outcome === '成功') pending.resolve({ success: true })
    else pending.reject(Object.assign(new Error('fixture network'), { status: 503 }))
    await pending.promise.catch(() => undefined)
  })

  fireEvent.click(screen.getByRole('button', { name: 'Bの待ちを取り消す' }))
  const next = dialog()
  expect(next.textContent).toContain('見本 Bさまの待ちを取り消します')
  expect(isDisabled(confirmIn(next))).toBe(false)
  expect(isDisabled(within(next).getByRole('button', { name: 'キャンセル' }))).toBe(false)
  expect(within(next).queryByRole('alert')).toBeNull()
  expect(fx.toast).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()

  fireEvent.click(confirmIn(next))
  await waitFor(() => expect(fx.cancelSeatWaitlist).toHaveBeenLastCalledWith('fixture-account', 'B-1', 3))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(fx.toast).toHaveBeenCalledExactlyOnceWith('見本 Bさまのキャンセル待ちを取り消しました。')
  expect(reload).toHaveBeenCalledTimes(1)
})

it('A店の取り消しがまだ返らない間でも B店の取り消しを送れて、あとから返った A の結果を B に出さない', async () => {
  const pending = deferred<unknown>()
  fx.cancelSeatWaitlist.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ success: true, data: { status: 'cancelled' } })
  const reload = vi.fn().mockResolvedValue(undefined)
  const view = render(<Harness storeId="A" reload={reload} />)
  fireEvent.click(screen.getByRole('button', { name: 'Aの待ちを取り消す' }))
  fireEvent.click(confirmIn(dialog()))
  await waitFor(() => expect(fx.cancelSeatWaitlist).toHaveBeenCalledTimes(1))

  view.rerender(<Harness storeId="B" reload={reload} />)
  fireEvent.click(screen.getByRole('button', { name: 'Bの待ちを取り消す' }))
  expect(isDisabled(confirmIn(dialog()))).toBe(false)
  fireEvent.click(confirmIn(dialog()))
  await waitFor(() => expect(fx.cancelSeatWaitlist).toHaveBeenLastCalledWith('fixture-account', 'B-1', 3))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

  await act(async () => {
    pending.reject(Object.assign(new Error('fixture conflict'), { status: 409 }))
    await pending.promise.catch(() => undefined)
  })
  expect(fx.toast).toHaveBeenCalledExactlyOnceWith('見本 Bさまのキャンセル待ちを取り消しました。')
  expect(reload).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Bの待ちを取り消す' }))
  expect(within(dialog()).queryByRole('alert')).toBeNull()
  expect(isDisabled(confirmIn(dialog()))).toBe(false)
})

it('A店へ戻っても、切り替える前に送った A の取り消しの結果で窓を開き直さず、送信中の印も残さない', async () => {
  const pending = deferred<unknown>()
  fx.cancelSeatWaitlist.mockReturnValueOnce(pending.promise)
  const reload = vi.fn().mockResolvedValue(undefined)
  const view = render(<Harness storeId="A" reload={reload} />)
  fireEvent.click(screen.getByRole('button', { name: 'Aの待ちを取り消す' }))
  fireEvent.click(confirmIn(dialog()))
  await waitFor(() => expect(fx.cancelSeatWaitlist).toHaveBeenCalledTimes(1))

  view.rerender(<Harness storeId="B" reload={reload} />)
  view.rerender(<Harness storeId="A" reload={reload} />)
  // 切り替える前の窓は、同じ店へ戻っても開き直さない。
  expect(screen.queryByRole('alertdialog')).toBeNull()
  await act(async () => {
    pending.resolve({ success: true })
    await pending.promise
  })
  expect(fx.toast).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Aの待ちを取り消す' }))
  expect(isDisabled(confirmIn(dialog()))).toBe(false)
})

it('B店で送っている間に A店の返事が来ても、B の送信中の印を外さない（二度押しさせない）', async () => {
  const first = deferred<unknown>()
  const second = deferred<unknown>()
  fx.cancelSeatWaitlist.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const reload = vi.fn().mockResolvedValue(undefined)
  const view = render(<Harness storeId="A" reload={reload} />)
  fireEvent.click(screen.getByRole('button', { name: 'Aの待ちを取り消す' }))
  fireEvent.click(confirmIn(dialog()))
  await waitFor(() => expect(fx.cancelSeatWaitlist).toHaveBeenCalledTimes(1))

  view.rerender(<Harness storeId="B" reload={reload} />)
  fireEvent.click(screen.getByRole('button', { name: 'Bの待ちを取り消す' }))
  fireEvent.click(confirmIn(dialog()))
  await waitFor(() => expect(fx.cancelSeatWaitlist).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(isDisabled(confirmIn(dialog()))).toBe(true))

  await act(async () => {
    first.resolve({ success: true })
    await first.promise
  })
  expect(isDisabled(confirmIn(dialog()))).toBe(true)
  fireEvent.click(confirmIn(dialog()))
  expect(fx.cancelSeatWaitlist).toHaveBeenCalledTimes(2)

  await act(async () => {
    second.resolve({ success: true })
    await second.promise
  })
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  expect(fx.toast).toHaveBeenCalledExactlyOnceWith('見本 Bさまのキャンセル待ちを取り消しました。')
})
