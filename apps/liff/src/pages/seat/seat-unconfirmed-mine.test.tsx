// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { RestaurantCustomerBooking, RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 席の予約で「予約の一覧（?view=mine）」から開いた時の控えの照合・一覧の再取得と、
 * 同じ端末で複数画面を開いた時の控えの共有を確かめる試験。
 */

configure({ asyncUtilTimeout: 15000 });
vi.setConfig({ testTimeout: 60000 });

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => {
  const availability = vi.fn<
    (storeId: string, date: string, guestCount: number, courseId?: string | null) => Promise<{
      success: true;
      data: import('@line-crm/shared').RestaurantCustomerAvailability;
    }>
  >();
  return {
    api: {
      customerLook: vi.fn(),
      liffConfig: vi.fn(),
      bookingSettings: vi.fn(),
      seatWaitlists: vi.fn(),
      registerSeatWaitlist: vi.fn(),
      cancelSeatWaitlist: vi.fn(),
    },
    restaurantBookingApi: {
      link: vi.fn(),
      menu: vi.fn(),
      courses: vi.fn(),
      referrals: vi.fn(),
      referral: vi.fn(),
      availabilityWeek: vi.fn(async (storeId: string, dates: string[], guestCount: number, courseId?: string | null) => ({
        success: true as const,
        data: await Promise.all(dates.map((date) => availability(storeId, date, guestCount, courseId).then((r) => r.data))),
      })),
      availability,
      hold: vi.fn(),
      mine: vi.fn(),
      confirm: vi.fn(),
      cancel: vi.fn(),
      reschedule: vi.fn(),
    },
  };
});
vi.mock('../../lib/user-message.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});

const { restaurantBookingApi: seat, api } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');
const { setLiffContext } = await import('../../lib/liff-auth.js');
const {
  SEAT_UNCONFIRMED_STORAGE_KEY,
  SEAT_UNCONFIRMED_TEXT,
  rememberUnconfirmedHold,
  storedUnconfirmedEntry,
} = await import('../../lib/seat-unconfirmed.js');

const storedUnconfirmedHold = async (storeId: string, now?: number) => (await storedUnconfirmedEntry(storeId, now))?.holdId ?? null;
const NOW = Date.parse('2026-10-07T00:00:00Z');

function slots(date: string): RestaurantCustomerSlot[] {
  return ['18:00', '19:00'].map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    return { startsAt, endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(), available: true, remainingTables: 3, seatTypes: ['table'] };
  });
}

function booking(overrides: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'h-1',
    storeId: 'st',
    startsAt: new Date('2026-10-07T19:00:00+09:00').toISOString(),
    endsAt: new Date('2026-10-07T21:00:00+09:00').toISOString(),
    guestCount: 2,
    status: 'pending',
    version: 1,
    holdExpiresAt: new Date(NOW + 600000).toISOString(),
    note: null,
    customerPhone: null,
    seatType: 'table',
    ...overrides,
  };
}

type State = 'held' | 'confirmed' | 'cancelled' | 'expired';
function rowFor(state: State): RestaurantCustomerBooking {
  if (state === 'held') return booking({ version: 2, holdExpiresAt: new Date(NOW + 600000).toISOString(), holdState: 'held' });
  if (state === 'confirmed') return booking({ status: 'confirmed', version: 2, holdExpiresAt: null });
  if (state === 'cancelled') return booking({ status: 'cancelled', version: 2, holdExpiresAt: null });
  return booking({ holdState: 'expired' });
}

