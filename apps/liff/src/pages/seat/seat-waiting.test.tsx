// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type {
  RestaurantCustomerBooking,
  RestaurantCustomerCourse,
  RestaurantCustomerSlot,
  RestaurantReferralCandidate,
} from '@line-crm/shared';

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => {
 const availability=vi.fn<(storeId:string,date:string,guestCount:number,courseId?:string|null)=>Promise<{success:true;data:import('@line-crm/shared').RestaurantCustomerAvailability}>>();
 return ({
  api: {
    customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountName: '然 - NEN -' } }),
    bookingSettings: vi.fn().mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: true }),
    seatWaitlists: vi.fn().mockResolvedValue({ waitlist: [] }),
    registerSeatWaitlist: vi.fn().mockResolvedValue({ id: 'wait-1' }),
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

const { restaurantBookingApi: seat, api } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');
const { default: SeatWaitlistSheet } = await import('../../components/seat-waitlist-sheet.js');

function slots(date: string): RestaurantCustomerSlot[] {
  return ['18:00', '19:00', '19:30'].map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    const openSlot = hm !== '19:30';
    return {
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(),
      available: openSlot,
      remainingTables: openSlot ? 3 : 0,
      seatTypes: ['table'],
    };
  });
}

function booking(overrides: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'bk-1',
    storeId: 'st',
    startsAt: new Date('2026-10-08T19:00:00+09:00').toISOString(),
    endsAt: new Date('2026-10-08T21:00:00+09:00').toISOString(),
    guestCount: 2,
    status: 'confirmed',
    version: 3,
    holdExpiresAt: null,
    note: null,
    customerPhone: null,
    seatType: 'table',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function open(entry = '/restaurant/reserve/tok?guestCount=2') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<SeatReserve />} />
      </Routes>
    </MemoryRouter>,
  );
}

