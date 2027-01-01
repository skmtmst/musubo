// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { RestaurantCustomerAvailability, RestaurantCustomerCourse, RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 実機QA（12-22）：お客さまの席の予約で、満席と言ってはいけない日・出してはいけないコース。
 * - 今日の受付を締めた日は「受付終了」。満席・キャンセル待ちを出さない
 * - どの卓にも座れない人数は「お店へお電話」。満席・キャンセル待ちを出さない
 * - コースの段は、選んだ時刻に出せるコースだけ並べる（夜にランチだけのコースを出さない）
 */
vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => {
 const availability=vi.fn<(storeId:string,date:string,guestCount:number,courseId?:string|null)=>Promise<{success:true;data:import('@line-crm/shared').RestaurantCustomerAvailability}>>();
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
    courses: vi.fn(),
    referrals: vi.fn().mockResolvedValue({ success: true, data: [] }),
    referral: vi.fn(),
    availabilityWeek: vi.fn(async(storeId:string,dates:string[],guestCount:number,courseId?:string|null)=>{
      return {success:true as const,data:await Promise.all(dates.map(date=>availability(storeId,date,guestCount,courseId).then(r=>r.data).catch(error=>error?.status===400?null:{error:'unavailable' as const})))};
    }),
    availability,
    hold: vi.fn(),
    mine: vi.fn(),
    confirm: vi.fn(),
    cancel: vi.fn(),
    reschedule: vi.fn(),
  },
});});
vi.mock('../../lib/user-message.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});

const { api, restaurantBookingApi: seat } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');

const COURSES: RestaurantCustomerCourse[] = [
  { id: 'lunch', name: 'ランチのコース', price: 3500, durationMinutes: 120, allergens: [], photoUrl: null, servicePeriods: ['lunch'] },
  { id: 'dinner', name: 'ディナーのコース', price: 4800, durationMinutes: 120, allergens: [], photoUrl: null, servicePeriods: ['dinner'] },
  { id: 'any', name: 'いつでものコース', price: 3000, durationMinutes: 120, allergens: [], photoUrl: null, servicePeriods: [] },
];
/** 時間帯は API が店の営業時間の区切りで決めて枠に付ける（画面は決め打ちしない）。 */
let periodOf: (hm: string) => RestaurantCustomerSlot['servicePeriod'] = (hm) => (hm < '15:00' ? 'lunch' : 'dinner');
function slot(date: string, hm: string, open = true): RestaurantCustomerSlot {
  const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
  return { startsAt, endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(), available: open, remainingTables: open ? 3 : 0, seatTypes: open ? ['table'] : [], servicePeriod: periodOf(hm) };
}
let answer: (date: string, guestCount: number) => Partial<RestaurantCustomerAvailability>;
async function eveningSlot(){
  await screen.findByRole('heading',{name:'何名さまですか？'});
  const dinner=screen.queryByRole('tab',{name:/ディナー/});
  if(dinner)fireEvent.click(dinner);
  return screen.findByRole('radio',{name:'19:00 空きあり'});
}
function open() {
  render(
    <MemoryRouter initialEntries={['/restaurant/reserve/tok?guestCount=2']}>
      <Routes><Route path="/restaurant/reserve/:token" element={<SeatReserve />} /></Routes>
    </MemoryRouter>,
  );
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '見本 本店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: COURSES });
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_show_full_slots: true, liff_waitlist_enabled: true } as never);
  periodOf = (hm) => (hm < '15:00' ? 'lunch' : 'dinner');
  answer = (date) => ({ slots: [slot(date, '12:00'), slot(date, '19:00')] });
  vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
    success: true,
    data: { storeId: 'st', date, guestCount, slots: [], cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60, ...answer(date, guestCount) },
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe('満席と言わない日・時刻に合うコース', () => {
  it('夜の時刻ではランチだけのコースを並べない。昼ではディナーだけのコースを並べない', async () => {
    open();
    fireEvent.click(await eveningSlot());
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByRole('heading', { name: 'コースを選んでください' });
    expect(screen.queryByRole('button', { name: /ランチのコース/ })).toBeNull();
    expect(screen.getByRole('button', { name: /ディナーのコース/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /いつでものコース/ })).toBeTruthy();
  });
  it('昼の時刻ではディナーだけのコースを並べない', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '12:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByRole('heading', { name: 'コースを選んでください' });
    expect(screen.getByRole('button', { name: /ランチのコース/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /ディナーのコース/ })).toBeNull();
  });
  it('区切りの無い店（枠の時間帯が null）は、夜でもランチだけのコースを並べる（判定できないので止めない）', async () => {
    periodOf = () => null;
    open();
    fireEvent.click(await eveningSlot());
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByRole('heading', { name: 'コースを選んでください' });
    expect(screen.getByRole('button', { name: /ランチのコース/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /ディナーのコース/ })).toBeTruthy();
  });
  it('どの卓にも座れない人数は、満席でもキャンセル待ちでもなく、お店へのお電話を案内する', async () => {
    answer = (_date, n) => n >= 6 ? { slots: [], unavailableReason: 'party_too_large' } : { slots: [slot(_date, '19:00')] };
    open();
    await eveningSlot();
    for (let n = 2; n < 6; n++) fireEvent.click(screen.getByRole('button', { name: '人数を増やす' }));
    await screen.findByText('6名さまのご予約は、この画面ではお受けしていません。お手数ですが、お店へお電話でご相談ください。');
    await waitFor(() => expect(document.body.textContent).toContain('この人数はお店へお電話でご相談ください'));
    expect(document.body.textContent).not.toContain('満席');
    expect(document.body.textContent).not.toContain('休み');
    expect(screen.queryByRole('button', { name: /空いたら知らせる/ })).toBeNull();
    // 「ほかの日を選んでください」の系列店の案内を重ねない（レビュー2）。
    expect(document.body.textContent).not.toContain('案内できるお店の空き');
  });
  it('コースを選び直して枠が消えても（読み直し中も）、夜の枠でランチだけのコースを出さない（レビュー3）', async () => {
    answer = (date) => ({ slots: [slot(date, '12:00'), slot(date, '19:00')] });
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount, courseId) => ({
      success: true,
      data: { storeId: 'st', date, guestCount, cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60,
        slots: courseId === 'any' ? [slot(date, '12:00')] : [slot(date, '12:00'), slot(date, '19:00')] },
    }));
    open();
    fireEvent.click(await eveningSlot());
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByRole('heading', { name: 'コースを選んでください' });
    fireEvent.click(screen.getByRole('button', { name: /いつでものコース/ }));
    await waitFor(() => expect(seat.availability).toHaveBeenCalledWith('st', expect.any(String), 2, 'any'));
    await waitFor(() => expect(screen.getByRole('button', { name: /ディナーのコース/ })).toBeTruthy());
    expect(screen.queryByRole('button', { name: /ランチのコース/ })).toBeNull();
  });
  it('店が境目を変えた直後に仮押さえが 409（コースの時間帯）になったら、空きとコースを読み直して選び直してもらう（レビュー追加3）', async () => {
    open();
    fireEvent.click(await eveningSlot());
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByRole('heading', { name: 'コースを選んでください' });
    fireEvent.click(screen.getByRole('button', { name: /ディナーのコース/ }));
    // 店が「ディナーの始まり」を20:00にした：19:00 はランチになる。
    periodOf = (hm) => (hm < '20:00' ? 'lunch' : 'dinner');
    vi.mocked(seat.hold).mockRejectedValueOnce(Object.assign(new Error('API 409'), { status: 409, body: { success: false, error: 'course_period_unavailable' } }));
    const calls = vi.mocked(seat.availability).mock.calls.length;
    fireEvent.click(await screen.findByRole('button', { name: 'このコースで進む' }));
    await screen.findByText('このコースは選んだ時刻にはご用意していません。コースか時刻を選び直してください。');
    await waitFor(() => expect(vi.mocked(seat.availability).mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => expect(screen.getByRole('button', { name: /ランチのコース/ })).toBeTruthy());
    expect(screen.queryByRole('button', { name: /ディナーのコース/ })).toBeNull();
    expect(screen.getByRole('button', { name: /席のみ/ }).getAttribute('aria-pressed')).toBe('true');
  });
  it('今日の受付を締めた日は「受付終了」と出し、満席・キャンセル待ちを出さない', async () => {
    answer = (date) => date === '2026-10-07' ? { slots: [], unavailableReason: 'cutoff' } : { slots: [slot(date, '19:00')] };
    open();
    // 今日が選べないときは次の空いている日が選ばれる。今日の札は「満席」ではなく「終了」。
    await eveningSlot();
    await waitFor(() => expect(screen.getByRole('radio', { name: /10月7日（水）/ }).textContent).toContain('終了'));
    expect(document.body.textContent).not.toContain('案内できるお店の空き');
    expect(screen.getByRole('radio', { name: /10月7日（水）/ }).textContent).not.toContain('満席');
    expect(screen.getByRole('radio', { name: /10月7日（水）/ }).getAttribute('aria-label') ?? screen.getByRole('radio', { name: /10月7日（水）/ }).textContent).toContain('受付終了');
    expect(screen.queryByRole('button', { name: /空いたら知らせる/ })).toBeNull();
  });
});
