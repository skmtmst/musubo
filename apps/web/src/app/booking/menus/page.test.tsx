// @vitest-environment happy-dom
/*
 * E-03 #657: 予約メニュー一覧の編集窓「予約申込時に自動付与するタグ」を、
 * 実物の React で描いて操作する。
 *
 * ソース文字列の検査では次が固定できない。ここでは happy-dom へ実物の画面を
 * マウントし、一覧の取得を実物の Promise で返してから編集窓を開いて確かめる。
 *
 *   - 候補に出るのが「いま選んでいるアカウントの有効なタグ」だけであること
 *     (別アカウント・整理済み(archived)は出ない)
 *   - 設定済みのタグが整理済み・別アカウントになっていたら、黙って「なし」へ
 *     倒さず、使えないことを出して選び直させること
 *   - 選び直した値が保存 request に載ること
 */
import React from 'react'
import { rememberStaffIdentity, forgetStaffIdentity } from '@/lib/staff-identity-state'
import type { StaffMember } from '@line-crm/shared'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import ToastHost, { clearToastsForTest } from '@/components/shared/toast'

const localStorageValues = new Map<string, string>()
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => localStorageValues.get(key) ?? null,
    setItem: (key: string, value: string) => { localStorageValues.set(key, String(value)) },
    removeItem: (key: string) => { localStorageValues.delete(key) },
    clear: () => { localStorageValues.clear() },
  },
})

const fixture = vi.hoisted(() => ({
  selectedAccountId: 'account-a' as string | null,
  activeTab: 'menus',
  editId: null as string | null,
  push: vi.fn(),
  tagsList: null as null | (() => Promise<unknown>),
  foldersList: null as null | ((...args: unknown[]) => Promise<unknown>),
  updateMenu: null as null | ((...args: unknown[]) => Promise<unknown>),
  listMenus: null as null | ((...args: unknown[]) => Promise<unknown>),
  getSettings: null as null | ((...args: unknown[]) => Promise<unknown>),
  saveSettings: null as null | ((...args: unknown[]) => Promise<unknown>),
  listResources: null as null | ((...args: unknown[]) => Promise<unknown>),
  saveMenuResources: null as null | ((...args: unknown[]) => Promise<unknown>),
  patchMenu: null as null | ((...args: unknown[]) => Promise<unknown>),
}))

/**
 * account 切替を「実物の React 再レンダー」として起こす口。
 * context を差し替えるのではなく、購読している state を動かすので、
 * 切替後の useEffect（選択の初期化）も本番と同じ順で走る。
 */
const accountSetters = new Set<(id: string | null) => void>()
function useControllableAccount(): string | null {
  const [id, setId] = React.useState(fixture.selectedAccountId)
  React.useEffect(() => {
    accountSetters.add(setId)
    return () => { accountSetters.delete(setId) }
  }, [])
  return id
}
function switchAccount(id: string | null): void {
  fixture.selectedAccountId = id
  act(() => { accountSetters.forEach((setId) => setId(id)) })
}

vi.mock('next/navigation', async () => ({ ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useRouter: () => ({ push: fixture.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(fixture.editId ? `menu=${fixture.editId}` : `tab=${fixture.activeTab}`),
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: useControllableAccount() }),
}))

vi.mock('@/components/layout/merged-tabs', () => ({
  default: () => <nav aria-label="予約設定のタブ" />,
  useMergedTab: () => fixture.activeTab,
}))

vi.mock('@/app/booking/staff/page', () => ({
  default: () => <section>担当スタッフ</section>,
}))

/*
 * 共通の Select は listbox の部品で、その操作は部品自身の試験が持つ。
 * ここで見たいのは選んだ後のメニューの判断なので、素の <select> に置き換える。
 */
vi.mock('@/components/shared/select', () => ({
  default: ({ 'aria-label': label, value, onChange, options }: {
    'aria-label'?: string
    value: string
    onChange: (value: string) => void
    options: Array<{ value: string; label: string }>
  }) => React.createElement(
    'select',
    { 'aria-label': label, value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) },
    options.map((option) => React.createElement('option', { key: option.value, value: option.value }, option.label)),
  ),
}))

vi.mock('@/components/shell/page-chrome', async () => (await import('@/test-utils/page-chrome-mock')).pageChromeMock())

