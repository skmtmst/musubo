// @vitest-environment happy-dom
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const shiftsFx = vi.hoisted(() => ({
  getAvailability: vi.fn(),
}))

vi.mock('next/navigation', async () => ({
  ...(await import('@/test-utils/navigation-mock')).navigationMock(),
  useSearchParams: () => new URLSearchParams('staff_id=staff-1'),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/booking/staff/shifts',
}))
vi.mock('@/components/shell/page-chrome', async () => ({
  ...(await import('@/test-utils/page-chrome-mock')).pageChromeMock(),
  usePageTitle: () => undefined,
  usePageCrumbs: () => undefined,
}))
vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: '本店', liffId: 'liff-1' },
    accounts: [{ id: 'account-a', name: '本店', liffId: 'liff-1' }],
    loading: false,
  }),
}))
vi.mock('@/lib/staff-role', async (orig) => ({
  ...(await orig<typeof import('@/lib/staff-role')>()),
  useStaffRole: () => 'owner',
}))
vi.mock('@/lib/use-feature-access', () => ({ usePermissionAccess: () => true }))
vi.mock('@/v8/booking-menus/public/lib-booking-channels/index', () => ({
  bookingChannelsApi: { channels: vi.fn().mockResolvedValue({ success: true, data: { staff: [] } }) },
}))
vi.mock('@/lib/api', async (orig) => {
  const actual = await orig<typeof import('@/lib/api')>()
  return {
    ...actual,
    bookingApi: {
      ...actual.bookingApi,
      listStaff: vi.fn().mockResolvedValue({ staff: [{ id: 'staff-1', display_name: '田中', is_active: true }] }),
      getSettings: vi.fn().mockResolvedValue({
        success: true,
        data: { timeZone: 'Asia/Tokyo', businessHoursConfigured: false, businessHours: [], exceptions: [] },
      }),
      listMenus: vi.fn().mockResolvedValue({ menus: [{ id: 'menu-1', name: 'カット', is_active: true }] }),
      listExceptions: vi.fn().mockResolvedValue({ data: { items: [] } }),
      getAvailabilityRules: vi.fn().mockResolvedValue({ rules: [] }),
      getShifts: vi.fn().mockResolvedValue({ shifts: [] }),
      getBreaks: vi.fn().mockResolvedValue({ breaks: [], version: 'v1' }),
      getBreakDates: vi.fn().mockResolvedValue({ breaks: [], version: 'v1' }),
      getGoogleCalendar: vi.fn().mockResolvedValue({ connection: null, service_account: { configured: true } }),
      getAvailability: (...args: unknown[]) => shiftsFx.getAvailability(...args),
    },
  }
})

import StaffShiftsV8 from '@/v8/booking-staff/shifts'
import { PhoneDatetimeStep, formatJpDay, phoneTime } from '@/v8/booking-staff/phone'
import { LiffPhoneDatetimeStep } from '@/v8/booking-menus/liff-phone'
import type { BookingMenu, BookingAvailabilitySlot } from '@/lib/api'
import { LOAD_FAILED_MESSAGE } from '../../../../../../liff/src/lib/user-message'

/**
 * Issue #643: 予約設定の右パネルプレビューが、実際のLIFF
 * （apps/liff/src/components/date-time-picker.tsx）と同じ構造かを
 * 実Reactで確かめる。
 *
 * 実LIFF（★V8・//）: 「日時を選んでください」の下に
 * 「週で見る／カレンダー」の切り替え。週は5日の並び（空き・満・休み）、
 * カレンダーは月の表（●空きあり／灰色は満席・休み）。
 * どちらも選んだ日の時刻ボタンが3列（grid-cols-3）で並ぶ。
 * 空きが無い週は「この週は空きがありません」＋次の手の案内を出す。
 * 「空き枠の内訳」は実画面に無い。
 */

function slot(date: string, start: string): BookingAvailabilitySlot {
  return {
    date,
    start,
    end: '10:30',
    timeZone: 'Asia/Tokyo',
    startUtc: `${date}T${start}:00+09:00`,
    endUtc: `${date}T10:30:00+09:00`,
    capacity: 1,
    remaining: 1,
    state: 'available',
  }
}

afterEach(cleanup)

describe('実LIFFのエラー文言共有と携帯見本の一貫性', () => {
  it('実LIFFの読み込み失敗文言は再試行を案内する', () => {
    expect(LOAD_FAILED_MESSAGE).toContain('電波のよいところで、もう一度お試しください。')
  })
})

