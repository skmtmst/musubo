// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fx = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://worker.test'
  return {
    search: '',
    listMenuVersions: vi.fn(),
    revertMenuVersion: vi.fn(),
    patchMenu: vi.fn(),
    updateStaff: vi.fn(),
    getSwitches: vi.fn(),
    saveSwitches: vi.fn(),
    getStaffUrl: vi.fn(),
  }
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/booking/menus',
  useSearchParams: () => new URLSearchParams(fx.search),
}))
vi.mock('@/components/shared/list-navigation', async (original) => ({
  ...(await original<typeof import('@/components/shared/list-navigation')>()),
  useListNavigationRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/lib/staff-role', async (original) => ({
  ...(await original<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/components/shared/toast', () => ({ notifyToast: vi.fn(), notifySaved: vi.fn() }))
vi.mock('@/components/shared/managed-folder-panel', () => ({
  default: () => null,
  managedFolderNavRows: () => [],
  folderDotFor: () => null,
  useManagedFolders: () => ({ folders: [], loaded: true, error: null, reload: vi.fn() }),
}))
vi.mock('@/components/shared/detail-panel', () => ({
  useDetailPanelUrl: (param: string) => [new URLSearchParams(fx.search).get(param), vi.fn()],
}))
vi.mock('@/v8/booking-payments/public/assignment/index', () => ({
  AssignmentConflict: () => null,
  AssignmentRowDialog: () => null,
  AssignmentSection: () => null,
  PRIORITY: { normal: { label: 'ふつう', tone: 'neutral' } },
  useAssignment: () => ({
    dirty: false,
    saving: false,
    status: 'ready',
    resources: {},
    save: vi.fn(),
    reset: vi.fn(),
    setResource: vi.fn(),
  }),
}))
vi.mock('./setup-guide', () => ({ default: () => null }))
vi.mock('./channels-tab', () => ({ default: () => null }))
vi.mock('@/v8/booking-passes/index', () => ({ PassesTabV8: () => null }))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    bookingApi: {
      ...actual.bookingApi,
      listMenuVersions: (...args: unknown[]) => fx.listMenuVersions(...args),
      revertMenuVersion: (...args: unknown[]) => fx.revertMenuVersion(...args),
      patchMenu: (...args: unknown[]) => fx.patchMenu(...args),
      updateStaff: (...args: unknown[]) => fx.updateStaff(...args),
    },
  }
})
vi.mock('@/lib/api/helpers/gap1', async (original) => {
  const actual = await original<typeof import('@/lib/api/helpers/gap1')>()
  return {
    ...actual,
    bookingCalendarApi: {
      ...actual.bookingCalendarApi,
      getSwitches: (...args: unknown[]) => fx.getSwitches(...args),
      saveSwitches: (...args: unknown[]) => fx.saveSwitches(...args),
      getStaffUrl: (...args: unknown[]) => fx.getStaffUrl(...args),
    },
  }
})

import BookingSettingsView from './settings-view'
import MenuSettingsPage from './menu-settings-page'
import { menuSettingsModel } from './menu-settings.fixture'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleMenu = {
  id: 'menu-1',
  name: 'カットコース',
  duration_minutes: 60,
  base_price: 5000,
  is_active: 1,
  sort_order: 1,
  version: 2,
  assigned_staff: [{ id: 'st-1', display_name: '佐藤' }],
}

const sampleStaff = {
  id: 'st-1',
  name: '佐藤花子',
  display_name: '佐藤花子',
  role: 'スタイリスト',
  is_active: 1,
  is_designation_optional: 1,
  staff_member_id: null,
}

function makeViewProps(overrides: Record<string, unknown> = {}) {
  return {
    accountId: 'acc-1',
    tab: 'menus',
    previewUrl: null,
    tabNode: 'owaS3',
    canEditMenus: true,
    canEditSettings: true,
    tabReadOnly: false,
    menus: [sampleMenu],
    menusStatus: 'ready',
    menusError: null,
    settings: null,
    settingsStatus: 'ready',
    settingsError: null,
    staff: [sampleStaff],
    staffStatus: 'ready',
    staffError: null,
    staffMatrices: { 'st-1': [] },
    staffExtras: { 'st-1': { work: null, calendar: 'connected' } },
    members: [],
    resources: [],
    resourcesStatus: 'ready',
    resourcesError: null,
    closedBookingCount: 0,
    storeExceptions: [],
    tabEdit: null,
    hasChanges: false,
    registerTabEdit: () => () => {},
    switchTarget: null,
    setSwitchTarget: () => {},
    requestTab: () => {},
    confirmSwitch: () => {},
    reloadCore: () => {},
    saveSettings: () => {},
    saveResource: () => {},
    createResource: () => {},
    deleteResource: () => {},
    retryResources: () => {},
    closedWeekdays: [],
    phone: null,
    ...overrides,
  } as unknown as Parameters<typeof BookingSettingsView>[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  fx.search = ''
  fx.listMenuVersions.mockResolvedValue({
    versions: [
      { version_number: 2, title: '第2版', status: 'in_use', summary: '現行', author: '店長', at: '2026-10-02T00:00:00Z', lines: ['金額: 5000'] },
      { version_number: 1, title: '第1版', status: 'past', summary: '初回', author: '店長', at: '2026-10-01T00:00:00Z', lines: ['金額: 4500'] },
    ],
  })
  fx.getSwitches.mockResolvedValue({
    success: true,
    data: { connected: true, readEnabled: false, writeEnabled: false, version: 1 },
  })
  fx.getStaffUrl.mockResolvedValue({
    success: true,
    data: { url: '', version: 1 },
  })
})

afterEach(() => {
  cleanup()
})

describe('予約設定の親コンポーネント（BookingSettingsView / MenuSettingsPage）境界をまたぐロック保持', () => {
  it('BookingSettingsView のメニュータブで版復元の通信中にタブ切替・読込状態を経て戻し、版の履歴を開き直しても revertMenuVersion を2回呼ばない', async () => {
    const holdRevert = deferred<{ version: number }>()
    fx.revertMenuVersion.mockReturnValue(holdRevert.promise)

    const view = render(<BookingSettingsView {...makeViewProps({ tab: 'menus' })} />)
    fireEvent.click(await screen.findByRole('button', { name: '「カットコース」のそのほかの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '版の履歴' }))
    fireEvent.click(await screen.findByText('第1版'))
    fireEvent.click(screen.getByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(await screen.findByRole('button', { name: '新しい版を作る' }))
    await waitFor(() => expect(fx.revertMenuVersion).toHaveBeenCalledTimes(1))

    // 別タブ（担当スタッフ）および menusStatus='loading' を経て MenusTabV8 / MenuVersionHistory をアンマウント
    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'staff', menusStatus: 'loading' })} />)
    expect(screen.queryByRole('button', { name: '新しい版を作る' })).toBeNull()

    // メニュータブへ戻して版の履歴を開き直し、再度復元を実行しても通信中は二重送信しない
    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'menus', menusStatus: 'ready' })} />)
    fireEvent.click(await screen.findByRole('button', { name: '「カットコース」のそのほかの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '版の履歴' }))
    fireEvent.click(await screen.findByText('第1版'))
    fireEvent.click(screen.getByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(await screen.findByRole('button', { name: '新しい版を作る' }))
    expect(fx.revertMenuVersion).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdRevert.resolve({ version: 3 })
      await Promise.resolve()
    })
  })

  it('MenuSettingsPage でも版復元の通信中に accountId 未選択を挟んで再マウントされても revertMenuVersion を2回呼ばない', async () => {
    const holdRevert = deferred<{ version: number }>()
    fx.revertMenuVersion.mockReturnValue(holdRevert.promise)
    const baseProps = {
      ...menuSettingsModel(true),
      accountId: 'acc-1',
      menus: [sampleMenu] as unknown as Parameters<typeof MenuSettingsPage>[0]['menus'],
    }

    const view = render(<MenuSettingsPage {...baseProps} />)
    fireEvent.click(await screen.findByRole('button', { name: '「カットコース」のそのほかの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '版の履歴' }))
    fireEvent.click(await screen.findByText('第1版'))
    fireEvent.click(screen.getByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(await screen.findByRole('button', { name: '新しい版を作る' }))
    await waitFor(() => expect(fx.revertMenuVersion).toHaveBeenCalledTimes(1))

    view.rerender(<MenuSettingsPage {...baseProps} accountId={null} />)
    view.rerender(<MenuSettingsPage {...baseProps} accountId="acc-1" />)
    fireEvent.click(await screen.findByRole('button', { name: '「カットコース」のそのほかの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '版の履歴' }))
    fireEvent.click(await screen.findByText('第1版'))
    fireEvent.click(screen.getByRole('button', { name: 'この版に戻す' }))
    fireEvent.click(await screen.findByRole('button', { name: '新しい版を作る' }))
    expect(fx.revertMenuVersion).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdRevert.resolve({ version: 3 })
      await Promise.resolve()
    })
  })

  it('BookingSettingsView の担当スタッフタブで StaffCalendarPanel のカレンダー設定保存中にタブ切替・読込早期 return をまたいでも saveSwitches を2回呼ばない', async () => {
    fx.search = 'tab=staff&staff=st-1'
    const holdSave = deferred<{ success: boolean; data: { connected: boolean; readEnabled: boolean; writeEnabled: boolean; version: number } }>()
    fx.saveSwitches.mockReturnValue(holdSave.promise)

    const view = render(<BookingSettingsView {...makeViewProps({ tab: 'staff' })} />)
    const readToggle = await screen.findByRole('switch', { name: 'Google カレンダーの読み込み' })
    fireEvent.click(readToggle)
    await waitFor(() => expect(fx.saveSwitches).toHaveBeenCalledTimes(1))

    // staffStatus='loading'（StaffTabV8 の早期 return）および tab='menus' で StaffCalendarPanel をアンマウント
    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'staff', staffStatus: 'loading' })} />)
    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'menus' })} />)
    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'staff', staffStatus: 'ready' })} />)

    const readToggleAfter = await screen.findByRole('switch', { name: 'Google カレンダーの読み込み' })
    fireEvent.click(readToggleAfter)
    expect(fx.saveSwitches).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdSave.resolve({ success: true, data: { connected: true, readEnabled: true, writeEnabled: false, version: 2 } })
      await Promise.resolve()
    })
  })

  it('BookingSettingsView のメニュータブでメニュー停止（toggleVisibility）の通信中に別タブへ切り替えて戻し、再度押しても patchMenu を2回呼ばない', async () => {
    const holdPatch = deferred<{ menu: typeof sampleMenu }>()
    fx.patchMenu.mockReturnValue(holdPatch.promise)

    const view = render(<BookingSettingsView {...makeViewProps({ tab: 'menus' })} />)
    fireEvent.click(await screen.findByRole('button', { name: '「カットコース」のそのほかの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    await waitFor(() => expect(fx.patchMenu).toHaveBeenCalledTimes(1))

    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'staff' })} />)
    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'menus' })} />)

    fireEvent.click(await screen.findByRole('button', { name: '「カットコース」のそのほかの操作' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    expect(fx.patchMenu).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdPatch.resolve({ menu: { ...sampleMenu, is_active: 0 } })
      await Promise.resolve()
    })
  })

  it('BookingSettingsView の担当スタッフタブでスタッフ停止（setActive）の通信中に別タブへ切り替えて戻し、再度停止しても updateStaff を2回呼ばない', async () => {
    const holdUpdateStaff = deferred<{ staff: typeof sampleStaff }>()
    fx.updateStaff.mockReturnValue(holdUpdateStaff.promise)

    const view = render(<BookingSettingsView {...makeViewProps({ tab: 'staff' })} />)
    fireEvent.click(await screen.findByRole('button', { name: /佐藤花子.*操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    const dialog1 = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog1).getByRole('button', { name: '止める' }))
    await waitFor(() => expect(fx.updateStaff).toHaveBeenCalledTimes(1))

    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'menus' })} />)
    view.rerender(<BookingSettingsView {...makeViewProps({ tab: 'staff' })} />)

    fireEvent.click(await screen.findByRole('button', { name: /佐藤花子.*操作/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    const dialog2 = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog2).getByRole('button', { name: '止める' }))
    expect(fx.updateStaff).toHaveBeenCalledTimes(1)

    await act(async () => {
      holdUpdateStaff.resolve({ staff: { ...sampleStaff, is_active: 0 } })
      await Promise.resolve()
    })
  })
})
