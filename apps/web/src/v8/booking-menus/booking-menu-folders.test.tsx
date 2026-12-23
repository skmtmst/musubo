// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EntitySelect, { entityOptionMetadata } from '@/components/shared/entity-select'
import type { BookingMenu } from '@/lib/api'
import { CustomerBookingCard, useMenuCustomerBooking } from './customer-booking'
import { MenusTabV8 } from './tabs/menus-tab'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'
import { expectLockedFolderMenu, expectPermissionLocked } from '@/test-utils/permission-locked-control'
import { resetListUrlState } from '@/components/shared/list-url-state'

const network = vi.hoisted(() => ({ folders: vi.fn() }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, folders: { ...actual.api.folders, list: network.folders } } }
})
vi.mock('@/contexts/account-context', () => ({ useOptionalAccount: () => ({ selectedAccountId: 'a', selectedAccount: null }), useAccount: () => ({ selectedAccountId: 'a', selectedAccount: null }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

const menus: BookingMenu[] = [
  { id: 'standard', name: '定番メニュー', folder_id: 'regular', category_label: '既存カテゴリ', description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 1000, price_mode: 'fixed', sort_order: 0, is_active: 1, auto_tag_id: null, version: 1 },
  { id: 'other', name: '未分類のメニュー', folder_id: null, category_label: null, description: null, duration_minutes: 15, buffer_after_minutes: 0, base_price: 500, price_mode: 'fixed', sort_order: 1, is_active: 1, auto_tag_id: null, version: 1 },
]
beforeEach(() => {
  verifiedStaffRole('owner')
  resetListUrlState()
  window.history.replaceState(null, '', '/')
  network.folders.mockResolvedValue({ success: true, data: [{ id: 'regular', kind: 'booking_menu', name: '定番', displayOrder: 0, color: '#2563eb', itemCount: 1 }], unfiledCount: 1 })
})
afterEach(() => { cleanup(); forgetStaffIdentity() })
function Addons({ readOnly = false }: { readOnly?: boolean }) {
  const state = useMenuCustomerBooking(!readOnly)
  return <><CustomerBookingCard accountId="a" state={state} menus={menus} selfId={null} readOnly={readOnly} /><output>{state.values.addonMenuIds.join(',')}</output></>
}

describe('予約メニューと追加メニューの選ぶ窓', () => {
  it('案内・検索・表の余白を一覧型の口でそろえる', async () => {
    render(<MenusTabV8 accountId="a" menus={menus} status="ready" error={null} canEdit menuCount={2} onReload={() => {}} onOpenStaff={() => {}} />)
    await screen.findByTitle('定番')
    expect(screen.getByText(/上から並んだ順に/).closest('[data-template-region="notice"]')).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: 'メニュー名で探す' }).closest('[data-template-region="toolbar"]')).toBeTruthy()
    expect(screen.getByRole('table', { name: '予約メニュー' }).closest('[data-template-region="content"]')?.getAttribute('data-content-inset')).toBe('true')
  })
  it.each(['folder', 'search'])('絞り込み中は表示件数と並び替えできない理由をそろえる（%s）', async filter => {
    render(<MenusTabV8 accountId="a" menus={menus} status="ready" error={null} canEdit menuCount={2} onReload={() => {}} onOpenStaff={() => {}} />)
    await screen.findByTitle('定番')
    if (filter === 'folder') fireEvent.click(screen.getByTitle('定番'))
    else fireEvent.change(screen.getByRole('searchbox', { name: 'メニュー名で探す' }), { target: { value: '定番' } })
    expect(await screen.findByText('表示中 1 件 / 全 2 件')).toBeTruthy()
    expect(screen.getByText(/絞り込みを外すと並べ替えられます/)).toBeTruthy()
    expect(screen.queryByText(/つまみで並べ替えます/)).toBeNull()
    fireEvent.click(screen.getByTitle('すべて'))
    fireEvent.change(screen.getByRole('searchbox', { name: 'メニュー名で探す' }), { target: { value: '' } })
    expect(await screen.findByText('2 件・出しているもの 2')).toBeTruthy()
    expect(screen.getByText(/つまみで並べ替えます/)).toBeTruthy()
  })
  it('ページ送りの範囲と、絞り込み後の件数と全件数を区別する', async () => {
    const many = Array.from({ length: 25 }, (_, index) => ({ ...menus[0], id: `menu-${index}`, name: `見本メニュー${index + 1}`, sort_order: index, folder_id: null }))
    render(<MenusTabV8 accountId="a" menus={many} status="ready" error={null} canEdit menuCount={25} onReload={() => {}} onOpenStaff={() => {}} />)
    await screen.findByTitle('定番')
    const table = screen.getByRole('table', { name: '予約メニュー' })
    expect(screen.getByText(/25件中 1〜6件/)).toBeTruthy()
    expect(within(table).getAllByRole('row')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
    expect(await screen.findByText(/25件中 7〜12件/)).toBeTruthy()
    expect(within(table).getAllByRole('row')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: '5ページ目へ' }))
    expect(await screen.findByText(/25件中 25〜25件/)).toBeTruthy()
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    fireEvent.change(screen.getByRole('searchbox', { name: 'メニュー名で探す' }), { target: { value: '見本メニュー25' } })
    expect(await screen.findByText('表示中 1 件 / 全 25 件')).toBeTruthy()
    expect(screen.getByText(/1件中 1〜1件/)).toBeTruthy()
    expect(within(table).getAllByRole('row')).toHaveLength(2)
  })
  it('閲覧のみでも広い列と畳んだ欄のフォルダ操作を残し、理由を示して書き込みを拒む', async () => {
    verifiedStaffRole('viewer')
    render(<MenusTabV8 accountId="a" menus={menus} status="ready" error={null} canEdit={false} menuCount={2} onReload={() => {}} onOpenStaff={() => {}} />)
    fireEvent.click(await screen.findByTitle('定番'))
    const actions = screen.getAllByRole('button', { name: 'フォルダ「定番」の操作' })
    expect(actions).toHaveLength(2)
    for (const action of actions) await expectLockedFolderMenu(action)
    await expectPermissionLocked(screen.getByRole('button', { name: 'フォルダを追加' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
  it.each([true, false])('作る操作をフォルダ列と折り畳み欄へ置き、編集可否を保つ（%s）', async canEdit => {
    verifiedStaffRole(canEdit ? 'owner' : 'viewer')
    render(<MenusTabV8 accountId="a" menus={menus} status="ready" error={null} canEdit={canEdit} menuCount={2} onReload={() => {}} onOpenStaff={() => {}} />)
    await screen.findByTitle('定番')
    const actions = screen.getAllByRole(canEdit ? 'link' : 'button', { name: '予約メニューを作る' })
    expect(actions).toHaveLength(2)
    expect(actions.some(action => action.closest('[data-template-region="folders"]'))).toBe(true)
    expect(actions.some(action => action.closest('[data-toolbar-leading]'))).toBe(true)
    for (const action of actions) {
      expect(action.getAttribute('href')).toBe(canEdit ? '/booking/menus/new' : null)
      expect(action.getAttribute('aria-disabled')).toBe(canEdit ? null : 'true')
    }
  })
  it('単一選択のフォルダで絞り、選択・選び直しができる', async () => {
    const onChange = vi.fn()
    const options = menus.map(menu => ({ ...entityOptionMetadata(menu), value: menu.id, label: menu.name }))
    render(<EntitySelect kind="booking_menu" aria-label="予約メニュー" value="" onChange={onChange} options={options} />)
    fireEvent.click(screen.getByRole('button', { name: '予約メニュー' }))
    fireEvent.click(await screen.findByRole('button', { name: /定番/ }))
    expect(screen.queryByRole('radio', { name: /未分類のメニュー/ })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /定番メニュー/ }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    expect(onChange).toHaveBeenLastCalledWith('standard')
    fireEvent.click(screen.getByRole('button', { name: '予約メニュー' }))
    fireEvent.click(await screen.findByRole('button', { name: /未分類/ }))
    fireEvent.click(screen.getByRole('radio', { name: /未分類のメニュー/ }))
    fireEvent.click(screen.getByRole('button', { name: '選択する' }))
    expect(onChange).toHaveBeenLastCalledWith('other')
    expect(network.folders).toHaveBeenCalledWith('booking_menu', 'a')
  })
  it('追加メニューはフォルダで絞れ、選択のキャンセルでは保存しない', async () => {
    render(<Addons />)
    fireEvent.click(screen.getByRole('button', { name: /追加メニュー：選択する/ }))
    fireEvent.click(await screen.findByRole('button', { name: /定番/ }))
    expect(screen.queryByRole('checkbox', { name: /未分類のメニュー/ })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: /定番メニュー/ }))
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.getByRole('status').textContent).toBe('')
    fireEvent.click(screen.getByRole('button', { name: /追加メニュー：選択する/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /定番メニュー/ }))
    fireEvent.click(screen.getByRole('button', { name: /^選択する/ }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('standard'))
  })
  it('閲覧のみへ変わったら追加メニューの選択窓を閉じる', async () => {
    const view = render(<Addons />)
    fireEvent.click(screen.getByRole('button', { name: /追加メニュー：選択する/ }))
    await screen.findByRole('button', { name: /定番/ })
    view.rerender(<Addons readOnly />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: /追加メニュー：/ })).toBeNull()
  })
  it('一覧のフォルダ絞り込み中は並び替えを止め、未分類を残す', async () => {
    render(<MenusTabV8 accountId="a" menus={menus} status="ready" error={null} canEdit menuCount={2} onReload={() => {}} onOpenStaff={() => {}} />)
    fireEvent.click(await screen.findByTitle('定番'))
    await waitFor(() => expect(screen.queryByRole('button', { name: '未分類のメニュー' })).toBeNull())
    expect(screen.getByRole('button', { name: '定番メニュー' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /並び替える（ドラッグ/ })).toBeNull()
    fireEvent.click(screen.getByTitle('未分類'))
    expect(await screen.findByRole('button', { name: '未分類のメニュー' })).toBeTruthy()
  })
})

// APIの個別モックに加え、予期しない直接通信も権限の試験で監視する。
let directFetchSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => { directFetchSpy = vi.spyOn(globalThis, 'fetch') })
afterEach(() => { directFetchSpy.mockRestore() })