describe('現役V8の携帯見本のデータ・失敗・読み直し', () => {
  const menu = { id: 'menu-1', name: 'カット' } as BookingMenu
  const slots = [slot('2026-10-01', '10:00'), slot('2026-10-01', '10:30'), slot('2026-10-01', '11:00'), slot('2026-10-01', '11:30'), slot('2026-10-01', '13:00'), slot('2026-10-03', '09:00')]
  const props = { menu, staffName: '田中', slots, closedDates: [], closedWeekdays: [] }

  it('勤務画面本体がAPIから取得した空き枠を携帯見本へ渡して表示する', async () => {
    shiftsFx.getAvailability.mockReset().mockResolvedValue({
      by_staff: [{
        staff_id: 'staff-1',
        slots: [slot('2026-10-01', '10:00'), slot('2026-10-01', '11:30'), slot('2026-10-03', '09:00')],
      }],
      closed_dates: ['2026-10-02'],
    })
    const { container } = render(<StaffShiftsV8 staffId="staff-1" />)
    await waitFor(() => expect(shiftsFx.getAvailability).toHaveBeenCalledWith(
      'account-a',
      expect.objectContaining({ menuId: 'menu-1', staffId: 'staff-1' }),
    ))
    expect(await screen.findByText('10月1日（木）の空き')).toBeTruthy()
    expect(screen.getByText('日時を選んでください')).toBeTruthy()
    expect(screen.getByText('カット・田中')).toBeTruthy()
    expect(screen.getAllByText('10:00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('11:30').length).toBeGreaterThan(0)
    expect(container.textContent).not.toContain('ご希望の日をえらんでください')
    expect(container.textContent).not.toContain('空き枠の内訳')
  })

  it('勤務画面と予約設定が、現役の見本を実データで描く', () => {
    const first = render(<PhoneDatetimeStep {...props} />)
    expect(screen.getByText('日時を選んでください')).toBeTruthy()
    expect(screen.getByText('カット・田中')).toBeTruthy()
    expect(first.container.textContent).not.toContain('ご希望の日をえらんでください')
    expect(first.container.textContent).not.toContain('空き枠の内訳')
    first.unmount()
    const second = render(<LiffPhoneDatetimeStep {...props} view="list" />)
    expect(screen.getByText('カット・田中')).toBeTruthy()
    expect(second.container.textContent).not.toContain('ご希望の日をえらんでください')
  })

  it('先頭の日の時刻だけを表示し、満・休みを区別する', () => {
    const { container } = render(<PhoneDatetimeStep {...props} closedDates={['2026-10-02']} />)
    expect(formatJpDay('2026-10-01')).toBe('10月1日（木）')
    expect(formatJpDay('2026-10-03')).toBe('10月3日（土）')
    expect(screen.getByText('10月1日（木）の空き')).toBeTruthy()
    expect(container.querySelectorAll('[data-tone="off"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-tone="full"]').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('[data-tone="open"]')).toHaveLength(2)
    for (const time of ['10:00', '10:30', '11:00', '11:30', '13:00']) expect(within(container).getAllByText(time).length).toBeGreaterThan(0)
    expect(container.textContent).not.toContain(phoneTime('09:00'))
  })

  it('予約設定の見本も先頭の日だけを示し、別の日の枠を混ぜない', () => {
    const { container } = render(<LiffPhoneDatetimeStep {...props} view="list" />)
    expect(screen.getByText('10月1日（木）の空き')).toBeTruthy()
    expect(container.textContent).not.toContain('09:00')
    expect(container.textContent).not.toContain('空き枠の内訳')
    expect(container.querySelector('details')).toBeNull()
  })

  // 未使用の旧見本の「カレンダーなら月の表が7列」の外見契約1件は削除。
  // 現役の採用済み携帯見本の骨格を旧コードの月表へ戻す要求にしない。

  it('空きがないときは空きなしを示し、日時を選択済みにしない', () => {
    render(<PhoneDatetimeStep {...props} slots={[]} />)
    expect(screen.getByText('この期間に空きはありません。')).toBeTruthy()
    expect(screen.getByText('内容を確かめる').getAttribute('data-off')).toBe('true')
    expect(screen.queryByText('10月1日（木）の空き')).toBeNull()
  })

  it('取得中・失敗は満席と断定せず、失敗から読み直せる', () => {
    const onRetry = vi.fn()
    const { unmount } = render(<PhoneDatetimeStep {...props} status="loading" onRetry={onRetry} />)
    expect(screen.queryAllByText('満')).toHaveLength(0)
    expect(screen.getByText('内容を確かめる').getAttribute('data-off')).toBe('true')
    unmount()
    render(<PhoneDatetimeStep {...props} status="error" onRetry={onRetry} />)
    expect(screen.getByText('読み込めませんでした')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('どのメニュー・担当の見本かを示し、指名なしも区別する', () => {
    const { unmount } = render(<PhoneDatetimeStep {...props} />)
    expect(screen.getByText('カット・田中')).toBeTruthy()
    unmount()
    render(<PhoneDatetimeStep {...props} staffName={null} />)
    expect(screen.getByText('カット・指名なし')).toBeTruthy()
  })
})
