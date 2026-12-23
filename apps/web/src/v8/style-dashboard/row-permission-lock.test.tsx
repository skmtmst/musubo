// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { StyleRow } from './adapter'
import { rowMenuItems } from './parts'
import { TodayList } from './today-list'

afterEach(cleanup)
const reason = '予約を変える権限がありません'
const row = { id: 'r1', time: '18:00', name: '見本 1', people: 2, seat: 'T1', action: 'visit' } as StyleRow
const handlers = { open: vi.fn(), visit: vi.fn(), line: vi.fn(), pay: vi.fn(), copy: vi.fn(), roster: vi.fn(), noShow: vi.fn(), cancel: vi.fn(), refund: vi.fn(), cancelClass: vi.fn() }

it('理由があれば行の来店を押せない形で残し、押しても動かない', () => {
  const onVisit = vi.fn()
  render(<TodayList style="restaurant" rows={[row]} note="" canWrite={false} lockedReason={reason} busyId="" menuFor={() => []} onVisit={onVisit} onUndo={vi.fn()} />)
  const button = screen.getByRole('button', { name: /を来店にする/ })
  expect(button.hasAttribute('data-permission-locked')).toBe(true)
  fireEvent.click(button)
  expect(onVisit).not.toHaveBeenCalled()
})

it('行の「…」は詳細だけ開け、変える項目は理由つきで動かない。理由が無ければ詳細だけを置く', () => {
  const locked = rowMenuItems('restaurant', row, false, handlers, reason)
  expect(locked.map((item) => item.id)).toContain('cancel')
  for (const item of locked.filter((entry) => entry.id !== 'detail')) {
    expect(item).toMatchObject({ disabled: true, lockedReason: reason })
    item.onSelect?.()
  }
  expect(handlers.cancel).not.toHaveBeenCalled()
  expect(rowMenuItems('restaurant', row, false, handlers).map((item) => item.id)).toEqual(['detail'])
})
