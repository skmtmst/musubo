// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import ChannelsTabV8 from '@/v8/booking-menus/channels-tab'
import { V8_TABS } from '@/v8/booking-menus/settings-parts'
import { bookingMenuError } from '@/v8/booking-menus/lib/menu-validation'

const fx = vi.hoisted(() => ({
  tab: 'menus',
  push: vi.fn(),
  listMenus: vi.fn(),
  foldersList: vi.fn(),
  getSettings: vi.fn(),
  patchMenu: vi.fn(),
  saveSettings: vi.fn(),
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.ComponentProps<'a'> & { href: string }) =>
    React.createElement('a', { href, ...props }, children),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: fx.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(`tab=${fx.tab}`),
  usePathname: () => '/booking/menus',
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({ selectedAccountId: 'account-a', selectedAccount: { id: 'account-a', liffId: 'test-liff' }, loading: false }),
}))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/v8/booking-menus/lib/edit-permission', () => ({ useBookingEdit: () => true }))
vi.mock('@/lib/use-narrow-viewport', () => ({ useNarrowViewport: () => false }))
vi.mock('@/components/shared/toast', () => ({ ...(() => { const notifyToast = vi.fn(); return { notifyToast, notifySaved: notifyToast } })() }))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { ...actual.api, folders: { ...actual.api.folders, list: fx.foldersList }, staff: { ...actual.api.staff, list: vi.fn().mockResolvedValue({ data: [] }) } },
    bookingApi: {
      ...actual.bookingApi,
      listMenus: fx.listMenus,
      getSettings: fx.getSettings,
      patchMenu: fx.patchMenu,
      saveSettings: fx.saveSettings,
      listStaff: vi.fn().mockResolvedValue({ staff: [] }),
      listResources: vi.fn().mockResolvedValue({ success: true, data: { resources: [] } }),
      getAvailability: vi.fn().mockResolvedValue({ by_staff: [], closed_dates: [] }),
    },
  }
})

import BookingSettingsV8 from '@/v8/booking-menus/settings'

// happy-dom では @container クエリによる列非表示を計測できないためCSSのみ静的確認を残す。
const SETTINGS_CSS = readFileSync(join(process.cwd(), 'src/v8/booking-menus/settings.module.css'), 'utf8')

