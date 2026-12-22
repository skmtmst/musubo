// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 日時の段の日付：枠付きの日付ボタン（端末のカレンダー）・左右で1日ずつ・下に7日の帯。
 * - 今日より前へは戻れない
 * - 休み・満席の日は帯で押せない。読み込めなかった日は休みと決めない
 * - 帯・左右・カレンダーのどれで選んでも、その日の時刻に変わり、帯にも選んだ日が出る
 * - 本人が選んだ日は、空きが無くても勝手に別の日へ替えない（はじめの自動選択は保つ）
 */

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => ({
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
      const {restaurantBookingApi}=await import('../../lib/api.js');
      const data=await Promise.all(dates.map(date=>restaurantBookingApi.availability(storeId,date,guestCount,courseId).then(r=>r.data).catch(error=>{if(error?.status===400)return null;return {error:'unavailable' as const};})));
      return {success:true as const,data};
    }), availability: vi.fn(),
    hold: vi.fn(),
    mine: vi.fn(),
    confirm: vi.fn(),
    cancel: vi.fn(),
    reschedule: vi.fn(),
  },
}));
vi.mock('../../lib/user-message.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});

const { restaurantBookingApi: seat } = await import('../../lib/api.js');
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
    <MemoryRouter initialEntries={['/restaurant/reserve/tok']}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<SeatReserve />} />
      </Routes>
    </MemoryRouter>,
  );
}
const stripGroup = () => screen.getByRole('radiogroup', { name: '日にち' });
const stripDay = (name: RegExp) => within(stripGroup()).getByRole('radio', { name });
const dateText = () => screen.getByRole('button', { name: '日にちを選ぶ' }).textContent ?? '';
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
    expect(days).toHaveLength(7);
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
    fireEvent.change(screen.getByLabelText('ほかの日'), { target: { value: '2026-12-25' } });
    expect(dateText()).toContain('12月25日（金）');
    await waitFor(() => expect(stripDay(/12月25日/).getAttribute('aria-checked')).toBe('true'));
    expect(within(stripGroup()).getAllByRole('radio')).toHaveLength(7);
    expect(await screen.findByRole('radio', { name: '17:30 空きあり' })).toBeTruthy();
    await waitFor(() => expect(requestedDates()).toEqual(expect.arrayContaining(['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'])));
  });

  it('本人が選んだ休み・満席の日は、別の日へ勝手に替えない', async () => {
    open();
    await screen.findByRole('radio', { name: '18:00 空きあり' });
    fireEvent.change(screen.getByLabelText('ほかの日'), { target: { value: CLOSED } });
    expect(await screen.findByText('この日は予約を受け付けていません。ほかの日を選んでください。')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dateText()).toContain('12月16日（水）');
    fireEvent.click(screen.getByRole('button', { name: '前の日' }));
    fireEvent.click(screen.getByRole('button', { name: '前の日' }));
    expect(dateText()).toContain('12月14日（月）');
    expect(await screen.findByRole('radio', { name: '18:00 満席' })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dateText()).toContain('12月14日（月）');
  });

  it('はじめに今日の空きが無ければ、空きのある最初の日を選んでおく（今の動きを保つ）', async () => {
    full = new Set(['2026-12-12', '2026-12-14']);
    open();
    await waitFor(() => expect(dateText()).toContain('12月13日（日）'));
    expect(await screen.findByRole('radio', { name: '17:30 空きあり' })).toBeTruthy();
  });
});