vi.mock('@/lib/api/booking-notice-templates', () => ({
  bookingNoticeApi: {
    get: async () => ({ success: true, data: { version: 0, templates: {}, unavailable: [], names: {}, defaultPreviews: {} } }),
    candidates: async () => ({ success: true, data: { templates: [], folders: [] } }),
  },
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  class ApiError extends Error {
    status: number
    code: string | undefined
    constructor(status: number, message?: string, code?: string) {
      super(message || `API error: ${status}`)
      this.name = 'ApiError'
      this.status = status
      this.code = code
    }
  }
  return {
    ...actual,
    ApiError,
    api: {
      folders: { list: (...args: unknown[]) => fixture.foldersList!(...args) },
      mileage: { rules: async () => ({ success: true, data: [] }) },
      staff: { me: async () => ({ success: true, data: { role: window.localStorage.getItem('lh_staff_role') ?? 'owner', permissionKeys: [] } }) },
      tags: { list: (...args: unknown[]) => fixture.tagsList!(...(args as [])) },
    },
    bookingApi: {
      listStaff: async () => ({ staff: [{ id: 'staff-a', display_name: '担当A', is_active: 1 }] }),
      listStaffMenusBulk: async () => ({ staff: [{ staff_id: 'staff-a', matrix: ['menu-1', 'menu-2'].map((menu_id) => ({ menu_id, is_offered: 1 })) }] }),
      listMenuVersions: async () => ({ versions: [] }),
      putStaffMenus: async () => ({ ok: true }),
      getStaffMenus: async () => ({ matrix: [] }),
      getAvailabilityRules: async () => ({ rules: [] }),
      getGoogleCalendar: async () => ({ connected: false }),
      listRequests: async () => ({ items: [], total: 0 }),
      updateMenu: (...args: unknown[]) => fixture.updateMenu!(...args),
      listMenus: (...args: unknown[]) => fixture.listMenus!(...args),
      patchMenu: (...args: unknown[]) => fixture.patchMenu!(...args),
      getSettings: (...args: unknown[]) => fixture.getSettings!(...args),
      saveSettings: (...args: unknown[]) => fixture.saveSettings!(...args),
      listResources: (...args: unknown[]) => fixture.listResources!(...args),
      saveMenuResources: (...args: unknown[]) => fixture.saveMenuResources!(...args),
    },
  }
})

import MenusPage from './page'
import MenusEditor from '@/v8/booking-menus/menu-form'
import { ApiError } from '@/lib/api'

/** 同アカウントの有効タグ／同アカウントの整理済み／別アカウントの有効タグ。 */
const TAGS = [
  { id: 'tag-active', name: '予約中', color: '#111111', createdAt: '2026-09-01T00:00:00Z', lineAccountId: 'account-a', status: 'active' },
  { id: 'tag-active-2', name: '常連さん', color: '#444444', createdAt: '2026-09-01T00:00:00Z', lineAccountId: 'account-a', status: 'active' },
  { id: 'tag-archived', name: '旧キャンペーン', color: '#222222', createdAt: '2026-09-01T00:00:00Z', lineAccountId: 'account-a', status: 'archived' },
  { id: 'tag-other-account', name: 'B店のタグ', color: '#333333', createdAt: '2026-09-01T00:00:00Z', lineAccountId: 'account-b', status: 'active' },
  { id: 'tag-b-only', name: 'B店だけの分類', color: '#555555', createdAt: '2026-09-01T00:00:00Z', lineAccountId: 'account-b', status: 'active' },
]

const SETTINGS = {
  id: null,
  lineAccountId: 'account-a',
  organizationName: '本店',
  version: 0,
  timeZone: 'Asia/Tokyo',
  bookingWindowDays: 60,
  cutoffMinutesBefore: 1440,
  cancelDeadlineMinutesBefore: 1440,
  maxActiveBookingsPerFriend: 1,
  approvalMode: 'automatic',
  holdMinutes: 15,
  slotGranularityMinutes: 15,
  menuCount: 0,
  activeMenuCount: 0,
  inactiveMenuCount: 0,
  businessHours: [],
  exceptions: [],
  updatedAt: '2026-09-01T00:00:00+09:00',
}

/** 選べる中身。プルダウンの option をそのまま読む。 */
function optionLabels(select: HTMLSelectElement): string[] {
  return [...select.querySelectorAll('option')].map((option) => option.textContent ?? '')
}

beforeEach(() => {
  forgetStaffIdentity(); rememberStaffIdentity({ role: 'owner' } as StaffMember)
  fixture.editId = null
  fixture.push.mockReset()
  window.localStorage.setItem('lh_staff_role', 'owner')
  clearToastsForTest()
  window.history.replaceState(null, '', '/booking/menus')
  window.dispatchEvent(new PopStateEvent('popstate'))
  fixture.selectedAccountId = 'account-a'
  fixture.activeTab = 'menus'
  fixture.tagsList = async () => ({ success: true, data: TAGS })
  fixture.foldersList = vi.fn(async () => ({ success: true, data: [] }))
  fixture.updateMenu = vi.fn(async () => ({ version: 4 }))
  fixture.patchMenu = vi.fn(async () => ({ ok: true }))
  fixture.listMenus = vi.fn(async () => ({ menus: [] }))
  fixture.getSettings = vi.fn(async () => ({ success: true, data: SETTINGS }))
  fixture.saveSettings = vi.fn(async (_accountId, body: Record<string, unknown>) => ({
    success: true,
    data: { ...SETTINGS, ...body, id: 'settings-a', version: 1 },
  }))
  fixture.listResources = vi.fn(async () => ({ data: { resources: [
    { id: 'room-a', name: '個室A', type: 'room', capacity: 3, isActive: true, version: 1 },
    { id: 'seat-a', name: '席A', type: 'seat', capacity: 2, isActive: true, version: 1 },
  ] } }))
  fixture.saveMenuResources = vi.fn(async (_accountId, _menuId, body: { expectedVersion: number; resources: unknown[] }) => ({
    success: true, data: { id: 'menu-1', version: body.expectedVersion + 1, resources: body.resources },
  }))
})

afterEach(() => {
  cleanup()
  accountSetters.clear()
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('R305 V8編集ページの離脱確認（フォーカス・Esc・入力保持）', () => {
  function menu() {
    return {
      id: 'menu-1',
      name: 'カット',
      category_label: null,
      description: null,
      duration_minutes: 60,
      buffer_after_minutes: 0,
      base_price: 8000,
      price_mode: 'fixed',
      sort_order: 0,
      is_active: 1,
      auto_tag_id: null as string | null,
      concurrent_capacity: 1,
      booking_window_days: null,
      cutoff_hours_before: null,
      cancel_deadline_hours_before: null,
      intake_question: null,
      assigned_staff: [{ id: 'staff-a', display_name: '担当A' }],
      assigned_resources: [],
      version: 1,
    }
  }

  async function openEditor() {
    fixture.listMenus = vi.fn(async () => ({ menus: [menu()] }))
    fixture.editId = 'menu-1'
    render(<><MenusEditor /><ToastHost /></>)
    await screen.findByText('予約メニューを直す')
  }

  async function openLeaveDialog() {
    await openEditor()
    fireEvent.change(screen.getByRole('textbox', { name: 'メニュー名' }), { target: { value: 'カラー' } })
    const cancel = screen.getByRole('button', { name: 'キャンセル' })
    cancel.focus()
    fireEvent.click(cancel)
    return await screen.findByRole('dialog', { name: '保存していない変更があります' })
  }
  test('離脱確認は共通Dialogのrole・aria-modalと見出しの結び付けを持つ', async () => {
    const dialog = await openLeaveDialog()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
  })
  test('変えていなければ確認なしで一覧へ戻る', async () => {
    await openEditor()
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fixture.push).toHaveBeenCalledWith('/booking/menus')
  })
  test('離脱確認をEscapeで閉じても入力を残し、一覧へ移らない', async () => {
    await openLeaveDialog()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((screen.getByRole('textbox', { name: 'メニュー名' }) as HTMLInputElement).value).toBe('カラー')
    expect(fixture.push).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }))
  })
  test('編集を続けると入力を残し、保存せずに移ると一覧へ戻る', async () => {
    await openLeaveDialog()
    fireEvent.click(screen.getByRole('button', { name: '編集を続ける' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect((screen.getByRole('textbox', { name: 'メニュー名' }) as HTMLInputElement).value).toBe('カラー')
    fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '保存せずに移る' }))
    expect(fixture.push).toHaveBeenCalledWith('/booking/menus')
  })
  test('Tabは離脱確認の中で循環する（最後→先頭・先頭→最後）', async () => {
    const dialog = await openLeaveDialog()
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button:not([disabled])')]
    const first = buttons[0], last = buttons.at(-1)!
    last.focus(); fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
    first.focus(); fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })
})

