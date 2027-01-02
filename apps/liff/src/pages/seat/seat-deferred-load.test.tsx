// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { RestaurantCustomerBooking, RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 席の予約で、確認の段（お名前などの欄）と予約の一覧は後から読む。読めない時（電波が切れた時）の動き。
 * - 確認の欄が読めない：その場で読み直せ、時刻を選び直す道がある。読めるまで「予約する」は押せない
 * - 一度読めた欄は、その後に電波が切れても消えない（受け付けたか分からない時の文と［もう一度確かめる］も残る）
 * - 予約の一覧が読めない：受け付けたか分からない予約の文と［もう一度確かめる］は出し続け、下の帯も使える
 * 同じ画面の中では一度読めた物を覚えているので、試験は上から順に読めない → 読めるの順で進む（一覧 → 確認の段）。
 */

configure({ asyncUtilTimeout: 15000 });
vi.setConfig({ testTimeout: 60000 });

const chunk = vi.hoisted(() => ({ confirmFails: true, mineFails: true, confirmGate: null as Promise<void> | null }));
vi.mock('./seat-confirm.js', async (importOriginal) => {
  if (chunk.confirmGate) await chunk.confirmGate;
  if (chunk.confirmFails) throw new Error('chunk load failed');
  return importOriginal();
});
vi.mock('./seat-mine.js', async (importOriginal) => {
  if (chunk.mineFails) throw new Error('chunk load failed');
  return importOriginal();
});
vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => {
  const availability = vi.fn<(storeId: string, date: string, guestCount: number, courseId?: string | null) => Promise<{ success: true; data: import('@line-crm/shared').RestaurantCustomerAvailability }>>();
  return {
    api: {
      customerLook: vi.fn(), liffConfig: vi.fn(), bookingSettings: vi.fn(),
      seatWaitlists: vi.fn(), registerSeatWaitlist: vi.fn(), cancelSeatWaitlist: vi.fn(),
    },
    restaurantBookingApi: {
      link: vi.fn(), menu: vi.fn(), courses: vi.fn(), referrals: vi.fn(), referral: vi.fn(),
      availabilityWeek: vi.fn(async (storeId: string, dates: string[], guestCount: number, courseId?: string | null) => ({
        success: true as const,
        data: await Promise.all(dates.map((date) => availability(storeId, date, guestCount, courseId).then((r) => r.data))),
      })),
      availability, hold: vi.fn(), mine: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), reschedule: vi.fn(),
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
const { SEAT_UNCONFIRMED_TEXT, rememberUnconfirmedHold } = await import('../../lib/seat-unconfirmed.js');
const { RETRY_LABEL, logFailure } = await import('../../lib/user-message.js');
const liff = (await import('@line/liff')).default;

const NOW = Date.parse('2026-10-07T00:00:00Z');

function slots(date: string): RestaurantCustomerSlot[] {
  return ['18:00', '19:00'].map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    return { startsAt, endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(), available: true, remainingTables: 3, seatTypes: ['table'] };
  });
}
function booking(overrides: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'h-1', storeId: 'st', startsAt: new Date('2026-10-07T19:00:00+09:00').toISOString(), endsAt: new Date('2026-10-07T21:00:00+09:00').toISOString(),
    guestCount: 2, status: 'pending', version: 1, holdExpiresAt: new Date(NOW + 600000).toISOString(),
    note: null, customerPhone: null, seatType: 'table', ...overrides,
  };
}
function err(status: number) {
  return Object.assign(new Error(`API ${status}`), { status, body: { success: false } });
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
const alertText = () => screen.getAllByRole('alert').map((node) => node.textContent).join('\n');
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.resetAllMocks();
  // 手が空いた時の先読みは deferred-view.test.tsx で確かめる。ここで動くと、読み込み中に2つ目の読み込みが重なり、
  // vitest は2つ目に差し替え前の本物を返すため、遅い環境だけ「読めない」を再現できなくなる。
  vi.stubGlobal('requestIdleCallback', () => 1);
  vi.stubGlobal('cancelIdleCallback', () => undefined);
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  setLiffContext({ liffId: 'liff', lineUserId: 'U-1', idToken: 'fixture' });
  vi.mocked(liff.getProfile).mockResolvedValue({ displayName: '見本 太郎', userId: 'U-1' });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } } as never);
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountName: '見本 アカウント' } } as never);
  vi.mocked(api.bookingSettings).mockResolvedValue({ booking_window_days: 60 } as never);
  vi.mocked(api.seatWaitlists).mockResolvedValue({ waitlist: [] });
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '見本 本店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.availability).mockImplementation(async (_store, date, guestCount) => ({
    success: true,
    data: { storeId: 'st', date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
  }));
  vi.mocked(seat.hold).mockResolvedValue({ success: true, data: booking() });
  vi.mocked(seat.cancel).mockResolvedValue({ success: true, data: booking({ status: 'cancelled', version: 2 }) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('予約の一覧を後から読む', () => {
  it('読めない間も、受け付けたか分からない文と［もう一度確かめる］・下の帯が使え、読み直すと一覧が出る', async () => {
    await rememberUnconfirmedHold('st', 'h-1');
    let checkCalls = 0;
    let reachable = false;
    vi.mocked(seat.mine).mockImplementation(async (_store: string, id?: string) => {
      if (id === 'h-1') {
        checkCalls += 1;
        if (!reachable) throw err(500);
        return { success: true as const, data: [booking({ status: 'cancelled', version: 2, holdExpiresAt: null })] };
      }
      return { success: true as const, data: reachable ? [] : [booking({ version: 2, holdState: 'held' })] };
    });
    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    expect(await screen.findByRole('button', { name: RETRY_LABEL })).toBeTruthy();
    expect(await screen.findByText(SEAT_UNCONFIRMED_TEXT.unknown)).toBeTruthy();
    expect(logFailure).toHaveBeenCalledWith('seat-mine', expect.any(Error));
    expect(button('新しく予約する')).toHaveProperty('disabled', false);
    expect(button('LINEに戻る')).toBeTruthy();

    // 読めない間も［もう一度確かめる］でその予約を照合する。
    const before = checkCalls;
    fireEvent.click(button('もう一度確かめる'));
    await waitFor(() => expect(checkCalls).toBe(before + 1));
    expect(await screen.findByText(SEAT_UNCONFIRMED_TEXT.unknown)).toBeTruthy();

    // 予約に届くようになって確かめると、一覧はまだ読めなくても、取れていなかった案内が出る。
    reachable = true;
    fireEvent.click(button('もう一度確かめる'));
    expect(await screen.findByText(SEAT_UNCONFIRMED_TEXT.mineNotCompleted)).toBeTruthy();
    expect(screen.queryByText(SEAT_UNCONFIRMED_TEXT.unknown)).toBeNull();
    expect(screen.getByRole('button', { name: RETRY_LABEL })).toBeTruthy();

    // 電波が戻って読み直すと一覧が出て、同じ案内は一覧の中に1つだけ出る。
    chunk.mineFails = false;
    fireEvent.click(button(RETRY_LABEL));
    expect(await screen.findByRole('heading', { name: 'ご予約の変更・取り消し' })).toBeTruthy();
    expect(screen.getAllByText(SEAT_UNCONFIRMED_TEXT.mineNotCompleted)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'もう一度確かめる' })).toBeNull();
    expect(screen.queryByRole('button', { name: RETRY_LABEL })).toBeNull();
  });
});

