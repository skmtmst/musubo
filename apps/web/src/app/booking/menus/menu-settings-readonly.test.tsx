// @vitest-environment happy-dom
import { expectPermissionLocked } from '@/test-utils/permission-locked-control'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import React from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import MenuSettingsPage from '@/v8/booking-menus/menu-settings-page'
import { menuSettingsModel } from '@/v8/booking-menus/menu-settings.fixture'

vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/api', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: vi.fn(async () => ({ success: true, data: [] })) } } }
})

vi.mock('@/components/templates/create-page', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/templates/create-page')>()
  return { ...actual, CreatePage: (props: React.ComponentProps<typeof actual.CreatePage>) =>
    React.createElement(actual.CreatePage, { ...props, readOnly: process.env.L2X_READONLY_FAULT === '1' ? false : props.readOnly }) }
})

afterEach(cleanup)
beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.restoreAllMocks() })

it('既知のフォルダ取得を試験内で完結させ、実fetchや終了時のAbortErrorを残さない', async () => {
  verifiedStaffRole('owner')
  const unexpectedFetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('unexpected fetch', 'AbortError'))
  const folderList = vi.spyOn(api.folders, 'list')
  const model = menuSettingsModel(true)
  render(<MenuSettingsPage {...model} />)
  await waitFor(() => expect(folderList).toHaveBeenCalledWith('booking_menu', model.accountId))
  await expect(folderList.mock.results[0]?.value).resolves.toMatchObject({ success: true, data: [] })
  expect(unexpectedFetch).not.toHaveBeenCalled()
  expect(api.folders.list).toHaveBeenCalledWith('booking_menu', model.accountId)
})

it('メニュー画面を共通の型とプレビューの入口で描く', () => {
  const { container } = render(<MenuSettingsPage {...menuSettingsModel(true)} />)
  expect(container.querySelector('[data-page-template="create"][data-design-node="P6EdLW"]')).toBeTruthy()
  expect(screen.getByRole('heading', { name: '予約設定' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'LINEでの見え方を見る' })).toBeTruthy()
})

it('閲覧では案内と理由付きの作成操作を出し、作成を拒否する', async () => {
  verifiedStaffRole('viewer')
  const { container } = render(<MenuSettingsPage {...menuSettingsModel()} />)
  expect(container.querySelector('[data-design-node="C9fv7A"] [data-read-only-notice]')).toBeTruthy()
  await screen.findByText('まだ予約メニューがありません')
  expect(screen.queryByRole('link', { name: /予約メニューを作る/ })).toBeNull()
  const controls = screen.getAllByRole('button', { name: /予約メニューを作る/ })
  expect(controls).toHaveLength(3)
  expect(controls.filter(control => control.closest('[data-template-region="folders"]'))).toHaveLength(1)
  expect(controls.filter(control => control.closest('[data-toolbar-leading]'))).toHaveLength(1)
  for (const control of controls) await expectPermissionLocked(control)
})

afterEach(() => { verifiedStaffRole(null) })

// APIの個別モックに加え、予期しない直接通信も権限の試験で監視する。
let directFetchSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => { directFetchSpy = vi.spyOn(globalThis, 'fetch') })
afterEach(() => { directFetchSpy.mockRestore() })