describe('R311 受付・キャンセル期限の空欄は0にしない', () => {
  async function renderRules() {
    fixture.activeTab = 'rules'
    // 既存行あり（保存ボタンは「変更を保存」）にする。
    fixture.getSettings = vi.fn(async () => ({ success: true, data: { ...SETTINGS, id: 'settings-a', version: 3 } }))
    render(<><MenusPage /><ToastHost /></>)
    await screen.findByRole('combobox', { name: '受付の締め切り' })
    expect(screen.getByRole('combobox', { name: '受付の締め切り' }).closest('[data-template-region="content"]')?.closest('[data-page-template="create"]')).toBeTruthy()
  }

  test('欄を消しても0にならず、空欄のまま保存できない', async () => {
    await renderRules()
    const cutoff = screen.getByRole('combobox', { name: '受付の締め切り' }) as HTMLInputElement
    // 読み込み直後の初期値の反映が落ち着いてから触る。DOMに出た直後は
    // 描画の反映が遅れていることがあり、そのまま欄を消すと初期化の
    // 反映と競合して揺れる（R311の安定化。空欄を0にしない意図は変えない）。
    await waitFor(() => expect(cutoff.value).toBe('1440'))
    fireEvent.change(cutoff, { target: { value: '' } })

    // 空欄を維持し、0へ自動で変わらない。
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })

    expect((await screen.findByRole('alert')).textContent).toContain('空欄のまま保存できません')
    expect(fixture.saveSettings).not.toHaveBeenCalled()
  })

  test('明示した0だけ直前まで可能として送る', async () => {
    await renderRules()
    const cutoff = screen.getByRole('combobox', { name: '受付の締め切り' }) as HTMLInputElement
    fireEvent.change(cutoff, { target: { value: '0' } })
    expect(cutoff.value).toBe('0')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })

    await waitFor(() => { expect(fixture.saveSettings).toHaveBeenCalled() })
    expect(fixture.saveSettings).toHaveBeenCalledWith('account-a', expect.objectContaining({
      cutoffMinutesBefore: 0,
    }))
  })

  test('消したあと入れ直せばその値で保存できる', async () => {
    await renderRules()
    const cancel = screen.getByRole('combobox', { name: 'キャンセルの期限' }) as HTMLInputElement
    fireEvent.change(cancel, { target: { value: '' } })
    fireEvent.change(cancel, { target: { value: '60' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })

    await waitFor(() => { expect(fixture.saveSettings).toHaveBeenCalled() })
    expect(fixture.saveSettings).toHaveBeenCalledWith('account-a', expect.objectContaining({
      cancelDeadlineMinutesBefore: 60,
    }))
  })
})