const liff = (await import('@line/liff')).default;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));
  vi.mocked(liff.getProfile).mockResolvedValue({ displayName: '見本 太郎', userId: 'u-1' });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } } as never);
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountName: '然 - NEN -' } } as never);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: true });
  vi.mocked(api.seatWaitlists).mockResolvedValue({ waitlist: [] });
  vi.mocked(api.registerSeatWaitlist).mockResolvedValue({ id: 'wait-1' });
  vi.mocked(api.cancelSeatWaitlist).mockResolvedValue({ status: 'cancelled' });
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '然 - NEN - 本店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
    success: true,
    data: { storeId: 'st', date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('席の予約の待ち表示と体感速度', () => {
  it('取り消し中は送信中の面とボタンのくるくるで二度押しを防ぎ、成功時点で裏の読み直しを待たず面と窓を閉じて取り消し済みにする', async () => {
    const first = booking({ id: 'bk-1', startsAt: new Date('2026-10-08T19:00:00+09:00').toISOString() });
    const second = booking({ id: 'bk-2', startsAt: new Date('2026-10-09T19:00:00+09:00').toISOString(), guestCount: 4 });
    const cancelDeferred = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    const reloadDeferred = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    vi.mocked(seat.mine)
      .mockResolvedValueOnce({ success: true, data: [first, second] })
      .mockReturnValueOnce(reloadDeferred.promise);
    vi.mocked(seat.cancel).mockReturnValueOnce(cancelDeferred.promise);

    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    const firstCard = await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' });
    fireEvent.click(within(firstCard).getByRole('button', { name: '取り消す' }));

    const dialog = screen.getByRole('alertdialog');
    const confirmBtn = within(dialog).getByRole('button', { name: '取り消す' });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    expect(seat.cancel).toHaveBeenCalledTimes(1);
    expect(seat.cancel).toHaveBeenCalledWith('bk-1', 3);

    const overlay = document.querySelector('[data-liff-submitting-overlay]') as HTMLElement | null;
    expect(overlay).not.toBeNull();
    const statuses = screen.getAllByRole('status');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]!.getAttribute('aria-live')).toBe('polite');
    expect(statuses[0]!.querySelector('[data-liff-spinner]')).not.toBeNull();
    expect(statuses[0]!.textContent).toContain('ご予約を取り消しています…');
    expect(statuses[0]!.textContent).toContain('画面を閉じずにそのままお待ちください');

    const busyBtn = within(dialog).getByRole('button', { name: '取り消す' });
    expect(busyBtn.textContent).toBe('取り消す');
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true);
    expect(busyBtn.getAttribute('aria-busy')).toBe('true');
    expect(busyBtn.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      cancelDeferred.resolve({ success: true, data: { ...first, status: 'cancelled' } });
      await cancelDeferred.promise;
    });
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(seat.mine).toHaveBeenCalledTimes(2);
    const updatedCard = screen.getByRole('region', { name: '10月8日（木）19:00のご予約' });
    expect(updatedCard.textContent).toContain('2名・取り消し済み');
    expect(within(updatedCard).queryByRole('button', { name: '取り消す' })).toBeNull();
    expect(within(updatedCard).queryByRole('button', { name: '日時・人数を変更する' })).toBeNull();

    await act(async () => {
      reloadDeferred.resolve({ success: true, data: [{ ...first, status: 'cancelled' }, second] });
      await reloadDeferred.promise;
    });
    expect(screen.getByRole('region', { name: '10月8日（木）19:00のご予約' }).textContent).toContain('2名・取り消し済み');
    expect(screen.getByRole('region', { name: '10月9日（金）19:00のご予約' }).textContent).toContain('4名・予約済み');
  });

  it('取り消し後の裏の一覧読み直しに失敗しても、取り消し済みのまま保って読み直しを案内する', async () => {
    const first = booking({ id: 'bk-1' });
    const reloadDeferred = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    vi.mocked(seat.mine)
      .mockResolvedValueOnce({ success: true, data: [first] })
      .mockReturnValueOnce(reloadDeferred.promise)
      .mockResolvedValueOnce({ success: true, data: [{ ...first, status: 'cancelled' }] });
    vi.mocked(seat.cancel).mockResolvedValueOnce({ success: true, data: { ...first, status: 'cancelled' } });

    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    const card = await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' });
    fireEvent.click(within(card).getByRole('button', { name: '取り消す' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('region', { name: '10月8日（木）19:00のご予約' }).textContent).toContain('2名・取り消し済み');

    await act(async () => {
      reloadDeferred.reject(new Error('offline'));
      await reloadDeferred.promise.catch(() => undefined);
    });
    const keptCard = screen.getByRole('region', { name: '10月8日（木）19:00のご予約' });
    expect(keptCard.textContent).toContain('2名・取り消し済み');
    expect(within(keptCard).queryByRole('button', { name: '取り消す' })).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('最新の一覧を読み込めませんでした');
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.getByRole('region', { name: '10月8日（木）19:00のご予約' }).textContent).toContain('2名・取り消し済み');
  });

  it('古い一覧の応答が遅れて届いても、新しい予約一覧や取り消し済みの状態を上書きしない', async () => {
    const first = booking({ id: 'bk-1', startsAt: new Date('2026-10-08T19:00:00+09:00').toISOString() });
    const second = booking({ id: 'bk-2', startsAt: new Date('2026-10-09T19:00:00+09:00').toISOString(), guestCount: 3 });
    const added = booking({ id: 'bk-3', startsAt: new Date('2026-10-10T19:00:00+09:00').toISOString(), guestCount: 5 });
    const fourth = booking({ id: 'bk-4', startsAt: new Date('2026-10-11T19:00:00+09:00').toISOString(), guestCount: 6 });
    const staleAfterFirstCancel = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    const freshAfterSecondCancel = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();

    vi.mocked(seat.mine)
      .mockResolvedValueOnce({ success: true, data: [first, second] })
      .mockReturnValueOnce(staleAfterFirstCancel.promise)
      .mockReturnValueOnce(freshAfterSecondCancel.promise);
    vi.mocked(seat.cancel)
      .mockResolvedValueOnce({ success: true, data: { ...first, status: 'cancelled' } })
      .mockResolvedValueOnce({ success: true, data: { ...second, status: 'cancelled' } })
      .mockResolvedValueOnce({ success: true, data: { ...added, status: 'cancelled' } })
      .mockResolvedValueOnce({ success: true, data: { ...fourth, status: 'cancelled' } });

    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    const card1 = await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' });
    fireEvent.click(within(card1).getByRole('button', { name: '取り消す' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    const card2 = screen.getByRole('region', { name: '10月9日（金）19:00のご予約' });
    fireEvent.click(within(card2).getByRole('button', { name: '取り消す' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await act(async () => {
      freshAfterSecondCancel.resolve({ success: true, data: [added, fourth] });
      await freshAfterSecondCancel.promise;
    });
    expect(await screen.findByRole('region', { name: '10月10日（土）19:00のご予約' })).toBeTruthy();

    await act(async () => {
      staleAfterFirstCancel.resolve({ success: true, data: [second] });
      await staleAfterFirstCancel.promise;
    });
    expect(screen.getByRole('region', { name: '10月10日（土）19:00のご予約' }).textContent).toContain('5名・予約済み');
    expect(screen.getByRole('region', { name: '10月9日（金）19:00のご予約' }).textContent).toContain('3名・取り消し済み');

    const staleManualRetry = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    vi.mocked(seat.mine)
      .mockReset()
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(staleManualRetry.promise)
      .mockResolvedValueOnce({ success: true, data: [] });

    const card3 = screen.getByRole('region', { name: '10月10日（土）19:00のご予約' });
    fireEvent.click(within(card3).getByRole('button', { name: '取り消す' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' }));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
    const card4 = screen.getByRole('region', { name: '10月11日（日）19:00のご予約' });
    fireEvent.click(within(card4).getByRole('button', { name: '取り消す' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await act(async () => {
      staleManualRetry.resolve({ success: true, data: [fourth] });
      await staleManualRetry.promise;
    });
    expect(screen.getByRole('region', { name: '10月11日（日）19:00のご予約' }).textContent).toContain('6名・取り消し済み');
  });

  it('仮押さえ・新規確定・予約変更の送信中は画面の上に進行中の面を重ね、ボタンの文字を変えずにくるくるを出して二度押しを防ぐ', async () => {
    const holdDeferred = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    const confirmDeferred = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.hold).mockReturnValueOnce(holdDeferred.promise);
    vi.mocked(seat.confirm).mockReturnValueOnce(confirmDeferred.promise);

    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    const nextBtn = screen.getByRole('button', { name: 'この時刻で進む' });
    fireEvent.click(nextBtn);
    fireEvent.click(nextBtn);
    expect(seat.hold).toHaveBeenCalledTimes(1);

    const holdOverlay = document.querySelector('[data-liff-submitting-overlay]');
    expect(holdOverlay).not.toBeNull();
    const holdStatuses = screen.getAllByRole('status');
    expect(holdStatuses).toHaveLength(1);
    expect(holdStatuses[0]!.getAttribute('aria-live')).toBe('polite');
    expect(holdStatuses[0]!.querySelector('[data-liff-spinner]')).not.toBeNull();
    expect(holdStatuses[0]!.textContent).toContain('お席を確保しています…');
    expect(holdStatuses[0]!.textContent).toContain('画面を閉じずにそのままお待ちください');

    const holdBusy = screen.getByRole('button', { name: 'この時刻で進む' });
    expect(holdBusy.textContent).toBe('次へ');
    expect((holdBusy as HTMLButtonElement).disabled).toBe(true);
    expect(holdBusy.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      holdDeferred.resolve({
        success: true,
        data: booking({ id: 'h-1', status: 'pending', holdExpiresAt: new Date(Date.now() + 600000).toISOString() }),
      });
      await holdDeferred.promise;
    });

    await screen.findByText('ご予約の内容');
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    const submitBtn = screen.getByRole('button', { name: '予約を確定する' });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);
    expect(seat.confirm).toHaveBeenCalledTimes(1);

    const confirmStatuses = screen.getAllByRole('status');
    expect(confirmStatuses).toHaveLength(1);
    expect(confirmStatuses[0]!.getAttribute('aria-live')).toBe('polite');
    expect(confirmStatuses[0]!.textContent).toContain('ご予約を送信しています…');
    expect(confirmStatuses[0]!.textContent).toContain('画面を閉じずにそのままお待ちください');

    const confirmBusy = screen.getByRole('button', { name: '予約を確定する' });
    expect(confirmBusy.textContent).toBe('予約する');
    expect((confirmBusy as HTMLButtonElement).disabled).toBe(true);
    expect(confirmBusy.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      confirmDeferred.resolve({ success: true, data: booking({ id: 'h-1', status: 'confirmed', version: 4 }) });
      await confirmDeferred.promise;
    });
    await screen.findByText('ご予約を受け付けました');
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();

    cleanup();
    const existing = booking({ id: 'bk-change', version: 5 });
    const rescheduleDeferred = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [existing] });
    vi.mocked(seat.reschedule).mockReturnValueOnce(rescheduleDeferred.promise);

    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変更する' }));
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    const changeBtn = await screen.findByRole('button', { name: 'この内容に変更する' });
    fireEvent.click(changeBtn);
    fireEvent.click(changeBtn);
    expect(seat.reschedule).toHaveBeenCalledTimes(1);

    const changeStatuses = screen.getAllByRole('status');
    expect(changeStatuses).toHaveLength(1);
    expect(changeStatuses[0]!.textContent).toContain('ご予約を変更しています…');
    expect(changeStatuses[0]!.textContent).toContain('画面を閉じずにそのままお待ちください');

    const changeBusy = screen.getByRole('button', { name: 'この内容に変更する' });
    expect(changeBusy.textContent).toBe('この内容に変更する');
    expect((changeBusy as HTMLButtonElement).disabled).toBe(true);
    expect(changeBusy.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      rescheduleDeferred.resolve({ success: true, data: booking({ id: 'bk-change', status: 'confirmed', version: 6 }) });
      await rescheduleDeferred.promise;
    });
    await screen.findByText('ご予約を変更しました');
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
  });

  it('送信中の面は3秒を超えると混み合いの案内に切り替わり、閉じて再度開いたときは初期の案内から始まる', async () => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-07T00:00:00Z'));

    const firstHold = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    const secondHold = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.hold)
      .mockReturnValueOnce(firstHold.promise)
      .mockReturnValueOnce(secondHold.promise);

    open();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));

    expect(screen.getByRole('status').hasAttribute('aria-busy')).toBe(false);
    expect(document.querySelector('[data-liff-submitting-overlay]')?.hasAttribute('aria-busy')).toBe(false);
    expect(screen.getByRole('status').textContent).toContain('お席を確保しています…');
    expect(screen.getByRole('status').textContent).toContain('画面を閉じずにそのままお待ちください');
    expect(screen.queryByText('混み合っています。もう少しお待ちください')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByRole('status').textContent).toContain('画面を閉じずにそのままお待ちください');
    expect(screen.queryByText('混み合っています。もう少しお待ちください')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toContain('混み合っています。もう少しお待ちください');
    expect(screen.queryByText('画面を閉じずにそのままお待ちください')).toBeNull();

    await act(async () => {
      firstHold.reject(Object.assign(new Error('API 500'), { status: 500 }));
      await firstHold.promise.catch(() => undefined);
    });
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('送信できませんでした');
    expect(vi.getTimerCount()).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    expect(screen.getByRole('status').textContent).toContain('画面を閉じずにそのままお待ちください');
    expect(screen.queryByText('混み合っています。もう少しお待ちください')).toBeNull();

    await act(async () => {
      secondHold.reject(Object.assign(new Error('API 500'), { status: 500 }));
      await secondHold.promise.catch(() => undefined);
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('仮押さえ・確定・変更・取り消しが失敗したときは送信中の面を閉じてエラーを表示し、面が出ている間は下の操作を受け付けない', async () => {
    const confirmFail = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.hold).mockResolvedValueOnce({
      success: true,
      data: booking({ id: 'h-err', status: 'pending', holdExpiresAt: new Date(Date.now() + 600000).toISOString() }),
    });
    vi.mocked(seat.confirm).mockReturnValueOnce(confirmFail.promise);

    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));

    const confirmOverlay = document.querySelector('[data-liff-submitting-overlay]') as HTMLElement;
    expect(confirmOverlay).not.toBeNull();
    expect(document.activeElement).toBe(confirmOverlay);
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(confirmOverlay);

    // 確定の 500 は届いたか分からない。予約の一覧も読めない時は「送信できませんでした」と言い切らない。
    vi.mocked(seat.mine).mockRejectedValueOnce(Object.assign(new Error('API 500'), { status: 500 }));
    await act(async () => {
      confirmFail.reject(Object.assign(new Error('API 500'), { status: 500 }));
      await confirmFail.promise.catch(() => undefined);
    });
    await waitFor(() => expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull());
    expect(screen.getByRole('alert').textContent).toContain('ご予約を受け付けたか確認できませんでした');

    cleanup();
    const existing = booking({ id: 'bk-err', version: 4 });
    const rescheduleFail = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    const cancelFail = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [existing] });
    vi.mocked(seat.reschedule).mockReturnValueOnce(rescheduleFail.promise);
    vi.mocked(seat.cancel).mockReturnValueOnce(cancelFail.promise);

    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    const card = await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' });
    fireEvent.click(within(card).getByRole('button', { name: '取り消す' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }));

    const cancelOverlay = document.querySelector('[data-liff-submitting-overlay]') as HTMLElement;
    expect(cancelOverlay).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeTruthy();

    await act(async () => {
      cancelFail.reject(Object.assign(new Error('API 500'), { status: 500 }));
      await cancelFail.promise.catch(() => undefined);
    });
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    expect(within(screen.getByRole('alertdialog')).getByRole('alert').textContent).toContain('送信できませんでした');
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();

    fireEvent.click(within(screen.getByRole('region', { name: '10月8日（木）19:00のご予約' })).getByRole('button', { name: '日時・人数を変更する' }));
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'この内容に変更する' }));
    expect(document.querySelector('[data-liff-submitting-overlay]')?.textContent).toContain('ご予約を変更しています…');

    await act(async () => {
      rescheduleFail.reject(Object.assign(new Error('API 500'), { status: 500 }));
      await rescheduleFail.promise.catch(() => undefined);
    });
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('送信できませんでした');
  });

  it('初回読み込みはコース・空き・予約一覧を並列に始め、履歴を開いた直後に空表示を誤表示しない', async () => {
    const coursesDeferred = deferred<{ success: true; data: RestaurantCustomerCourse[] }>();
    const mineDeferred = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    vi.mocked(seat.courses).mockReturnValueOnce(coursesDeferred.promise);
    vi.mocked(seat.mine).mockReturnValueOnce(mineDeferred.promise);

    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    await waitFor(() => expect(seat.availability).toHaveBeenCalled());
    expect(seat.mine).toHaveBeenCalledWith('st');

    await act(async () => {
      coursesDeferred.resolve({ success: true, data: [] });
      mineDeferred.resolve({ success: true, data: [] });
      await Promise.all([coursesDeferred.promise, mineDeferred.promise]);
    });
    await screen.findByText('これからのご予約はありません。');

    cleanup();
    const openMineDeferred = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    vi.mocked(seat.courses).mockResolvedValueOnce({ success: true, data: [] });
    vi.mocked(seat.hold).mockResolvedValueOnce({
      success: true,
      data: booking({ id: 'h-2', status: 'pending', holdExpiresAt: new Date(Date.now() + 600000).toISOString() }),
    });
    vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: booking({ id: 'h-2', status: 'confirmed' }) });
    vi.mocked(seat.mine).mockReturnValueOnce(openMineDeferred.promise);

    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: '予約を確定する' }));
    fireEvent.click(await screen.findByRole('button', { name: '予約を変更する・取り消す' }));

    expect(await screen.findByRole('heading', { name: 'ご予約の変更・取り消し' })).toBeTruthy();
    expect(screen.queryByText('これからのご予約はありません。')).toBeNull();
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      openMineDeferred.resolve({ success: true, data: [booking({ id: 'h-2' })] });
      await openMineDeferred.promise;
    });
    expect(await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' })).toBeTruthy();
  });

  it('空いたら知らせるシートの確認・登録・取り消しでくるくると進行文言を出し、二度押しを防ぐ', async () => {
    const loadWaitlist = deferred<{ waitlist: never[] }>();
    const registerDeferred = deferred<{ id: string }>();
    const cancelDeferred = deferred<{ status: 'cancelled' }>();
    vi.mocked(api.seatWaitlists).mockReturnValueOnce(loadWaitlist.promise);
    vi.mocked(api.registerSeatWaitlist).mockReturnValueOnce(registerDeferred.promise);
    vi.mocked(api.cancelSeatWaitlist).mockReturnValueOnce(cancelDeferred.promise);

    render(
      <SeatWaitlistSheet
        storeId="st"
        storeName="本店"
        timeZone="Asia/Tokyo"
        date="2026-10-08"
        slots={[
          {
            startsAt: '2026-10-08T10:30:00.000Z',
            endsAt: '2026-10-08T12:30:00.000Z',
            available: false,
            remainingTables: 0,
            seatTypes: [],
          },
        ]}
        guestCount={2}
        onClose={() => {}}
      />,
    );

    const checkingBtn = screen.getByRole('button', { name: '確認しています…' });
    expect((checkingBtn as HTMLButtonElement).disabled).toBe(true);
    expect(checkingBtn.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      loadWaitlist.resolve({ waitlist: [] });
      await loadWaitlist.promise;
    });

    fireEvent.click(await screen.findByRole('button', { name: '19:30' }));
    const registerBtn = screen.getByRole('button', { name: '1件を登録する' });
    fireEvent.click(registerBtn);
    fireEvent.click(registerBtn);
    expect(api.registerSeatWaitlist).toHaveBeenCalledTimes(1);

    const registeringBtn = screen.getByRole('button', { name: '登録しています…' });
    expect((registeringBtn as HTMLButtonElement).disabled).toBe(true);
    expect(registeringBtn.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      registerDeferred.resolve({ id: 'wait-1' });
      await registerDeferred.promise;
    });
    await screen.findByText('登録しました。空いたらLINEで知らせます。');

    const cancelBtn = screen.getByRole('button', { name: '取り消す' });
    fireEvent.click(cancelBtn);
    fireEvent.click(cancelBtn);
    expect(api.cancelSeatWaitlist).toHaveBeenCalledTimes(1);

    const cancellingBtn = screen.getByRole('button', { name: '取り消しています…' });
    expect((cancellingBtn as HTMLButtonElement).disabled).toBe(true);
    expect(cancellingBtn.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      cancelDeferred.resolve({ status: 'cancelled' });
      await cancelDeferred.promise;
    });
    await screen.findByText('取り消しました。');
  });

  it('系列店の案内で読み込み中・再読み込み・店への移動にくるくると進行文言を出し、押した店だけを移動中にする', async () => {
    const candidates: RestaurantReferralCandidate[] = [
      { storeId: 'east', storeName: '東口店', distanceKm: 0.8, startsAt: '2026-10-07T09:00:00.000Z', endsAt: '2026-10-07T11:00:00.000Z', bookingUrl: 'https://liff.line.me/east' },
      { storeId: 'west', storeName: '西口店', distanceKm: 1.5, startsAt: '2026-10-07T09:30:00.000Z', endsAt: '2026-10-07T11:30:00.000Z', bookingUrl: 'https://liff.line.me/west' },
    ];
    const initialReferrals = deferred<{ success: true; data: RestaurantReferralCandidate[] }>();
    const retryReferrals = deferred<{ success: true; data: RestaurantReferralCandidate[] }>();
    const moveDeferred = deferred<{ success: true; data: { bookingUrl: string } }>();
    vi.mocked(seat.referrals)
      .mockReturnValueOnce(initialReferrals.promise)
      .mockReturnValueOnce(retryReferrals.promise);
    vi.mocked(seat.referral).mockReturnValueOnce(moveDeferred.promise);

    open();
    const referralRegion = await screen.findByRole('region', { name: '系列店の案内' });
    expect(within(referralRegion).getByRole('status').querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      initialReferrals.reject(new Error('offline'));
      await initialReferrals.promise.catch(() => undefined);
    });

    const retryBtn = await within(referralRegion).findByRole('button', { name: 'もう一度読み込む' });
    fireEvent.click(retryBtn);
    fireEvent.click(retryBtn);
    expect(seat.referrals).toHaveBeenCalledTimes(2);
    const retryingBtn = within(referralRegion).getByRole('button', { name: '読み込んでいます…' });
    expect((retryingBtn as HTMLButtonElement).disabled).toBe(true);
    expect(retryingBtn.querySelector('[data-liff-spinner]')).not.toBeNull();

    await act(async () => {
      retryReferrals.resolve({ success: true, data: candidates });
      await retryReferrals.promise;
    });

    const moveButtons = await within(referralRegion).findAllByRole('button', { name: 'この店で予約する' });
    expect(moveButtons).toHaveLength(2);
    fireEvent.click(moveButtons[0]!);
    fireEvent.click(moveButtons[0]!);
    expect(seat.referral).toHaveBeenCalledTimes(1);

    const movingBtn = within(referralRegion).getByRole('button', { name: '移動しています…' });
    expect((movingBtn as HTMLButtonElement).disabled).toBe(true);
    expect(movingBtn.querySelector('[data-liff-spinner]')).not.toBeNull();
    const otherBtn = within(referralRegion).getByRole('button', { name: 'この店で予約する' });
    expect((otherBtn as HTMLButtonElement).disabled).toBe(true);
    expect(otherBtn.querySelector('[data-liff-spinner]')).toBeNull();

    await act(async () => {
      moveDeferred.reject(new Error('offline'));
      await moveDeferred.promise.catch(() => undefined);
    });
  });
});
