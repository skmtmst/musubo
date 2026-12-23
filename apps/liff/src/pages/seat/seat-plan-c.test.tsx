import SeatPick from './seat-pick.js';
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { CustomerSeatWaitlist, RestaurantCustomerBooking, RestaurantCustomerSlot } from '@line-crm/shared';

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎', userId: 'u-1' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => {
 const availability=vi.fn<(storeId:string,date:string,guestCount:number,courseId?:string|null)=>Promise<{success:true;data:import('@line-crm/shared').RestaurantCustomerAvailability}>>();
 return ({
  api: {
    customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountName: 'THE SHED' } }),
    bookingSettings: vi.fn().mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: true }),
    seatWaitlists: vi.fn().mockResolvedValue({ waitlist: [] }),
    registerSeatWaitlist: vi.fn(),
    cancelSeatWaitlist: vi.fn().mockResolvedValue({ status: 'cancelled' }),
  },
  restaurantBookingApi: {
    link: vi.fn(),
    menu: vi.fn(),
    courses: vi.fn().mockResolvedValue({ success: true, data: [] }),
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

const liff = (await import('@line/liff')).default;
const { restaurantBookingApi: seat, api } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');

type PeriodSlot = RestaurantCustomerSlot & { servicePeriod?: 'lunch' | 'dinner' | null };

function makeSlot(date: string, hm: string, available: boolean, servicePeriod: 'lunch' | 'dinner' | null = null): PeriodSlot {
  const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
  return {
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(),
    available,
    remainingTables: available ? 3 : 0,
    seatTypes: available ? ['table'] : [],
    servicePeriod,
  };
}

function open(entry = '/restaurant/reserve/tok?guestCount=6') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<SeatReserve />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T00:00:00Z'));
  vi.mocked(liff.getProfile).mockResolvedValue({ displayName: '見本 太郎', userId: 'u-1' });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } } as never);
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountName: 'THE SHED' } } as never);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: true });
  vi.mocked(api.seatWaitlists).mockResolvedValue({ waitlist: [] });
  vi.mocked(api.registerSeatWaitlist).mockImplementation(async ({ starts_at }) => ({ id: `wait-${starts_at}` }));
  vi.mocked(api.cancelSeatWaitlist).mockResolvedValue({ status: 'cancelled' });
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: 'THE SHED', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('案C：お客さまの飲食店予約の時刻選びと空いたら知らせる窓', () => {
  it('一部空いている日は週の帯に残り数を出し、ランチ／ディナー切り替えで空いている時刻だけ並べ、1行の待ち入口を出す', async () => {
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => {
      if (date === '2026-12-23') {
        return {
          success: true,
          data: { storeId: 'st', date, guestCount, slots: [], unavailableReason: 'regular_closed', cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
        };
      }
      if (date !== '2026-12-28') {
        return {
          success: true,
          data: {
            storeId: 'st',
            date,
            guestCount,
            slots: [makeSlot(date, '12:00', false, 'lunch'), makeSlot(date, '18:00', false, 'dinner')],
            unavailableReason: 'full',
            cancelDeadlineMinutesBefore: 120,
            cutoffMinutesBefore: 60,
          },
        };
      }
      const lunch = ['11:00', '11:30', '12:00'].map((hm) => makeSlot(date, hm, false, 'lunch'));
      const dinnerFull = ['17:00', '18:00', '19:00', '20:00'].map((hm) => makeSlot(date, hm, false, 'dinner'));
      const dinnerOpen = ['21:00', '21:15', '21:30', '21:45', '22:00'].map((hm) => makeSlot(date, hm, true, 'dinner'));
      return {
        success: true,
        data: { storeId: 'st', date, guestCount, slots: [...lunch, ...dinnerFull, ...dinnerOpen], cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
      };
    });
    vi.mocked(seat.hold).mockResolvedValue({
      success: true,
      data: {
        id: 'h-1',
        storeId: 'st',
        startsAt: new Date('2026-12-28T21:00:00+09:00').toISOString(),
        endsAt: new Date('2026-12-28T23:00:00+09:00').toISOString(),
        guestCount: 6,
        status: 'pending',
        version: 1,
        holdExpiresAt: new Date(Date.now() + 600000).toISOString(),
        note: null,
        customerPhone: null,
        seatType: 'table',
      } satisfies RestaurantCustomerBooking,
    });

    open('/restaurant/reserve/tok?guestCount=6&date=2026-12-28');

    const dayStrip = await screen.findByRole('radiogroup', { name: '日にち' });
    await waitFor(() => expect(within(dayStrip).getByRole('radio', { name: /12月28日/ }).textContent).toContain('残り5'));
    expect(within(dayStrip).getByRole('radio', { name: /12月22日/ }).textContent).toContain('満席');
    expect(within(dayStrip).getByRole('radio', { name: /12月23日/ }).textContent).toContain('休み');

    const periodTabs = screen.getByRole('tablist', { name: '時間帯' });
    const lunchTab = within(periodTabs).getByRole('tab', { name: /ランチ/ });
    const dinnerTab = within(periodTabs).getByRole('tab', { name: /ディナー/ });
    expect(lunchTab.textContent).toContain('満席');
    expect(dinnerTab.textContent).toContain('空き 5');
    expect(dinnerTab.getAttribute('aria-selected')).toBe('true');

    const timeGroup = screen.getByRole('radiogroup', { name: '時刻' });
    const timeRadios = within(timeGroup).getAllByRole('radio');
    expect(timeRadios.map((el) => el.textContent)).toEqual(['21:00', '21:15', '21:30', '21:45', '22:00']);
    expect(screen.queryByRole('radio', { name: /19:00/ })).toBeNull();
    expect(screen.queryByText(/は満席です/)).toBeNull();
    expect(screen.queryByRole('button', { name: /19:00 空いたら知らせる/ })).toBeNull();
    expect(screen.getByRole('button', { name: /ほかの時刻が空いたら知らせる/ })).toBeTruthy();
    expect(screen.getByText(/12\/23（水）は定休日.*のため選べません/).className).toContain('sr-only');

    fireEvent.click(screen.getByRole('radio', { name: '21:00 空きあり' }));
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', false);

    fireEvent.click(lunchTab);
    expect(lunchTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByRole('radiogroup', { name: '時刻' })).toBeNull();
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', true);

    fireEvent.click(dinnerTab);
    expect(screen.getByRole('radio', { name: '21:00 空きあり' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('radio', { name: '21:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
  });

  it('営業時間の区切りが無い店（servicePeriod が無い枠）ではランチ／ディナーの切り替えを出さず1列で並べる', async () => {
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
      success: true,
      data: {
        storeId: 'st',
        date,
        guestCount,
        slots: [
          makeSlot(date, '14:00', true, null),
          makeSlot(date, '15:00', false, null),
          makeSlot(date, '16:00', true, null),
          makeSlot(date, '18:00', true, null),
        ],
        cancelDeadlineMinutesBefore: 120,
        cutoffMinutesBefore: 60,
      },
    }));

    open('/restaurant/reserve/tok?guestCount=2&date=2026-12-28');
    const timeGroup = await screen.findByRole('radiogroup', { name: '時刻' });
    expect(screen.queryByRole('tablist', { name: '時間帯' })).toBeNull();
    expect(within(timeGroup).getAllByRole('radio').map((el) => el.textContent)).toEqual(['14:00', '16:00', '18:00']);
    expect(screen.getByRole('button', { name: /ほかの時刻が空いたら知らせる/ })).toBeTruthy();
  });

  it('全部満席の日は時刻表を出さず満席カードと近い空き日3件を出し、押すとその日へ移り、下の文も重複しない', async () => {
    const openByDate: Record<string, string[]> = {
      '2026-12-25': ['17:00', '18:00'],
      '2026-12-26': ['11:30', '12:00'],
      '2026-12-27': ['18:30'],
      '2026-12-28': ['19:00'],
    };
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => {
      const opens = openByDate[date];
      if (opens) {
        return {
          success: true,
          data: {
            storeId: 'st',
            date,
            guestCount,
            slots: opens.map((hm) => makeSlot(date, hm, true, hm < '15:00' ? 'lunch' : 'dinner')),
            cancelDeadlineMinutesBefore: 120,
            cutoffMinutesBefore: 60,
          },
        };
      }
      return {
        success: true,
        data: {
          storeId: 'st',
          date,
          guestCount,
          slots: [makeSlot(date, '12:00', false, 'lunch'), makeSlot(date, '19:00', false, 'dinner')],
          unavailableReason: 'full',
          cancelDeadlineMinutesBefore: 120,
          cutoffMinutesBefore: 60,
        },
      };
    });

    open('/restaurant/reserve/tok?guestCount=6&date=2026-12-24');

    expect(await screen.findByText('12月24日（木）は満席です')).toBeTruthy();
    expect(screen.getByText('6名さまで空いている時刻がありません')).toBeTruthy();
    expect(screen.queryByRole('radiogroup', { name: '時刻' })).toBeNull();
    expect(screen.getByRole('button', { name: '空いたら知らせてもらう' })).toBeTruthy();

    expect(screen.getByText('近い日なら空いています')).toBeTruthy();
    const near25 = await screen.findByRole('button', { name: /12\/25（金）.*17:00〜/ });
    const near26 = screen.getByRole('button', { name: /12\/26（土）.*11:30〜/ });
    const near27 = screen.getByRole('button', { name: /12\/27（日）.*18:30〜/ });
    expect(near25).toBeTruthy();
    expect(near26).toBeTruthy();
    expect(near27).toBeTruthy();
    expect(screen.queryByRole('button', { name: /12\/28（月）/ })).toBeNull();
    expect(screen.queryByText(/案内できるお店の空きがありません/)).toBeNull();
    expect(screen.queryByText(/ほかの日を選んでください/)).toBeNull();
    expect(screen.getByText(/12\/23（水）は満席のため選べません/).className).toContain('sr-only');

    fireEvent.click(near25);
    expect(await screen.findByRole('radio', { name: '17:00 空きあり' })).toBeTruthy();
    expect(screen.getByLabelText('日にちを選ぶ').parentElement?.textContent).toContain('12月25日（金）');
  });

  it('空いている近い日が1つも無いときは「近い日なら空いています」を出さない', async () => {
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
      success: true,
      data: {
        storeId: 'st',
        date,
        guestCount,
        slots: [makeSlot(date, '19:00', false, 'dinner')],
        unavailableReason: 'full',
        cancelDeadlineMinutesBefore: 120,
        cutoffMinutesBefore: 60,
      },
    }));

    open('/restaurant/reserve/tok?guestCount=4&date=2026-12-24');
    expect(await screen.findByText('12月24日（木）は満席です')).toBeTruthy();
    expect(screen.queryByText('近い日なら空いています')).toBeNull();
  });

  it('知らせる窓は15分刻みの店だけ30分おきに間引いて「すべての時刻を見る」を出し、登録済み件数を引いた残り枠までまとめて登録できる', async () => {
    const existingOtherDay: CustomerSeatWaitlist = {
      id: 'existing-1',
      store_id: 'st',
      store_name: 'THE SHED',
      guest_count: 6,
      starts_at: '2026-12-29T10:00:00.000Z',
      ends_at: '2026-12-29T12:00:00.000Z',
      status: 'waiting',
      hold_expires_at: null,
      hold_minutes: 30,
      created_at: '2026-12-22T00:00:00.000Z',
    };
    vi.mocked(api.seatWaitlists).mockResolvedValueOnce({ waitlist: [existingOtherDay] });

    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
      success: true,
      data: {
        storeId: 'st',
        date,
        guestCount,
        slots: [
          makeSlot(date, '11:00', false, 'lunch'),
          makeSlot(date, '11:15', false, 'lunch'),
          makeSlot(date, '11:30', false, 'lunch'),
          makeSlot(date, '17:00', false, 'dinner'),
          makeSlot(date, '17:15', false, 'dinner'),
          makeSlot(date, '17:30', false, 'dinner'),
          makeSlot(date, '18:30', false, 'dinner'),
          makeSlot(date, '19:00', false, 'dinner'),
        ],
        unavailableReason: 'full',
        cancelDeadlineMinutesBefore: 120,
        cutoffMinutesBefore: 60,
      },
    }));

    open('/restaurant/reserve/tok?guestCount=6&date=2026-12-28');
    fireEvent.click(await screen.findByRole('button', { name: '空いたら知らせてもらう' }));

    const dialog = (await screen.findByRole('heading', { name: '空いたら知らせる' })).closest<HTMLElement>('[role="dialog"]')!;
    await within(dialog).findByText('ランチ');
    expect(within(dialog).getByText('ディナー')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '11:00' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '11:15' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '17:15' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'すべての時刻を見る' }));
    expect(within(dialog).getByRole('button', { name: '11:15' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '17:15' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'すべての時刻を見る' })).toBeNull();
    expect(within(dialog).getByText('0 / 2')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '18:30' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '19:00' }));
    expect(within(dialog).getByText('2 / 2')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: '17:00' }) as HTMLButtonElement).disabled).toBe(true);

    let resolveFirst!: (v: { id: string }) => void;
    vi.mocked(api.registerSeatWaitlist)
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce({ id: 'wait-1900' });

    const submitBtn = within(dialog).getByRole('button', { name: '2件を登録する' });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    const busyBtn = within(dialog).getByRole('button', { name: '登録しています…' });
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true);
    expect(busyBtn.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      resolveFirst({ id: 'wait-1830' });
    });
    expect(await within(dialog).findByText('登録しました。空いたらLINEで知らせます。')).toBeTruthy();
    expect(api.registerSeatWaitlist).toHaveBeenCalledTimes(2);
    expect(api.registerSeatWaitlist).toHaveBeenNthCalledWith(1, {
      store_id: 'st',
      guest_count: 6,
      starts_at: new Date('2026-12-28T18:30:00+09:00').toISOString(),
    });
    expect(api.registerSeatWaitlist).toHaveBeenNthCalledWith(2, {
      store_id: 'st',
      guest_count: 6,
      starts_at: new Date('2026-12-28T19:00:00+09:00').toISOString(),
    });
  });

  it('30分刻みの店では知らせる窓に「すべての時刻を見る」を出さない', async () => {
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
      success: true,
      data: {
        storeId: 'st',
        date,
        guestCount,
        slots: [
          makeSlot(date, '18:00', false, null),
          makeSlot(date, '18:30', false, null),
          makeSlot(date, '19:00', false, null),
        ],
        unavailableReason: 'full',
        cancelDeadlineMinutesBefore: 120,
        cutoffMinutesBefore: 60,
      },
    }));

    open('/restaurant/reserve/tok?guestCount=2&date=2026-12-28');
    fireEvent.click(await screen.findByRole('button', { name: '空いたら知らせてもらう' }));
    const dialog = (await screen.findByRole('heading', { name: '空いたら知らせる' })).closest<HTMLElement>('[role="dialog"]')!;
    expect(await within(dialog).findByRole('button', { name: '18:00' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '18:30' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '19:00' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'すべての時刻を見る' })).toBeNull();
    expect(within(dialog).queryByText('ランチ')).toBeNull();
    expect(within(dialog).queryByText('ディナー')).toBeNull();
  });

  it('まとめ登録の一部が失敗しても全件を試して時刻ごとに結果を出し、登録できた分を反映し、同ティック再入の二度押しも防ぐ', async () => {
    vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
      success: true,
      data: {
        storeId: 'st',
        date,
        guestCount,
        slots: [
          makeSlot(date, '18:00', false, 'dinner'),
          makeSlot(date, '18:30', false, 'dinner'),
          makeSlot(date, '19:00', false, 'dinner'),
        ],
        unavailableReason: 'full',
        cancelDeadlineMinutesBefore: 120,
        cutoffMinutesBefore: 60,
      },
    }));

    let resolveFirst!: (v: { id: string }) => void;
    vi.mocked(api.registerSeatWaitlist)
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockRejectedValueOnce(Object.assign(new Error('API 409'), { status: 409, body: { error: 'slot_not_full' } }))
      .mockResolvedValueOnce({ id: 'wait-1900' });

    open('/restaurant/reserve/tok?guestCount=4&date=2026-12-28');
    fireEvent.click(await screen.findByRole('button', { name: '空いたら知らせてもらう' }));
    const dialog = (await screen.findByRole('heading', { name: '空いたら知らせる' })).closest<HTMLElement>('[role="dialog"]')!;

    fireEvent.click(await within(dialog).findByRole('button', { name: '18:00' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '18:30' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '19:00' }));

    const submitBtn = within(dialog).getByRole('button', { name: '3件を登録する' });
    let reentered = false;
    submitBtn.addEventListener('click', () => {
      if (!reentered) {
        reentered = true;
        submitBtn.click();
      }
    });
    fireEvent.click(submitBtn);
    expect(api.registerSeatWaitlist).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst({ id: 'wait-1800' });
    });

    const alert = await within(dialog).findByRole('alert');
    expect(api.registerSeatWaitlist).toHaveBeenCalledTimes(3);
    expect(alert.textContent).toContain('18:00・19:00 は登録しました。');
    expect(alert.textContent).toContain('18:30 は登録できませんでした');
    expect(alert.textContent).not.toContain('変更できませんでした');
    expect(within(dialog).getByText('18:00（4名）')).toBeTruthy();
    expect(within(dialog).getByText('19:00（4名）')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: '18:00' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '19:00' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: '18:30' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(dialog).getByRole('button', { name: '1件を登録する' })).toBeTruthy();
  });
});

it.each([1,5,6])('空いている時刻が%s個の帯は少数だけ残り数を示す',async count=>{
 const date='2026-12-28';
 for(const includesFull of [false,true]){
  const slots=Array.from({length:count},(_,i)=>makeSlot(date,`${12+Math.floor(i/2)}:${i%2?'30':'00'}`,true));
  if(includesFull)slots.push(makeSlot(date,'19:00',false));
  const view=render(<SeatPick timeZone="Asia/Tokyo" today="2026-12-22" strip={[date]} band={[date]} reveal={0} onVisibleStart={() => {}} onNeedDays={() => {}} days={{[date]:slots}} guestCount={2} date={date} startsAt={null} error={null} onGuest={()=>{}} onDate={()=>{}} onTime={()=>{}} onRetry={()=>{}}/>);
  const day=within(screen.getByRole('radiogroup',{name:'日にち'})).getByRole('radio');
  expect(day.textContent).toContain(count<=5?`残り${count}`:'空き');
  if(count>=6)expect(day.textContent).not.toContain('残り');
  view.unmount();
 }
});