async function openExtras() {
  fireEvent.click((await screen.findByText(/^ほかの設定/)).closest('summary')!)
}

describe('店舗共通の予約ルール', () => {
  test('行が無い店舗の既定値を編集し、version=0で初回保存する', async () => {
    fixture.activeTab = 'rules'
    render(<><MenusPage /><ToastHost /></>)

    const windowDays = await screen.findByRole('combobox', { name: '先の予約が取れる範囲' })
    expect((windowDays as HTMLInputElement).value).toBe('60')
    fireEvent.change(windowDays, { target: { value: '90' } })
    fireEvent.click(screen.getByRole('switch', { name: 'お店が承認してから確定する' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ルールを作る' }))
    })

    await waitFor(() => { expect(fixture.saveSettings).toHaveBeenCalled() })
    expect(fixture.saveSettings).toHaveBeenCalledWith('account-a', expect.objectContaining({
      expectedVersion: 0,
      bookingWindowDays: 90,
      approvalMode: 'manual',
      slotGranularityMinutes: 15,
    }))
    expect((await screen.findByRole('status', { name: '知らせ' })).textContent).toContain('予約のルールを保存しました。')
  })

  test('版競合は自動上書きせず、最新内容の読み直しを案内する', async () => {
    fixture.activeTab = 'rules'
    fixture.getSettings = vi.fn(async () => ({ success: true, data: { ...SETTINGS, id: 'settings-a', version: 3 } }))
    fixture.saveSettings = vi.fn(async () => {
      throw new ApiError(409, 'version_conflict', 'version_conflict')
    })
    render(<><MenusPage /><ToastHost /></>)

    fireEvent.change(await screen.findByRole('combobox', { name: 'キャンセルの期限' }), { target: { value: '60' } })
    await screen.findByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })

    expect((await screen.findByRole('alert')).textContent).toContain('ほかの担当者が先に保存しました。')
    expect(screen.getByRole('button', { name: '最新の内容を読み直す' })).toBeTruthy()
  })

  test('既存行は読み込んだversionを付けて更新する', async () => {
    fixture.activeTab = 'rules'
    fixture.getSettings = vi.fn(async () => ({ success: true, data: { ...SETTINGS, id: 'settings-a', version: 3 } }))
    fixture.saveSettings = vi.fn(async (_accountId, body: Record<string, unknown>) => ({
      success: true,
      data: { ...SETTINGS, ...body, id: 'settings-a', version: 4 },
    }))
    render(<><MenusPage /><ToastHost /></>)

    await openExtras()
    const holdMinutes = await screen.findByRole('spinbutton', { name: '仮押さえの保持時間' })
    fireEvent.change(holdMinutes, { target: { value: '30' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })

    await waitFor(() => { expect(fixture.saveSettings).toHaveBeenCalled() })
    expect(fixture.saveSettings).toHaveBeenCalledWith('account-a', expect.objectContaining({
      expectedVersion: 3,
      holdMinutes: 30,
    }))
    expect((await screen.findByRole('status', { name: '知らせ' })).textContent).toContain('予約のルールを保存しました。')
  })

  test('分・時間の入力の横に読み替えが出る（Issue #710）', async () => {
    fixture.activeTab = 'rules'
    fixture.getSettings = vi.fn(async () => ({ success: true, data: {
      ...SETTINGS, holdMinutes: 1440, reminderHoursBefore: 72,
    } }))
    render(<><MenusPage /><ToastHost /></>)

    await screen.findByRole('combobox', { name: '受付の締め切り' })
    // 受付の締め切り・キャンセルの期限（どちらも1440分）
    expect((screen.getByRole('combobox', { name: '受付の締め切り' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('24 時間前まで')
    expect((screen.getByRole('combobox', { name: 'キャンセルの期限' }) as HTMLSelectElement).selectedOptions[0].textContent).toBe('24 時間前まで')
    await openExtras()
    // 仮押さえの保持時間（1440分は長さなので「前」を付けない）
    expect(screen.getByText('＝1日')).toBeTruthy()
    // 当日のお知らせ（72時間前は3日前）
    expect(screen.getByText('＝3日前')).toBeTruthy()
  })

  test('IANAに無いタイムゾーンには綴り確認の注意が出る（Issue #710）', async () => {
    fixture.activeTab = 'rules'
    fixture.getSettings = vi.fn(async () => ({ success: true, data: { ...SETTINGS, timeZone: 'Asia/Tokoyo' } }))
    render(<><MenusPage /><ToastHost /></>)

    await screen.findByRole('combobox', { name: '受付の締め切り' })
    expect(screen.getByText(/綴りを確認してください/)).toBeTruthy()
  })

  test('保存待ち中に店舗を切り替えても、旧店舗の応答を新店舗へ反映しない', async () => {
    fixture.activeTab = 'rules'
    fixture.getSettings = vi.fn(async (accountId: string) => ({
      success: true,
      data: accountId === 'account-b'
        ? { ...SETTINGS, id: 'settings-b', lineAccountId: 'account-b', version: 2, bookingWindowDays: 30 }
        : SETTINGS,
    }))
    let resolveOldSave!: (value: unknown) => void
    fixture.saveSettings = vi.fn(() => new Promise((resolve) => { resolveOldSave = resolve }))
    render(<><MenusPage /><ToastHost /></>)

    fireEvent.change(await screen.findByRole('combobox', { name: '先の予約が取れる範囲' }), { target: { value: '90' } })
    await screen.findByRole('button', { name: 'ルールを作る' })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ルールを作る' }))
    })
    switchAccount('account-b')

    const currentWindowDays = await screen.findByRole('combobox', { name: '先の予約が取れる範囲' })
    await waitFor(() => { expect((currentWindowDays as HTMLInputElement).value).toBe('30') })
    await act(async () => {
      resolveOldSave({
        success: true,
        data: { ...SETTINGS, id: 'settings-a', version: 1, bookingWindowDays: 90 },
      })
      await Promise.resolve()
    })

    expect((screen.getByRole('combobox', { name: '先の予約が取れる範囲' }) as HTMLInputElement).value).toBe('30')
    // 知らせの入れ物（role=status）は最初からあるので、どの知らせも空であることで見る
    expect(screen.getAllByRole('status').map((el) => el.textContent).join('')).toBe('')
  })

  test('日時を選ぶ画面の最初の形は2択で選び、保存に載る', async () => {
    fixture.activeTab = 'rules'
    render(<><MenusPage /><ToastHost /></>)
    await screen.findByRole('combobox', { name: '先の予約が取れる範囲' })

    await openExtras()
    // 最初の形だけを選ぶ。
    expect(screen.getByText('日時を選ぶ画面の最初の形')).toBeTruthy()
    const view = screen.getByRole('combobox', { name: '日時を選ぶ画面の最初の形' }) as HTMLSelectElement
    expect(optionLabels(view)).toEqual(['週で見る（日付の横ならび）', 'カレンダー'])

    expect(view.value).toBe('list')
    fireEvent.change(view, { target: { value: 'calendar' } })
    expect(view.value).toBe('calendar')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ルールを作る' }))
    })
    await waitFor(() => { expect(fixture.saveSettings).toHaveBeenCalled() })
    expect(fixture.saveSettings).toHaveBeenCalledWith('account-a', expect.objectContaining({
      liffDateView: 'calendar',
    }))
  })

  test('保存済みがカレンダーならカレンダーが選ばれた状態で開く', async () => {
    fixture.activeTab = 'rules'
    fixture.getSettings = vi.fn(async () => ({ success: true, data: { ...SETTINGS, liffDateView: 'calendar' } }))
    render(<><MenusPage /><ToastHost /></>)
    await screen.findByRole('combobox', { name: '先の予約が取れる範囲' })
    await openExtras()
    expect((screen.getByRole('combobox', { name: '日時を選ぶ画面の最初の形' }) as HTMLSelectElement).value).toBe('calendar')
  })

  test('直前までの説明はV8の締め切りの説明から確認できる', async () => {
    fixture.activeTab = 'rules'
    render(<><MenusPage /><ToastHost /></>)
    fireEvent.click(await screen.findByRole('button', { name: '受付の締め切りの説明' }))
    expect(await screen.findByText(/「直前まで」は開始の直前まで/)).toBeTruthy()
  })
})

