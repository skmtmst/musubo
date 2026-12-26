// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BookingMenu } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
}))
vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: vi.fn(async () => ({ success: true, data: [] })) } } }
})
vi.mock('../menu-version-history', () => ({ default: () => null }))

import { MenusTabV8 } from './tabs/menus-tab'

const menu = (id: string, name: string, staff: string[], active = 1) => ({
  id, name, sort_order: 0, version: 1, duration_minutes: 60, is_active: active, description: null, category_label: null,
  assigned_staff: staff.map((display_name, index) => ({ id: `${id}-${index}`, display_name })), booking_count_30_days: 0,
}) as unknown as BookingMenu

beforeEach(() => { verifiedStaffRole('owner') })
afterEach(() => { cleanup(); forgetStaffIdentity() })

it('担当がいない公開中のメニューは黄の札で理由を言い、押すと担当スタッフのタブへ。担当の列は薄い灰の — だけ', () => {
  const onOpenStaff = vi.fn()
  render(<MenusTabV8 accountId="a" status="ready" error={null} menuCount={3} canEdit onReload={() => {}} onOpenStaff={onOpenStaff}
    menus={[menu('m1', '歯みがき教室', []), menu('m2', 'カット', ['佐藤']), menu('m3', 'お休み中', [], 0)]} />)
  const rowOf = (name: string) => screen.getByRole('button', { name, exact: true }).closest('[data-reorder-id]') as HTMLElement
  const noStaff = rowOf('歯みがき教室')
  expect(noStaff.textContent).not.toContain('担当なし')
  expect(noStaff.textContent).toContain('—')
  const chip = within(noStaff).getByText('担当がいないため停止中').closest('[data-tone]') as HTMLElement
  expect(chip.textContent).toBe('担当がいないため停止中')
  expect(chip.dataset.tone).toBe('caution')
  fireEvent.click(chip.closest('button')!)
  expect(onOpenStaff).toHaveBeenCalledTimes(1)
  expect(within(rowOf('カット')).getByText('公開中').textContent).toBe('公開中')
  expect(within(rowOf('お休み中')).getByText('停止中').textContent).toBe('停止中')
})

const describedText = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')

it('閲覧のみではフォルダ列・折り畳み欄・空の一覧の作成入口を止める', () => {
  verifiedStaffRole('viewer')
  const { container } = render(<MenusTabV8 accountId="a" status="ready" error={null} menuCount={0} canEdit={false} onReload={() => {}} onOpenStaff={() => {}} menus={[]} />)
  const regions = [...container.querySelectorAll<HTMLElement>('[data-template-region="folders"], [data-toolbar-leading]')]
  expect(regions).toHaveLength(2)
  const controls = [...regions.map(region => within(region).getByRole('button', { name: '予約メニューを作る' })), screen.getByRole('button', { name: '最初の予約メニューを作る' })]
  for (const b of controls as HTMLButtonElement[]) {
    expect(b.disabled || b.getAttribute('aria-disabled') === 'true').toBe(true)
    expect(b.getAttribute('href')).toBeNull()
    expect(describedText(b)).toMatch(/閲覧|権限|オーナー|管理者/)
  }
})

it('閲覧のみの行では選択欄とメニュー名ボタンに押せない理由を結び付け、メニュー名に重複する title を付けない', () => {
  verifiedStaffRole('viewer')
  render(<MenusTabV8 accountId="a" status="ready" error={null} menuCount={2} canEdit={false} onReload={() => {}} onOpenStaff={() => {}}
    menus={[menu('m1', 'トリミング（小型犬）', ['佐藤']), menu('m2', 'トリミング（中型犬）', ['佐藤'])]} />)
  const checkboxes = screen.getAllByRole('checkbox')
  expect(checkboxes.length).toBeGreaterThanOrEqual(3)
  for (const box of checkboxes) {
    expect(box.getAttribute('aria-disabled')).toBe('true')
    expect(box.hasAttribute('data-permission-locked')).toBe(true)
    expect(describedText(box)).toContain('閲覧のみのため選べません')
  }
  const smallDogButton = screen.getByRole('button', { name: 'トリミング（小型犬）' })
  expect(smallDogButton.getAttribute('aria-disabled')).toBe('true')
  expect(smallDogButton.hasAttribute('data-permission-locked')).toBe(true)
  expect(describedText(smallDogButton)).toMatch(/閲覧|権限|オーナー|管理者/)
  expect(smallDogButton.hasAttribute('title')).toBe(false)
})
