// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ replace: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: nav.replace }) }))
vi.mock('./series-drawer', () => ({
  default: ({ open, onCreated, onClose }: { open: boolean; onCreated: () => void; onClose: () => void }) =>
    open ? (
      <div>
        <button type="button" onClick={onCreated}>作成完了</button>
        <button type="button" onClick={onClose}>閉じる</button>
      </div>
    ) : null,
}))

import SeriesHost from './series-host'
import type { BookingMenu, BookingStaff } from '@/lib/api'

afterEach(() => {
  cleanup()
  nav.replace.mockReset()
})

const menus = [{ id: 'm1', name: 'カット', duration_minutes: 60 }] as BookingMenu[]
const staffList = [{ id: 's1', display_name: '田中' }] as BookingStaff[]

it('不正な開始日時がURLに入っても例外で落ちず描画しない', () => {
  const params = new URLSearchParams('series=new&seriesAt=not-a-date&seriesMenu=m1&seriesFriend=f1')
  expect(() => {
    render(<SeriesHost params={params} accountId="acc-1" menus={menus} staffList={staffList} basePath="/booking/bookings" />)
  }).not.toThrow()
  expect(screen.queryByRole('button', { name: '作成完了' })).toBeNull()
})

it('繰り返し予約を作成して閉じたらURLの指定を消し、台帳の再読込を呼ぶ', () => {
  const onCreated = vi.fn()
  const params = new URLSearchParams('view=list&series=new&seriesAt=2026-12-15T10:00:00Z&seriesMenu=m1&seriesFriend=f1')
  render(
    <SeriesHost
      params={params}
      accountId="acc-1"
      menus={menus}
      staffList={staffList}
      basePath="/booking/bookings"
      onCreated={onCreated}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: '作成完了' }))
  expect(nav.replace).toHaveBeenCalledWith('/booking/bookings?view=list')
  expect(onCreated).toHaveBeenCalledTimes(1)
})