describe('既存メニューの編集窓: 版管理と料金モード', () => {
  function menu(overrides: Record<string, unknown> = {}) {
    return {
      id: 'menu-1',
      name: 'カット',
      category_label: null,
      description: null,
      duration_minutes: 60,
      buffer_after_minutes: 0,
      base_price: 8000,
      price_mode: 'fixed',
      sort_order: 0,
      is_active: 1,
      auto_tag_id: null,
      concurrent_capacity: 1,
      booking_window_days: null,
      cutoff_hours_before: null,
      cancel_deadline_hours_before: null,
      intake_question: null,
      assigned_staff: [{ id: 'staff-a', display_name: '担当A' }],
      version: 3,
      ...overrides,
    }
  }

  async function openEditor(target: Record<string, unknown> = {}) {
    fixture.listMenus = vi.fn(async () => ({ menus: [menu(target)] }))
    fixture.editId = 'menu-1'
    render(<><MenusEditor /><ToastHost /></>)
    await screen.findByText('予約メニューを直す')
  }

  function priceModeSelect(): HTMLSelectElement {
    return screen.getByRole('combobox', { name: '料金の形' }) as HTMLSelectElement
  }

  test('保存は読み込んだ version を expectedVersion として送る', async () => {
    await openEditor()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })
    await waitFor(() => { expect(fixture.updateMenu).toHaveBeenCalled() })
    expect(fixture.updateMenu).toHaveBeenCalledWith(
      'account-a',
      'menu-1',
      3,
      expect.objectContaining({ name: 'カット' }),
    )
  })

  test('version が無い一覧では保存せず、読み直してやり直す案内を出す', async () => {
    await openEditor({ version: undefined })
    await waitFor(() => expect(fixture.foldersList).toHaveBeenCalledWith('booking_menu', 'account-a'))
    const callsBefore = (fixture.listMenus as ReturnType<typeof vi.fn>).mock.calls.length
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })
    expect(fixture.updateMenu).not.toHaveBeenCalled()
    expect((await screen.findByRole('alert')).textContent).toContain('まだ保存されていません')
    expect((fixture.listMenus as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(callsBefore)
  })

  test('409 ではモーダルを閉じず、読み直しボタンで一覧更新して窓を閉じる', async () => {
    fixture.updateMenu = vi.fn(async () => { throw new ApiError(409, 'version_conflict', 'version_conflict') })
    await openEditor()
    await waitFor(() => expect(fixture.foldersList).toHaveBeenCalledWith('booking_menu', 'account-a'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /ルールを作る|ルールを保存|変更を保存する/ }))
    })

    // 競合を出しても窓は開いたまま。文言で次の手順を案内する。
    expect((await screen.findByRole('alert')).textContent).toContain('メニュー「カット」を保存しました')
    expect(screen.getByText('予約メニューを直す')).toBeTruthy()

    const reload = screen.getByRole('button', { name: '最新を読み込んで続ける' })
    await act(async () => { fireEvent.click(reload) })
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText('予約メニューを直す')).toBeTruthy()
    expect(fixture.listMenus).toHaveBeenCalledTimes(3)
  })

  test('無料にするとbase_price=0とfreeを送る', async () => {
    await openEditor()
    fireEvent.change(screen.getByRole('spinbutton', { name: '金額（円）' }), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
    await waitFor(() => expect(fixture.updateMenu).toHaveBeenCalledWith('account-a', 'menu-1', 3, expect.objectContaining({ price_mode: 'free', base_price: 0 })))
  })
  test('保存した問い合わせの料金は開き直しても空欄で保持する', async () => {
    await openEditor({ price_mode: 'inquiry', base_price: 0 })
    expect((screen.getByRole('spinbutton', { name: '金額（円）' }) as HTMLInputElement).value).toBe('')
  })

  test('一覧はinquiryを「お問い合わせ」、freeだけを「無料」、fixedを「¥」で出し分ける', async () => {
    fixture.listMenus = vi.fn(async () => ({
      menus: [
        menu({ id: 'menu-inquiry', name: '相談', price_mode: 'inquiry', base_price: 0 }),
        menu({ id: 'menu-free', name: '体験', price_mode: 'free', base_price: 0 }),
        menu({ id: 'menu-fixed', name: 'カット', price_mode: 'fixed', base_price: 8000 }),
      ],
    }))
    render(<><MenusPage /><ToastHost /></>)

    // 名前はKPI「いちばん選ばれた」にも出るので、表の行の中で探す。
    await waitFor(() => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-reorder-id]')]
      expect(rows.some((row) => within(row).queryByText('相談'))).toBe(true)
    })
    const rows = [...document.querySelectorAll<HTMLElement>('[data-reorder-id]')]
    const byName = (name: string) => rows.find((row) => within(row).queryByText(name)) as HTMLElement
    expect(within(byName('相談')).getByText('お問い合わせ')).toBeTruthy()
    expect(within(byName('相談')).queryByText('無料')).toBeNull()
    expect(within(byName('体験')).getByText('無料')).toBeTruthy()
    expect(within(byName('カット')).getByText('¥8,000')).toBeTruthy()
  })
})

