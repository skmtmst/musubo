// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { StaffMember } from '@line-crm/shared'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* 飲食店の「はじめの設定」の数は店ごとの集計。選んでいる店が控えの店と同じと確かめた時だけ前回の数を出す。 */
const net = vi.hoisted(() => ({ storeContext: vi.fn() }))
vi.mock('@/lib/restaurant-selected-store', () => ({ readSelectedRestaurantStore: net.storeContext }))

import { ApiError } from '@/lib/api/transport/errors'
import { forgetStaffIdentity, rememberStaffIdentity } from '@/lib/staff-identity-state'
import { usePreviousSetupCount } from './setup-chip-previous'

const selected = (id: string | null) => ({ success: true, data: { selectedStore: id ? { id, name: id } : null } })
type Latest = Parameters<typeof usePreviousSetupCount>[1]
const waiting: Latest = { waiting: true, confirmed: null, dismissed: null, style: 'restaurant', error: null }
const open = (latest: Latest) => renderHook((props: Latest) => usePreviousSetupCount('acc-1', props), { initialProps: latest })

async function openedBefore(style: Latest['style'] = 'restaurant') {
  const view = open({ waiting: false, confirmed: { done: 3, total: 9 }, dismissed: false, style, error: null })
  await waitFor(() => expect(Object.keys(localStorage).some((key) => key.includes('setup-chip:'))).toBe(true))
  view.unmount()
}

beforeEach(() => {
  localStorage.clear()
  net.storeContext.mockReset().mockResolvedValue(selected('store-a'))
  rememberStaffIdentity({ id: 'staff-1', role: 'owner', permissionKeys: [] } as unknown as StaffMember)
})
afterEach(() => { cleanup(); forgetStaffIdentity() })

it('店を確かめ終わるまで出さず、同じ店と分かったら出す', async () => {
  await openedBefore()
  let answer!: (value: unknown) => void
  net.storeContext.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  net.storeContext.mockClear()
  const view = open(waiting)
  await waitFor(() => expect(net.storeContext).toHaveBeenCalled())
  expect(view.result.current.previous).toBeNull()
  await act(async () => { answer(selected('store-a')) })
  expect(view.result.current.previous).toEqual({ done: 3, total: 9 })
})

it.each([['別の店', async () => selected('store-b')], ['店が未選択', async () => selected(null)], ['店を読めない', async () => { throw new Error('offline') }]] as const)('%s時は出さない', async (_name, answer) => {
  await openedBefore()
  net.storeContext.mockImplementation(answer)
  net.storeContext.mockClear()
  const view = open(waiting)
  await waitFor(() => expect(net.storeContext).toHaveBeenCalled())
  await act(async () => {})
  expect(view.result.current.previous).toBeNull()
})

it('店の無い業種では、店を問い合わせずにすぐ出す', async () => {
  await openedBefore('salon')
  const view = open({ ...waiting, style: 'salon' })
  expect(view.result.current.previous).toEqual({ done: 3, total: 9 })
  expect(net.storeContext).not.toHaveBeenCalled()
})

it('権限なしが返ったら控えを捨て、次に開いても出さない', async () => {
  await openedBefore('salon')
  const view = open({ ...waiting, style: 'salon' })
  view.rerender({ ...waiting, style: 'salon', error: new ApiError(403, '権限がありません') })
  expect(view.result.current.previous).toBeNull()
  view.unmount()
  const again = open({ ...waiting, style: 'salon' })
  expect(again.result.current.previous).toBeNull()
})
