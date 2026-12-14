// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => ({
  focusMenuId: 'm-2',
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(fx.focusMenuId ? `menu_id=${fx.focusMenuId}` : ''),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/booking/menus/staff',
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'acc-1' }),
}))
vi.mock('@/lib/staff-role', () => ({ useStaffRole: () => 'owner' }))
vi.mock('./lib/edit-permission', () => ({ useBookingEdit: () => true }))
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    bookingApi: {
      ...actual.bookingApi,
      listMenus: async () => ({
        menus: [
          { id: 'm-1', name: 'トリミング（小型犬）', sort_order: 1, duration_minutes: 60, base_price: 8000, price_mode: 'fixed', is_active: 1 },
          { id: 'm-2', name: 'トリミング（中型犬）', sort_order: 2, duration_minutes: 90, base_price: 9500, price_mode: 'fixed', is_active: 1 },
        ],
      }),
      listStaff: async () => ({
        staff: [
          { id: 's-1', name: '佐々木', display_name: '佐々木', is_active: 1, is_designation_optional: 0 },
          { id: 's-2', name: '高田', display_name: '高田', is_active: 0, is_designation_optional: 1 },
        ],
      }),
      listStaffMenusBulk: async () => ({
        staff: [
          {
            staff_id: 's-1',
            matrix: [
              { menu_id: 'm-1', name: 'トリミング（小型犬）', is_offered: 1, override_duration_minutes: null, override_price: null },
              { menu_id: 'm-2', name: 'トリミング（中型犬）', is_offered: 0, override_duration_minutes: null, override_price: null },
            ],
          },
          {
            staff_id: 's-2',
            matrix: [
              { menu_id: 'm-1', name: 'トリミング（小型犬）', is_offered: 1, override_duration_minutes: null, override_price: null },
              { menu_id: 'm-2', name: 'トリミング（中型犬）', is_offered: 1, override_duration_minutes: null, override_price: null },
            ],
          },
        ],
      }),
    },
  }
})

import AssignMatrixV8 from './assign'

beforeEach(() => {
  fx.focusMenuId = 'm-2'
})

afterEach(() => {
  cleanup()
})

it('renders the staff assignment matrix through shared DataTable contentWidth with horizontal scroll for comparing all columns and preserves cell selection and row focus', async () => {
  const { container } = render(<AssignMatrixV8 />)

  await waitFor(() => {
    expect(screen.getByText('トリミング（小型犬）')).toBeTruthy()
  })

  const frame = container.querySelector('[data-design="Table"] [data-shared-part="list-table"]') as HTMLElement | null
  expect(frame).not.toBeNull()
  expect(frame!.hasAttribute('data-content-width')).toBe(true)
  expect(frame!.hasAttribute('data-scroll-x')).toBe(true)
  expect(frame!.hasAttribute('data-compare-columns')).toBe(true)
  expect(frame!.style.getPropertyValue('--table-lead-min-width')).not.toBe('')
  expect(frame!.style.getPropertyValue('--table-lead-max-width')).not.toBe('')
  expect(frame!.style.getPropertyValue('--table-compare-column-width')).not.toBe('')

  const focusedRow = container.querySelector('#menu-m-2') as HTMLElement | null
  expect(focusedRow).not.toBeNull()
  expect(focusedRow!.getAttribute('data-shared-part')).toBe('list-row')
  expect(focusedRow!.hasAttribute('data-highlighted')).toBe(true)

  const rowHeaders = frame!.querySelectorAll('tbody th[scope="row"]')
  expect(rowHeaders).toHaveLength(2)

  const checkbox = screen.getByRole('checkbox', { name: 'トリミング（中型犬） を 高田 が受ける' })
  const cell = checkbox.closest('td') as HTMLElement
  expect(cell.getAttribute('data-align')).toBe('center')
  expect(cell.hasAttribute('data-cell-interactive')).toBe(true)

  fireEvent.click(cell)
  expect(screen.getByText('升を押したとき（高田 × トリミング（中型犬））')).toBeTruthy()
})