describe('一覧の担当欄 (#953 E-05)', () => {
  function menu(overrides: Record<string, unknown> = {}) {
    return {
      id: 'menu-1',
      name: 'カット',
      category_label: null,
      description: null,
      duration_minutes: 60,
      buffer_after_minutes: 0,
      base_price: 8000,
      price_mode: 'fixed',
      sort_order: 0,
      is_active: 1,
      auto_tag_id: null,
      concurrent_capacity: 1,
      booking_window_days: null,
      cutoff_hours_before: null,
      cancel_deadline_hours_before: null,
      intake_question: null,
      assigned_staff: [] as Array<{ id: string; display_name: string }>,
      version: 1,
      ...overrides,
    }
  }

  test('休止中のメニューでも割当済みの担当を出し、0人なら担当なしと書く', async () => {
    /*
     * 以前は is_active を先に見て「だれもいません」と出していたため、
     * 休止中メニューは割当済みでも未割当に見えていた。
     */
    fixture.listMenus = vi.fn(async () => ({
      menus: [
        menu({
          id: 'menu-paused', name: '休止中メニュー', is_active: 0,
          assigned_staff: [{ id: 'staff-a', display_name: '担当A' }],
        }),
        menu({ id: 'menu-paused-empty', name: '休止で未割当', is_active: 0 }),
        menu({ id: 'menu-active-empty', name: '公開で未割当', is_active: 1 }),
      ],
    }))
    render(<><MenusPage /><ToastHost /></>)

    await waitFor(() => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-reorder-id]')]
      expect(rows.some((row) => within(row).queryByText(/休止中メニュー/))).toBe(true)
    })
    const rows = [...document.querySelectorAll<HTMLElement>('[data-reorder-id]')]
    const byName = (name: RegExp) => rows.find((row) => within(row).queryByText(name)) as HTMLElement

    // 割当済みなら名前が出る。「だれもいません」は一切使わない。
    expect(within(byName(/休止中メニュー/)).getByText('担当A')).toBeTruthy()
    expect(screen.queryByText('だれもいません')).toBeNull()

    // 0人の担当の列は薄い灰の「—」。公開中で 0 人なら、状態の札で「担当がいないため停止中」と理由を言う。
    expect(within(byName(/休止で未割当/)).getByText('—')).toBeTruthy()
    expect(within(byName(/休止で未割当/)).getByText('停止中')).toBeTruthy()
    expect(within(byName(/公開で未割当/)).getByText('—')).toBeTruthy()
    expect(within(byName(/公開で未割当/)).getByText('担当がいないため停止中')).toBeTruthy()
    expect(screen.queryByText('担当なし')).toBeNull()
  })
})

