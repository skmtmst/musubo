// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BookingRequest, BookingVisitMark } from '@/lib/api'

const fixture = vi.hoisted(() => ({
  getToday: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  bookingApi: {
    getToday: fixture.getToday,
    postVisitMark: fixture.post,
    deleteVisitMark: fixture.del,
  },
}))

import ToastHost, { clearToastsForTest } from '@/components/shared/toast'
import PeopleDayList from './day-list'
import { usePeopleVisitMarks } from './use-visit-marks'

const row = {
  id: 'bk-1',
  starts_at: '2026-10-04T05:00:00Z',
  ends_at: '2026-10-04T06:00:00Z',
  status: 'confirmed',
  friend_name: '山田 花子',
  menu_name: 'カット',
  staff_name: '佐藤',
} as BookingRequest

function View() {
  const visits = usePeopleVisitMarks('acc-1', '2026-10-04', true, () => {})
  return (
    <>
      <PeopleDayList rows={[row]} canMark visits={visits} onOpen={() => {}} />
      <ToastHost />
    </>
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  cleanup()
  clearToastsForTest()
  vi.clearAllMocks()
})

it('行内の「来店した」は処理中にスピナー（aria-busy）を出し、連打で二重送信せず、完了で消える', async () => {
  let mark: BookingVisitMark | null = null
  fixture.getToday.mockImplementation(async () => ({ bookings: [{ id: row.id, visit_mark: mark }] }))
  const pending = deferred<{ visit_mark: BookingVisitMark }>()
  fixture.post.mockReturnValueOnce(pending.promise)

  render(<View />)
  const button = (await screen.findByRole('button', { name: '来店した' })) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))

  fireEvent.click(button)
  fireEvent.click(button)

  expect(fixture.post).toHaveBeenCalledTimes(1)
  expect(button.getAttribute('aria-busy')).toBe('true')
  expect(button.textContent).toContain('処理中…')
  expect(button.querySelector('svg')).toBeTruthy()

  mark = { kind: 'visited', late_minutes: null } as BookingVisitMark
  await act(async () => {
    pending.resolve({ visit_mark: mark! })
  })

  const undo = (await screen.findByRole('button', { name: '取り消す' })) as HTMLButtonElement
  expect(undo.getAttribute('aria-busy')).toBeNull()
})

it('行内の「取り消す」は処理中にスピナーを出し、失敗したら元の押せる表示へ戻る', async () => {
  const mark = { kind: 'visited', late_minutes: null } as BookingVisitMark
  fixture.getToday.mockImplementation(async () => ({ bookings: [{ id: row.id, visit_mark: mark }] }))
  const pending = deferred<void>()
  fixture.del.mockReturnValueOnce(pending.promise)

  render(<View />)
  const undo = (await screen.findByRole('button', { name: '取り消す' })) as HTMLButtonElement
  await waitFor(() => expect(undo.disabled).toBe(false))

  fireEvent.click(undo)
  fireEvent.click(undo)

  expect(fixture.del).toHaveBeenCalledTimes(1)
  expect(undo.getAttribute('aria-busy')).toBe('true')
  expect(undo.textContent).toContain('処理中…')

  await act(async () => {
    pending.reject(new Error('network'))
  })

  await waitFor(() => expect(undo.getAttribute('aria-busy')).toBeNull())
  expect(undo.textContent).toBe('取り消す')
  expect(undo.disabled).toBe(false)
})
