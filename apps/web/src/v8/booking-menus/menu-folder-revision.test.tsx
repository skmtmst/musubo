// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type BookingMenu } from '@/lib/api'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { MenusTabV8 } from './tabs/menus-tab'

const net = vi.hoisted(() => ({ folders: vi.fn(), deleteFolder: vi.fn(), deleteMenu: vi.fn(), versions: vi.fn(), revert: vi.fn(), reload: vi.fn(), revision: 1 }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: net.folders, delete: net.deleteFolder } },
    bookingApi: { ...actual.bookingApi, deleteMenu: net.deleteMenu, listMenuVersions: net.versions, revertMenuVersion: net.revert } }
})
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: 'a', selectedAccount: null }), useAccount: () => ({ selectedAccountId: 'a', selectedAccount: null }) }))
vi.mock('next/navigation', async () => (await import('@/test-utils/navigation-mock')).navigationMock())
vi.mock('@/lib/line-accounts-cache', async original => ({ ...(await original<typeof import('@/lib/line-accounts-cache')>()), loadLineAccounts: vi.fn(async () => ({ success: true, data: [{ id: 'a', name: '見本の店' }] })) }))

const menu: BookingMenu = { id: 'standard', name: '定番メニュー', folder_id: 'regular', category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 1000, price_mode: 'fixed', sort_order: 0, is_active: 1, auto_tag_id: null, version: 3 }
beforeEach(() => {
  verifiedStaffRole('owner')
  window.history.replaceState(null, '', '/')
  for (const fn of [net.folders, net.deleteFolder, net.deleteMenu, net.versions, net.revert, net.reload]) fn.mockReset()
  net.revision = 1
  net.folders.mockImplementation(async () => ({ success: true, data: [{ id: 'regular', kind: 'booking_menu', name: '定番', displayOrder: 0, color: '#2563eb', accountId: 'a', revision: net.revision }], unfiledCount: 0 }))
  net.deleteMenu.mockImplementation(async () => { net.revision += 1; return { ok: true } })
  net.revert.mockImplementation(async () => { net.revision += 1; return { ok: true, version: 4 } })
  net.versions.mockImplementation(async () => ({ versions: [
    { version_number: net.revision === 1 ? 3 : 4, title: '現在の版', status: 'in_use', summary: '', author: null, at: '2026-12-15T00:00:00Z', lines: [] },
    { version_number: 1, title: '第1版', status: 'past', summary: '', author: null, at: '2026-12-14T00:00:00Z', lines: [] },
  ] }))
  net.deleteFolder.mockImplementation(async (_id: string, _account: string, revision: number) => {
    if (revision !== net.revision) throw new ApiError(409, 'folder changed', 'conflict')
    return { success: true }
  })
})
afterEach(() => { cleanup(); forgetStaffIdentity() })

async function openMenuAction(name: string) {
  fireEvent.click(within(screen.getByRole('table', { name: '予約メニュー' })).getByRole('button', { name: '「定番メニュー」のそのほかの操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name }))
}
async function deleteFolderWithCurrentRevision() {
  await waitFor(() => expect(net.folders).toHaveBeenCalledTimes(2))
  const rail = document.querySelector<HTMLElement>('[data-template-region="folders"]')!
  fireEvent.click(within(rail).getByRole('button', { name: 'フォルダ「定番」の操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '削除する' }))
  const dialog = await screen.findByRole('alertdialog', { name: '「定番」を削除しますか？' })
  fireEvent.click(within(dialog).getByRole('button', { name: '削除する' }))
  await waitFor(() => expect(net.deleteFolder).toHaveBeenCalledWith('regular', 'a', 2))
  await waitFor(() => expect(screen.queryByRole('alertdialog', { name: '「定番」を削除しますか？' })).toBeNull())
  expect(screen.queryByText(/フォルダが変更されました/)).toBeNull()
}

describe('メニュー変更後のフォルダの版同期', () => {
  it('メニュー削除直後も最新のフォルダ版で削除できる', async () => {
    render(<MenusTabV8 accountId="a" menus={[menu]} status="ready" error={null} canEdit menuCount={1} onReload={net.reload} onOpenStaff={() => {}} />)
    await screen.findByTitle('定番')
    await openMenuAction('削除する')
    const dialog = screen.getByRole('alertdialog', { name: '「定番メニュー」を削除しますか？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '削除する' }))
    await waitFor(() => expect(net.deleteMenu).toHaveBeenCalledWith('a', 'standard'))
    await waitFor(() => expect(net.reload).toHaveBeenCalledTimes(1))
    await deleteFolderWithCurrentRevision()
  })
  it('版戻し直後も最新のフォルダ版で削除できる', async () => {
    render(<MenusTabV8 accountId="a" menus={[menu]} status="ready" error={null} canEdit menuCount={1} onReload={net.reload} onOpenStaff={() => {}} />)
    await screen.findByTitle('定番')
    await openMenuAction('版の履歴')
    fireEvent.click(await screen.findByText('第1版'))
    fireEvent.click(screen.getByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(await screen.findByRole('button', { name: '新しい版を作る' }))
    await waitFor(() => expect(net.revert).toHaveBeenCalledWith('a', 'standard', 1, 3))
    const drawer = screen.getByRole('dialog', { name: '「定番メニュー」の版の履歴' })
    fireEvent.click(within(drawer).getByRole('button', { name: '閉じる' }))
    await deleteFolderWithCurrentRevision()
  })
})