describe('R622 2ページ目の件数案内', () => {
  function menu(index: number) {
    return {
      id: `menu-${index}`,
      name: `メニュー${index}`,
      category_label: null,
      description: null,
      duration_minutes: 60,
      buffer_after_minutes: 0,
      base_price: 1000,
      price_mode: 'fixed',
      sort_order: index,
      is_active: 1,
      auto_tag_id: null,
      concurrent_capacity: 1,
      booking_window_days: null,
      cutoff_hours_before: null,
      cancel_deadline_hours_before: null,
      intake_question: null,
      assigned_staff: [] as Array<{ id: string; display_name: string }>,
      version: 1,
    }
  }

  test('2ページ目は8件中7〜8件と案内する', async () => {
    /*
     * 以前はページにかかわらず先頭1・末尾=表示件数で案内していたため、
     * 2ページ目で7〜8件目を見せながら「8件中1〜2件」と出ていた。
     */
    fixture.listMenus = vi.fn(async () => ({
      menus: [1, 2, 3, 4, 5, 6, 7, 8].map((index) => menu(index)),
    }))
    fixture.getSettings = vi.fn(async () => ({
      success: true,
      data: { ...SETTINGS, menuCount: 8, activeMenuCount: 8, inactiveMenuCount: 0 },
    }))
    render(<><MenusPage /><ToastHost /></>)

    await screen.findByText(/8件中 1〜6件/)
    fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
    await screen.findByText(/8件中 7〜8件/)
    expect(screen.queryByText(/8件中 1〜2件/)).toBeNull()
  })

  test('1ページ目に戻ると8件中1〜6件に戻る', async () => {
    fixture.listMenus = vi.fn(async () => ({
      menus: [1, 2, 3, 4, 5, 6, 7, 8].map((index) => menu(index)),
    }))
    fixture.getSettings = vi.fn(async () => ({
      success: true,
      data: { ...SETTINGS, menuCount: 8, activeMenuCount: 8, inactiveMenuCount: 0 },
    }))
    render(<><MenusPage /><ToastHost /></>)

    await screen.findByText(/8件中 1〜6件/)
    fireEvent.click(screen.getByRole('button', { name: '次のページ' }))
    await screen.findByText(/8件中 7〜8件/)
    fireEvent.click(screen.getByRole('button', { name: '前のページ' }))
    await screen.findByText(/8件中 1〜6件/)
  })
})