describe('日時・人数を変更する時の確認の段', () => {
  it('欄を読み終えるまでは確認の段を開かず、読めずに終わったら読み直しを出して「この内容に変更する」は押せない', async () => {
    let finish!: () => void;
    chunk.confirmGate = new Promise<void>((resolve) => { finish = resolve; });
    const original = booking({ id: 'booking-1', status: 'confirmed', version: 9, holdExpiresAt: null });
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [original] });
    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変更する' }));
    fireEvent.click(await screen.findByRole('radio', { name: '18:00 空きあり' }));
    fireEvent.click(button('この時刻で進む'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByRole('button', { name: 'この内容に変更する' })).toBeNull();
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
    chunk.confirmGate = null;
    finish();
    expect(await screen.findByRole('button', { name: RETRY_LABEL })).toBeTruthy();
    expect(button('この内容に変更する')).toHaveProperty('disabled', true);
    expect(seat.reschedule).not.toHaveBeenCalled();
  });
});

describe('確認の段（お名前などの欄）を後から読む', () => {
  it('仮押さえが先に返っても、欄を読み終えるまでは確認の段を開かない（「読み込み中」だけの確認を見せない）', async () => {
    let fail!: () => void;
    chunk.confirmGate = new Promise<void>((resolve) => { fail = resolve; });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(button('この時刻で進む'));
    await waitFor(() => expect(seat.hold).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByRole('button', { name: '予約を確定する' })).toBeNull();
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
    // 読めずに終わったら、確認の段を開いてその場で読み直せるようにする。
    chunk.confirmGate = null;
    fail();
    expect(await screen.findByRole('button', { name: RETRY_LABEL })).toBeTruthy();
    expect(button('予約を確定する')).toHaveProperty('disabled', true);
  });

  it('読めない時は読み直しと時刻を選び直す道が出て「予約する」は押せない。読み直せたら欄が出て押せる', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(button('この時刻で進む'));
    expect(await screen.findByRole('button', { name: RETRY_LABEL })).toBeTruthy();
    expect(seat.hold).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('ご予約の内容')).toBeNull();
    expect(button('予約を確定する')).toHaveProperty('disabled', true);
    expect(logFailure).toHaveBeenCalledWith('seat-confirm', expect.any(Error));

    // 選び直すと、お取りしていた席を返して日時の段へ戻る。
    fireEvent.click(button('← 時刻を選び直す'));
    expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 1));

    // もう一度進んでも読めない。電波が戻って読み直すと欄が出て、押せるようになる。
    fireEvent.click(screen.getByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(button('この時刻で進む'));
    expect(await screen.findByRole('button', { name: RETRY_LABEL })).toBeTruthy();
    expect(button('予約を確定する')).toHaveProperty('disabled', true);
    chunk.confirmFails = false;
    fireEvent.click(button(RETRY_LABEL));
    expect(await screen.findByText('ご予約の内容')).toBeTruthy();
    expect(screen.queryByRole('button', { name: RETRY_LABEL })).toBeNull();
    expect(button('予約を確定する')).toHaveProperty('disabled', false);
  });

  it('読めた後は、確認の段を開くとすぐ欄が出て確定まで進める', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(button('この時刻で進む'));
    expect(await screen.findByText('ご予約の内容')).toBeTruthy();
    expect(button('予約を確定する')).toHaveProperty('disabled', false);
    vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: booking({ status: 'confirmed', version: 2, holdExpiresAt: null }) });
    fireEvent.click(button('予約を確定する'));
    expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
  });

  it('一度読めた欄は、受け付けたか分からないまま電波が切れても消えず、［もう一度確かめる］で確かめられる', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(button('この時刻で進む'));
    await screen.findByText('ご予約の内容');
    chunk.confirmFails = true;
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
    fireEvent.click(button('予約を確定する'));
    await screen.findByRole('button', { name: 'もう一度確かめる' });
    expect(alertText()).toContain(SEAT_UNCONFIRMED_TEXT.unknown);
    expect(screen.getByText('ご予約の内容')).toBeTruthy();
    expect(screen.queryByRole('button', { name: RETRY_LABEL })).toBeNull();
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [booking({ status: 'confirmed', version: 2, holdExpiresAt: null })] });
    fireEvent.click(button('もう一度確かめる'));
    expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
    chunk.confirmFails = false;
  });
});