function err(status: number) {
  return Object.assign(new Error(`API ${status}`), { status, body: { success: false } });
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

function open(entry = '/restaurant/reserve/tok?view=mine&guestCount=2') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<SeatReserve />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  window.localStorage.clear();
  setLiffContext({ liffId: 'liff', lineUserId: 'U-1', idToken: 'fixture' });
  vi.clearAllMocks();
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } } as never);
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountName: '見本 アカウント' } } as never);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_show_full_slots: false, liff_waitlist_enabled: false, booking_window_days: 30 } as never);
  vi.mocked(api.seatWaitlists).mockResolvedValue({ waitlist: [] } as never);
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '見本 銀座店', timezone: 'Asia/Tokyo' } } as never);
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.availability).mockImplementation(async (storeId, date, guestCount) => ({
    success: true,
    data: { storeId, date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
  }));
  vi.mocked(seat.hold).mockResolvedValue({ success: true, data: booking() });
  vi.mocked(seat.cancel).mockResolvedValue({ success: true, data: rowFor('cancelled') });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('?view=mine から開いた時の照合と一覧の再取得', () => {
  it('受付済みの時は、一覧の再取得が完了して確定として出るまで控えを残し、出てから控えを解く', async () => {
    await rememberUnconfirmedHold('st', 'h-1');
    const reload = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    let listCalls = 0;
    vi.mocked(seat.mine).mockImplementation((_store: string, id?: string) => {
      if (id === 'h-1') return Promise.resolve({ success: true as const, data: [rowFor('confirmed')] });
      listCalls += 1;
      if (listCalls === 1) return Promise.resolve({ success: true as const, data: [rowFor('held')] });
      return reload.promise;
    });

    open();
    await waitFor(() => expect(listCalls).toBe(2));
    // 再取得の一覧がまだ届いていない間は、控えを解かず［新しく予約する］も押せない。
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
    expect(screen.getByRole('button', { name: '新しく予約する' }).hasAttribute('disabled')).toBe(true);

    await act(async () => {
      reload.resolve({ success: true, data: [rowFor('confirmed')] });
    });
    expect(await screen.findByRole('button', { name: '日時・人数を変更する' })).toBeTruthy();
    expect(screen.getByText('2名・予約済み')).toBeTruthy();
    expect(screen.queryByText('お取りしている途中', { exact: false })).toBeNull();
    await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
  });

  it.each([
    ['再取得した一覧にその予約が出ない間', 'empty'],
    ['再取得した一覧ではまだ仮押さえのままの間', 'pending'],
    ['一覧の再取得に失敗した時', 'error'],
  ] as const)('受付済みでも%sは控えを残し、［新しく予約する］で先に「ご予約を受け付けました」を見せる', async (_label, kind) => {
    await rememberUnconfirmedHold('st', 'h-1');
    let listCalls = 0;
    vi.mocked(seat.mine).mockImplementation(async (_store: string, id?: string) => {
      if (id === 'h-1') return { success: true as const, data: [rowFor('confirmed')] };
      listCalls += 1;
      if (listCalls === 1) return { success: true as const, data: [] };
      if (kind === 'error') throw err(500);
      return { success: true as const, data: kind === 'pending' ? [rowFor('held')] : [] };
    });

    open();
    await waitFor(() => expect(listCalls).toBe(2));
    const createBtn = await screen.findByRole('button', { name: '新しく予約する' });
    await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));
    expect(await storedUnconfirmedHold('st')).toBe('h-1');

    fireEvent.click(createBtn);
    expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'この時刻で進む' })).toBeNull();
    expect(seat.hold).not.toHaveBeenCalled();
    await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
  });

  it('受付済みの後の一覧再取得が失敗しても、［もう一度読み込む］で確定が出たら控えを解く', async () => {
    await rememberUnconfirmedHold('st', 'h-1');
    let listCalls = 0;
    vi.mocked(seat.mine).mockImplementation(async (_store: string, id?: string) => {
      if (id === 'h-1') return { success: true as const, data: [rowFor('confirmed')] };
      listCalls += 1;
      if (listCalls === 1) return { success: true as const, data: [] };
      if (listCalls === 2) throw err(500);
      return { success: true as const, data: [rowFor('confirmed')] };
    });

    open();
    await screen.findByText('ご予約を読み込めませんでした', { exact: false });
    expect(await storedUnconfirmedHold('st')).toBe('h-1');

    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
    expect(await screen.findByRole('button', { name: '日時・人数を変更する' })).toBeTruthy();
    await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
  });

  it.each(['held', 'cancelled', 'expired'] as const)('照合が %s で予約が成立していない時は、「お取りしている途中」が一覧から消え、取れていないこと・再予約できる案内が出る', async (state) => {
    await rememberUnconfirmedHold('st', 'h-1');
    let checkCalls = 0;
    let listCalls = 0;
    vi.mocked(seat.mine).mockImplementation(async (_store: string, id?: string) => {
      if (id === 'h-1') {
        checkCalls += 1;
        if (state === 'held') return { success: true as const, data: [rowFor(checkCalls === 1 ? 'held' : 'cancelled')] };
        return { success: true as const, data: [rowFor(state)] };
      }
      listCalls += 1;
      if (listCalls === 1) return { success: true as const, data: [rowFor('held')] };
      // expired はお店が holdState: 'expired' を返しても一覧に残らないこともあわせて確かめる。
      return { success: true as const, data: state === 'expired' ? [rowFor('expired')] : [] };
    });

    open();
    await waitFor(() => expect(listCalls).toBe(2));
    if (state === 'held') expect(seat.cancel).toHaveBeenCalledWith('h-1', 2);
    else expect(seat.cancel).not.toHaveBeenCalled();

    expect(await screen.findByText(SEAT_UNCONFIRMED_TEXT.mineNotCompleted)).toBeTruthy();
    expect(screen.queryByText('お取りしている途中', { exact: false })).toBeNull();
    expect(screen.getByText('これからのご予約はありません。')).toBeTruthy();
    expect(await storedUnconfirmedHold('st')).toBeNull();

    const createBtn = screen.getByRole('button', { name: '新しく予約する' });
    await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));
    fireEvent.click(createBtn);
    expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
  });

  it('照合自体が失敗した時は控えを残し、読み直しが無限に続かず、［もう一度確かめる］で確かめられる', async () => {
    await rememberUnconfirmedHold('st', 'h-1');
    let checkMode: 'fail' | 'held-resolved' = 'fail';
    let checkCalls = 0;
    let listCalls = 0;
    vi.mocked(seat.mine).mockImplementation(async (_store: string, id?: string) => {
      if (id === 'h-1') {
        checkCalls += 1;
        if (checkMode === 'fail') throw err(500);
        return { success: true as const, data: [rowFor(checkCalls === 3 ? 'held' : 'cancelled')] };
      }
      listCalls += 1;
      return { success: true as const, data: listCalls === 1 ? [rowFor('held')] : [] };
    });

    open();
    const recheckBtn = await screen.findByRole('button', { name: 'もう一度確かめる' });
    expect(recheckBtn).toBeTruthy();
    expect(screen.getByText(SEAT_UNCONFIRMED_TEXT.unknown)).toBeTruthy();
    expect(await storedUnconfirmedHold('st')).toBe('h-1');

    // 時間やマイクロタスクが進んでも、自動で一覧の再取得や再照合を繰り返さない。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(checkCalls).toBe(1);
    expect(listCalls).toBe(1);

    // 通信が戻らないまま押しても1回だけ試し、無限に続かない。
    fireEvent.click(recheckBtn);
    await waitFor(() => expect(checkCalls).toBe(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(checkCalls).toBe(2);
    expect(listCalls).toBe(1);
    expect(await storedUnconfirmedHold('st')).toBe('h-1');

    // 通信が回復して押すと、仮押さえを返して一覧を再取得し、「お取りしている途中」を消して案内を出す。
    checkMode = 'held-resolved';
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
    expect(await screen.findByText(SEAT_UNCONFIRMED_TEXT.mineNotCompleted)).toBeTruthy();
    expect(screen.queryByText('お取りしている途中', { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'もう一度確かめる' })).toBeNull();
    expect(listCalls).toBe(2);
    expect(await storedUnconfirmedHold('st')).toBeNull();
  });

  it('先に始まっていた古い一覧の返事が後から届いても、照合後の新しい一覧を上書きしない', async () => {
    await rememberUnconfirmedHold('st', 'h-1');
    const otherConfirmed = booking({
      id: 'b-other',
      startsAt: new Date('2026-10-08T19:00:00+09:00').toISOString(),
      endsAt: new Date('2026-10-08T21:00:00+09:00').toISOString(),
      status: 'confirmed',
      version: 1,
      holdExpiresAt: null,
    });
    const checkDeferred = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    const staleListDeferred = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    const freshListDeferred = deferred<{ success: true; data: RestaurantCustomerBooking[] }>();
    let listCalls = 0;

    vi.mocked(seat.mine).mockImplementation((_store: string, id?: string) => {
      if (id === 'h-1') return checkDeferred.promise;
      listCalls += 1;
      if (listCalls === 1) return Promise.resolve({ success: true as const, data: [rowFor('held'), otherConfirmed] });
      if (listCalls === 2) return staleListDeferred.promise;
      return freshListDeferred.promise;
    });
    vi.mocked(seat.cancel).mockResolvedValueOnce({ success: true, data: { ...otherConfirmed, status: 'cancelled', version: 2 } });

    open();
    // 初期一覧が表示され、照合（h-1）はまだ進行中。
    await screen.findByText('2名・お取りしている途中');
    await waitFor(() => expect(seat.mine).toHaveBeenCalledWith('st', 'h-1'));

    // 別予約の取り消しにより、照合完了より先に古い一覧の再取得（listCalls === 2）が始まる。
    const cancelButtons = screen.getAllByRole('button', { name: '取り消す' });
    fireEvent.click(cancelButtons[1]!);
    fireEvent.click(screen.getByRole('alertdialog').querySelectorAll('button')[1]!);
    await waitFor(() => expect(listCalls).toBe(2));

    // 開いた時の照合が「受付済み」で決まり、新しい一覧の再取得（listCalls === 3）が始まって先に届く。
    await act(async () => {
      checkDeferred.resolve({ success: true, data: [rowFor('confirmed')] });
    });
    await waitFor(() => expect(listCalls).toBe(3));
    await act(async () => {
      freshListDeferred.resolve({ success: true, data: [rowFor('confirmed')] });
    });
    expect(await screen.findByText('2名・予約済み')).toBeTruthy();
    expect(screen.queryByText('お取りしている途中', { exact: false })).toBeNull();
    await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());

    // 先に始まっていた古い一覧の返事（まだ「お取りしている途中」だった時点）が後から届いても上書きしない。
    await act(async () => {
      staleListDeferred.resolve({ success: true, data: [rowFor('held')] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText('2名・予約済み')).toBeTruthy();
    expect(screen.queryByText('お取りしている途中', { exact: false })).toBeNull();
  });
});

describe('同じ端末で2つの画面を開いた時の控えの共有', () => {
  it('開いていた別画面に storage 通知が届くと控えに気づき、2件目の仮押さえを作らず照合する', async () => {
    open('/restaurant/reserve/tok?guestCount=2');
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    // 初回の控え読み取り（空）が終わるのを待つ。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // もう片方の画面が確定送信時に控え h-other を書き込み、storage 通知が飛ぶ。
    await rememberUnconfirmedHold('st', 'h-other');
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: SEAT_UNCONFIRMED_STORAGE_KEY }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByText(SEAT_UNCONFIRMED_TEXT.blocked)).toBeTruthy();
    expect(screen.getByRole('button', { name: '予約の一覧で確かめる' })).toBeTruthy();

    // ［次へ］を押しても新しい仮押さえは作らず、h-other を照合して受付済みなら完了画面を見せる。
    vi.mocked(seat.mine).mockResolvedValueOnce({
      success: true,
      data: [rowFor('confirmed')].map((r) => ({ ...r, id: 'h-other' })),
    });
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
    expect(seat.mine).toHaveBeenCalledWith('st', 'h-other');
    expect(seat.hold).not.toHaveBeenCalled();
  });

  it('storage 通知が届かない環境でも、門を通る時に端末の控えを再確認して2件目の仮押さえを止める', async () => {
    open('/restaurant/reserve/tok?guestCount=2');
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await rememberUnconfirmedHold('st', 'h-other');
    vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));

    await waitFor(() => expect(seat.mine).toHaveBeenCalledWith('st', 'h-other'));
    expect(await screen.findByText(SEAT_UNCONFIRMED_TEXT.blocked)).toBeTruthy();
    expect(seat.hold).not.toHaveBeenCalled();
    expect(await storedUnconfirmedHold('st')).toBe('h-other');
  });
});