describe('R92 V8メニューの空欄は店舗設定を使う', () => {
  async function openEditor(values: Record<string, unknown> = {}) {
    fixture.editId = 'menu-1'
    fixture.listMenus = vi.fn(async () => ({ menus: [{ id: 'menu-1', name: 'カット', duration_minutes: 60, base_price: 8000, price_mode: 'fixed', buffer_after_minutes: 0, version: 1, is_active: 1, auto_tag_id: null, ...values }] }))
    render(<><MenusEditor /><ToastHost /></>)
    await screen.findByText('予約メニューを直す')
  }
  test('空欄では店舗の予約のきまりと実際の値を表示する', async () => {
    await openEditor()
    expect(screen.getAllByText(/お店のきまり/).length).toBe(3)
    expect(screen.getByText('お店のきまり（60日先まで）')).toBeTruthy()
    expect(screen.queryByText('制限なし')).toBeNull()
  })
  test('メニューの上書き値を保持し、空欄だけは店舗設定を使う', async () => {
    await openEditor({ booking_window_days: 45, cutoff_hours_before: 2, cancel_deadline_hours_before: null })
    expect((screen.getByRole('spinbutton', { name: '先の予約が取れる範囲（日）' }) as HTMLInputElement).value).toBe('45')
    expect((screen.getByRole('spinbutton', { name: '受付の締め切り（時間前）' }) as HTMLInputElement).value).toBe('2')
    expect((screen.getByRole('spinbutton', { name: 'キャンセルの期限（時間前）' }) as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: '変更を保存する' }))
    await waitFor(() => expect(fixture.updateMenu).toHaveBeenCalledWith('account-a', 'menu-1', 1, expect.objectContaining({ booking_window_days: 45, cutoff_hours_before: 2, cancel_deadline_hours_before: null })))
  })
  test('編集の受付条件は空欄で店舗の予約ルールを使うと案内する', async () => {
    await openEditor()
    expect(screen.getByText('空ならお店全体のきまり（予約のルール）を使います')).toBeTruthy()
    expect(screen.queryByText(/空欄は「制限しない」/)).toBeNull()
  })
})

describe('R161 予約ルールの未保存変更はタブ移動で確認する', () => {
  async function renderRules() {
    // 前のテストのリンククリックでURLが動いていても、同じURLへの
    // 移動はガード対象外になるため、開始位置をルールタブへ戻す。
    window.history.replaceState(null, '', '/booking/menus?tab=rules')
    fixture.activeTab = 'rules'
    fixture.listMenus = vi.fn(async () => ({ menus: [] }))
    fixture.getSettings = vi.fn(async () => ({ success: true, data: { ...SETTINGS, id: 'settings-a', version: 3 } }))
    render(<><MenusPage /><ToastHost /></>)
    await screen.findByRole('combobox', { name: '受付の締め切り' })
  }

  function menusTabLink(): HTMLAnchorElement {
    const link = screen.getByRole('tab', { name: 'メニュー' })
    expect(link, 'メニュータブのリンクがある').toBeTruthy()
    return link as HTMLAnchorElement
  }

  async function clickLink(target: Element) {
    await act(async () => {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
  }

  test('変えていなければ確認なしで通す', async () => {
    await renderRules()
    await clickLink(menusTabLink())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('キャンセル期限を変えてメニュータブへ行くと確認が出て、残れば入力が残る', async () => {
    /*
     * 以前は確認なしでメニュー一覧へ切り替わり、編集窓が外れて
     * 1440→60 の変更が黙って消えていた。
     */
    await renderRules()
    const cancel = screen.getByRole('combobox', { name: 'キャンセルの期限' }) as HTMLInputElement
    await waitFor(() => expect(cancel.value).toBe('1440'))
    fireEvent.change(cancel, { target: { value: '60' } })
    expect(cancel.value).toBe('60')

    await clickLink(menusTabLink())
    await screen.findByText('予約のルールへの変更を捨てて移りますか？')

    // 編集に戻れば60が残る。
    fireEvent.click(screen.getByRole('button', { name: '編集に戻る' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect((screen.getByRole('combobox', { name: 'キャンセルの期限' }) as HTMLInputElement).value).toBe('60')
    expect(fixture.saveSettings).not.toHaveBeenCalled()
  })
})

describe('メニューがあるときも作成の入口を保つ', () => {
  test('1件ある一覧でもフォルダ列と折り畳み欄から作れる', async () => {
    /*
     * 以前は作成の入口が空状態の中にしかなく、1件あると
     * 2つ目のメニューを足せなかった。フォルダ操作の欄に常設する。
     */
    fixture.listMenus = vi.fn(async () => ({
      menus: [{
        id: 'menu-1',
        name: 'カット',
        category_label: null,
        description: null,
        duration_minutes: 60,
        buffer_after_minutes: 0,
        base_price: 8000,
        price_mode: 'fixed',
        sort_order: 0,
        is_active: 1,
        auto_tag_id: null,
        concurrent_capacity: 1,
        booking_window_days: null,
        cutoff_hours_before: null,
        cancel_deadline_hours_before: null,
        intake_question: null,
        assigned_staff: [] as Array<{ id: string; display_name: string }>,
        version: 1,
      }],
    }))
    render(<><MenusPage /><ToastHost /></>)

    await waitFor(() => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-reorder-id]')]
      expect(rows.some((row) => within(row).queryByText('カット'))).toBe(true)
    })
    const regions = document.querySelectorAll<HTMLElement>('[data-template-region="folders"], [data-template-region="collapsed-folders"]')
    expect(regions).toHaveLength(2)
    for (const region of regions) {
      const entry = within(region).getByRole('link', { name: '予約メニューを作る' })
      expect(entry.getAttribute('href')).toBe('/booking/menus/new')
    }
  })
})