beforeEach(() => {
  verifiedStaffRole('owner')
  fx.tab = 'menus'
  fx.push.mockReset()
  fx.listMenus.mockReset().mockResolvedValue({
    menus: [{
      id: 'm-1', name: '基本カット', folder_id: null, duration_minutes: 60, base_price: 5500, price_mode: 'fixed',
      is_active: 1, version: 2, assigned_staff: [{ id: 'st-1', name: '田中', display_name: '田中' }], booking_count_30_days: 4,
    }],
  })
  fx.foldersList.mockReset().mockResolvedValue({ success: true, data: [], unfiledCount: 1 })
  fx.getSettings.mockReset().mockResolvedValue({
    success: true,
    data: { version: 3, exceptions: [], businessHours: [], businessHoursConfigured: false, menuCount: 1, bookingWindowDays: 30, cutoffHoursBefore: 2, cancelDeadlineHoursBefore: 24 },
  })
  fx.patchMenu.mockReset().mockResolvedValue({ success: true })
  fx.saveSettings.mockReset().mockResolvedValue({ success: true, data: { version: 4 } })
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('V8 予約設定のタブ・一覧操作・検証・見本', () => {
  it('タブ定義に予約メニュー・受付枠・休業日・予約のルール・予約経路の連携を持つ', () => {
    const keys = V8_TABS.map((t) => t.key)
    expect(keys).toEqual(expect.arrayContaining(['menus', 'hours', 'holidays', 'rules', 'channels']))
    expect(V8_TABS.find((tab) => tab.key === 'channels')).toEqual({ key: 'channels', label: '予約経路の連携', node: 'ZyDd6' })
  })

  it('メニュー一覧は検索欄やCSV書き出しを置かず、編集リンクと公開切替（patchMenu）を提供する', async () => {
    const { container } = render(React.createElement(BookingSettingsV8, { accountId: 'account-a' }))
    await screen.findAllByText('基本カット')

    expect(container.textContent).not.toContain('メニュー名で検索')
    expect(container.textContent).not.toContain('CSVで書き出す')
    expect(container.textContent).not.toContain('新規メニュー')

    const menuBtn = await screen.findByRole('button', { name: '「基本カット」のそのほかの操作' })
    await waitFor(() => expect(fx.foldersList).toHaveBeenCalledWith('booking_menu', 'account-a'))
    fireEvent.click(menuBtn)
    const editItem = await screen.findByRole('menuitem', { name: /編集|直す/ })
    fireEvent.click(editItem)
    expect(fx.push).toHaveBeenCalledWith('/booking/menus/new?menu=m-1')

    fireEvent.click(menuBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: '止める' }))
    await waitFor(() => {
      expect(fx.patchMenu).toHaveBeenCalledWith('account-a', 'm-1', 2, { is_active: false })
    })
  })

  it('担当スタッフ未割り当ては共通検証関数で拒否する', () => {
    expect(bookingMenuError({ name: 'カット', durationMinutes: 60, priceMode: 'fixed', basePrice: 5000, assignedStaffCount: 0 })).toBeTruthy()
    expect(bookingMenuError({ name: 'カット', durationMinutes: 60, priceMode: 'fixed', basePrice: 5000, assignedStaffCount: 1 })).toBeNull()
  })

  it('1152幅ではメニュー表の担当・30日列をコンテナクエリで畳む', () => {
    expect(SETTINGS_CSS).toContain('@container (max-width: 1080px)')
    expect(SETTINGS_CSS).toMatch(/\.colStaff,\s*\.colCount\s*\{\s*display:\s*none/)
  })
})

describe('予約経路の自動割り当ての保存・権限・失敗', () => {
  function installChannels(saveStatus = 200) {
    const requests: Array<{ accountId: string | null; body: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
        status, headers: { 'Content-Type': 'application/json' },
      })
      if (url.pathname === '/api/booking/admin/channels/settings') {
        requests.push({ accountId: url.searchParams.get('account_id'), body: JSON.parse(String(init?.body)) })
        expect(init?.method).toBe('PUT')
        return saveStatus === 200 ? json({ ok: true }) : json({ error: 'test failure' }, saveStatus)
      }
      if (url.pathname === '/api/booking/admin/channels') {
        return json({ success: true, data: { timeZone: 'Asia/Tokyo', staff: [], channels: [], autoAssign: true } })
      }
      if (url.pathname === '/api/booking/admin/conflicts') return json({ success: true, data: { conflicts: [] } })
      throw new Error(`Unexpected API: ${url.pathname}`)
    }))
    return requests
  }

  it('取得済みの設定を表示し、選んだアカウントへ変更を保存する', async () => {
    const requests = installChannels()
    const { container } = render(React.createElement(ChannelsTabV8, { accountId: 'account-a', canEdit: true }))
    const toggle = await screen.findByRole('switch')
    expect(container.querySelector('[data-design-node="wJYQb"]')).not.toBeNull()
    expect(container.textContent).toContain('指名なしの予約は、その時間に空いているスタッフへ自動で割り当て')
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await act(async () => { toggle.click() })
    expect(requests).toEqual([{ accountId: 'account-a', body: { autoAssign: false } }])
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('閲覧のみでは保存を送らず、現在の設定は読める', async () => {
    const requests = installChannels()
    render(React.createElement(ChannelsTabV8, { accountId: 'account-a', canEdit: false }))
    await screen.findByText('オン')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(requests).toEqual([])
  })

  it('保存に失敗したら設定を変えず、失敗を知らせて再操作を許す', async () => {
    const requests = installChannels(503)
    render(React.createElement(ChannelsTabV8, { accountId: 'account-a', canEdit: true }))
    const toggle = await screen.findByRole('switch')
    await act(async () => { toggle.click() })
    expect(requests).toHaveLength(1)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(toggle.closest('fieldset')?.disabled).toBe(false)
  })
})

describe('画面確認の固定メニューは本番と同じ器を持つ', () => {
  it('一覧の全件が価格種別・版・実効ルールを持つ', async () => {
    const fixturesPath = join(process.cwd(), '..', '..', 'scripts', 'visual-qa', 'fixtures.mjs')
    const fixtures = (await import(pathToFileURL(fixturesPath).href)) as {
      BOOKING_MENUS: Array<Record<string, unknown>>
      BOOKING_SETTINGS: { menuCount: number }
    }
    expect(fixtures.BOOKING_MENUS).toHaveLength(fixtures.BOOKING_SETTINGS.menuCount)
    for (const menu of fixtures.BOOKING_MENUS) {
      expect(['fixed', 'free', 'inquiry']).toContain(menu.price_mode)
      expect(menu.price_mode === 'free' ? menu.base_price === 0 : menu.base_price !== 0).toBe(true)
      expect(Number.isInteger(menu.version) && (menu.version as number) >= 1).toBe(true)
      expect(Array.isArray(menu.assigned_staff)).toBe(true)
      expect(typeof menu.booking_count_30_days).toBe('number')
      const rules = menu.effectiveBookingRules as Record<string, unknown>
      const source = rules.source as Record<string, unknown>
      for (const key of ['bookingWindowDays', 'cutoffMinutesBefore', 'cancelDeadlineMinutesBefore']) {
        expect(typeof rules[key]).toBe('number')
        expect(['store', 'menu']).toContain(source[key])
      }
    }
  })
})
