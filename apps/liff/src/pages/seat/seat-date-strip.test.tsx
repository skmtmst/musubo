// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 日時の段の日付：枠付きの日付ボタン（月ごとのカレンダーを開く）・左右で1日ずつ・下に横へ流せる帯。
 * - 今日より前へは戻れない
 * - 休み・満席の日は帯で押せない。読み込めなかった日は休みと決めない
 * - 帯・左右・カレンダーのどれで選んでも、その日の時刻に変わり、帯にも選んだ日が出る
 * - 本人が選んだ日は、空きが無くても勝手に別の日へ替えない（はじめの自動選択は保つ）
 */

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => {
  const availability = vi.fn<(storeId: string, date: string, guestCount: number, courseId?: string | null) => Promise<{ success: true; data: import('@line-crm/shared').RestaurantCustomerAvailability }>>();
  return ({
  api: {
    customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountName: '見本 アカウント' } }),
    bookingSettings: vi.fn().mockResolvedValue({}),
    seatWaitlists: vi.fn().mockResolvedValue({ waitlist: [] }),
    registerSeatWaitlist: vi.fn(),
    cancelSeatWaitlist: vi.fn(),
  },
  restaurantBookingApi: {
    link: vi.fn(),
    menu: vi.fn(),
    courses: vi.fn().mockResolvedValue({ success: true, data: [] }),
    referrals: vi.fn().mockResolvedValue({ success: true, data: [] }),
    referral: vi.fn(),
    availabilityWeek: vi.fn(async(storeId:string,dates:string[],guestCount:number,courseId?:string|null)=>{
      const data=await Promise.all(dates.map(date=>availability(storeId,date,guestCount,courseId).then(r=>r.data).catch(error=>{if(error?.status===400)return null;return {error:'unavailable' as const};})));
      return {success:true as const,data};
    }), availability,
    hold: vi.fn(),
    mine: vi.fn(),
    confirm: vi.fn(),
    cancel: vi.fn(),
    reschedule: vi.fn(),
  },
});
});
vi.mock('../../lib/user-message.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});

const { api, restaurantBookingApi: seat } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');

/** 日ごとの様子。満席・定休日・読み込み失敗。ほかは偶数日 18:00/19:00、奇数日 17:30/20:00 が空き。 */
let full = new Set<string>();
const CLOSED = '2026-12-16';
const FAILED = '2026-12-15';
function slots(date: string, available: boolean): RestaurantCustomerSlot[] {
  const times = Number(date.slice(8)) % 2 === 0 ? ['18:00', '19:00'] : ['17:30', '20:00'];
  return times.map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    return { startsAt, endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(), available, remainingTables: available ? 3 : 0, seatTypes: available ? ['table'] : [] };
  });
}
function open() {
  render(
    <MemoryRouter initialEntries={['/restaurant/reserve/tok?guestCount=2']}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<SeatReserve />} />
      </Routes>
    </MemoryRouter>,
  );
}
const stripGroup = () => screen.getByRole('radiogroup', { name: '日にち' });
const stripDay = (name: RegExp) => within(stripGroup()).getByRole('radio', { name });
const dateText = () => screen.getByRole('button', { name: '日にちを選ぶ' }).textContent ?? '';
// 日にちの窓は開いた時に読むので、中身（月を送るボタン）が出るまで待つ。
const openCalendar = async () => {
  fireEvent.click(screen.getByRole('button', { name: '日にちを選ぶ' }));
  await screen.findByRole('button', { name: '次の月' });
  return within(screen.getByRole('dialog', { name: '日にちを選ぶ' }));
};
const requestedDates = () => vi.mocked(seat.availability).mock.calls.map((call) => call[1]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-12T00:00:00Z'));
  full = new Set(['2026-12-14']);
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '見本 本店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => {
    if (date === FAILED) throw Object.assign(new Error('API 500'), { status: 500, body: { success: false, error: 'booking_failed' } });
    if (date === CLOSED) return { success: true, data: { storeId: 'st', date, guestCount, slots: [], unavailableReason: 'regular_closed' as const, cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } };
    return { success: true, data: { storeId: 'st', date, guestCount, slots: slots(date, !full.has(date)), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('日時の段の日付（日付ボタン・左右・7日の帯）', () => {
  it('次の日・前の日で1日ずつ動き、時刻もその日の空きに変わる', async () => {
    open();
    expect(await screen.findByRole('radio', { name: '18:00 空きあり' })).toBeTruthy();
    expect(dateText()).toContain('12月12日（土）');
    fireEvent.click(screen.getByRole('button', { name: '次の日' }));
    expect(dateText()).toContain('12月13日（日）');
    expect(await screen.findByRole('radio', { name: '17:30 空きあり' })).toBeTruthy();
    expect(stripDay(/12月13日/).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '前の日' }));
    expect(dateText()).toContain('12月12日（土）');
    expect(await screen.findByRole('radio', { name: '18:00 空きあり' })).toBeTruthy();
  });

  it('今日より前の日へは戻れない（前の日は押せない）', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    expect(screen.getByRole('button', { name: '前の日' })).toHaveProperty('disabled', true);
    const days = within(stripGroup()).getAllByRole('radio');
    expect(days.length).toBeGreaterThan(7);
    expect(days[0]!.getAttribute('aria-label')).toMatch(/^12月12日（土）/);
  });

  it('休み・満席の日は帯で押せず、読み込めなかった日は休みと決めずに押せる', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    await waitFor(() => expect(stripDay(/12月16日/)).toHaveProperty('disabled', true));
    expect(stripDay(/12月16日/).getAttribute('aria-label')).toContain('定休日');
    expect(stripDay(/12月14日/)).toHaveProperty('disabled', true);
    expect(stripDay(/12月14日/).getAttribute('aria-label')).toContain('満席');
    expect(stripDay(/12月15日/)).toHaveProperty('disabled', false);
    expect(stripDay(/12月17日/)).toHaveProperty('disabled', false);
  });

  it('帯で選んだ日の時刻に変わり、日付ボタンにもその日が出る', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    fireEvent.click(stripDay(/12月17日/));
    expect(await screen.findByRole('radio', { name: '17:30 空きあり' })).toBeTruthy();
    expect(stripDay(/12月17日/).getAttribute('aria-checked')).toBe('true');
    expect(dateText()).toContain('12月17日（木）');
  });

  it('カレンダーで選んだ日が帯に出て選ばれる。帯の外の日なら帯を動かし、その7日の空きを読む', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    fireEvent.click((await openCalendar()).getByRole('button', { name: /^12月25日/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dateText()).toContain('12月25日（金）');
    await waitFor(() => expect(stripDay(/12月25日/).getAttribute('aria-checked')).toBe('true'));
    expect(await screen.findByRole('radio', { name: '17:30 空きあり' })).toBeTruthy();
    await waitFor(() => expect(requestedDates()).toEqual(expect.arrayContaining(['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'])));
  });

  it('本人が選んだ休み・満席の日は、別の日へ勝手に替えない', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole('button', { name: '次の日' }));
    expect(await screen.findByText('この日は予約を受け付けていません。ほかの日を選んでください。')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dateText()).toContain('12月16日（水）');
    fireEvent.click(screen.getByRole('button', { name: '前の日' }));
    fireEvent.click(screen.getByRole('button', { name: '前の日' }));
    expect(dateText()).toContain('12月14日（月）');
    expect(await screen.findByText('12月14日（月）は満席です')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dateText()).toContain('12月14日（月）');
  });

  it('はじめに今日の空きが無ければ、空きのある最初の日を選んでおく（今の動きを保つ）', async () => {
    full = new Set(['2026-12-12', '2026-12-14']);
    open();
    await waitFor(() => expect(dateText()).toContain('12月13日（日）'));
    expect(await screen.findByRole('radio', { name: '17:30 空きあり' })).toBeTruthy();
  });

  it('カレンダーは帯と同じ言葉で空きを出す。休みは押せず、満席は押せて近い空き日へ進める', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    const calendar = await openCalendar();
    expect(calendar.getByText('2026年12月')).toBeTruthy();
    await waitFor(() => expect(calendar.getByRole('button', { name: '12月31日（木） 残り2' })).toHaveProperty('disabled', false));
    expect(calendar.getByRole('button', { name: '12月16日（水） 定休日' })).toHaveProperty('disabled', true);
    expect(calendar.getByRole('button', { name: '11日 過ぎた日' })).toHaveProperty('disabled', true);
    fireEvent.click(calendar.getByRole('button', { name: '12月14日（月） 満席' }));
    expect(await screen.findByText('12月14日（月）は満席です')).toBeTruthy();
  });

  it('カレンダーは予約できる最後の月で止まり、その先の日を休みと見せない', async () => {
    vi.mocked(api.bookingSettings).mockResolvedValueOnce({ booking_window_days: 30 } as Awaited<ReturnType<typeof api.bookingSettings>>);
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    const calendar = await openCalendar();
    fireEvent.click(calendar.getByRole('button', { name: '次の月' }));
    expect(calendar.getByText('2027年1月')).toBeTruthy();
    expect(calendar.getByRole('button', { name: '次の月' })).toHaveProperty('disabled', true);
    expect(calendar.getByRole('button', { name: '12日 受付前' })).toHaveProperty('disabled', true);
    await waitFor(() => expect(calendar.getByRole('button', { name: /^1月11日/ })).toHaveProperty('disabled', false));
    expect(requestedDates()).not.toContain('2027-01-12');
    expect(within(stripGroup()).getAllByRole('radio')).toHaveLength(31);
  });

  it('カレンダーで読み込めなかった日は休みと決めず、その場で読み直せる', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    const calendar = await openCalendar();
    expect(await calendar.findByText(/空きを読み込めなかった日があります/)).toBeTruthy();
    expect(calendar.getByRole('button', { name: '12月15日（火） 空きを読み込めませんでした' })).toHaveProperty('disabled', false);
    vi.mocked(seat.availability).mockImplementation(async (_s, date, guestCount) => ({ success: true, data: { storeId: 'st', date, guestCount, slots: slots(date, true), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 } }));
    fireEvent.click(calendar.getByRole('button', { name: 'もう一度読み込む' }));
    await waitFor(() => expect(calendar.getByRole('button', { name: '12月15日（火） 残り2' })).toBeTruthy());
    expect(calendar.queryByText(/空きを読み込めなかった日があります/)).toBeNull();
  });

  it('帯を流すと見えた週の空きだけを読み、選んだ日と時刻は変えない', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '18:00 空きあり' }));
    await waitFor(() => expect(requestedDates()).toContain('2026-12-18'));
    const band = stripGroup();
    Array.from(band.children).forEach((cell, index) => Object.defineProperty(cell, 'offsetLeft', { value: index * 50, configurable: true }));
    band.scrollLeft = 500;
    fireEvent.scroll(band);
    await waitFor(() => expect(requestedDates()).toContain('2026-12-28'));
    expect(requestedDates()).toContain('2026-12-22');
    expect(requestedDates()).not.toContain('2026-12-29');
    expect(requestedDates()).not.toContain('2026-12-20');
    expect(dateText()).toContain('12月12日（土）');
    expect(screen.getByRole('radio', { name: '18:00 空きあり' }).getAttribute('aria-checked')).toBe('true');
  });

  it('同じ日を選び直しても、選んだ時刻は消えない', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '18:00 空きあり' }));
    fireEvent.click((await openCalendar()).getByRole('button', { name: /^12月12日/ }));
    expect(screen.getByRole('radio', { name: '18:00 空きあり' }).getAttribute('aria-checked')).toBe('true');
  });
});
