// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';
import type { RestaurantCustomerBooking, RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 席の予約で、確定の結果が分からない時（通信の失敗・お店の失敗・内容の競合で受付済みを確かめられない時）。
 * - 「送信できませんでした」と言い切らず「ご予約を受け付けたか確認できませんでした」。主のボタンは［もう一度確かめる］
 * - 離れる・選び直す・端末の戻る・時間切れ・開き直し・新しく予約するの前に、その予約（hold.id）を読み直す
 *   受付済み → 受付済みの画面 ／ まだ仮押さえ → 返して選び直す ／ 取り消し済み・期限切れ → 選び直す
 *   読めない → 新しい仮押さえを作らず「前のご予約が入っている可能性があります」、予約の一覧へ進める
 * - 1件目が受付済みと確かめられた後（予約の一覧で見た後）なら、別の時刻を取れる
 */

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
const { rememberUnconfirmedHold, storedUnconfirmedHold } = await import('../../lib/seat-unconfirmed.js');
const liff = (await import('@line/liff')).default;

const TEXT = {
  unknown: 'ご予約を受け付けたか確認できませんでした',
  blocked: '前のご予約が入っている可能性があります',
  cancelled: 'このご予約は取り消されています',
  expired: 'お取りしていた時間が過ぎました',
  notSent: '送信できませんでした',
  accepted: 'ご予約はすでに受け付けています',
} as const;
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
function err(status: number | undefined, body?: Record<string, unknown>) {
  return Object.assign(new Error(`API ${status ?? 'network'}`), status === undefined ? {} : { status, body: { success: false, ...body } });
}

type State = 'held' | 'confirmed' | 'cancelled' | 'expired' | 'unknown';
const STATES: State[] = ['held', 'confirmed', 'cancelled', 'expired', 'unknown'];
/** 読み直しで返るお店の返事。まだ仮押さえは版が進んでいる（返す時はお店の今の版で送る）。 */
function rowFor(state: Exclude<State, 'unknown'>, expiresAfter = NOW + 600000): RestaurantCustomerBooking {
  if (state === 'held') return booking({ version: 2, holdExpiresAt: new Date(expiresAfter).toISOString() });
  if (state === 'confirmed') return booking({ status: 'confirmed', version: 2, holdExpiresAt: null });
  if (state === 'cancelled') return booking({ status: 'cancelled', version: 2, holdExpiresAt: null });
  return booking({ holdExpiresAt: new Date(NOW - 1).toISOString() });
}
function mineOnce(state: State, expiresAfter?: number) {
  if (state === 'unknown') vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
  else vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor(state, expiresAfter)] });
}

let go: NavigateFunction = () => {};
function Probe() { go = useNavigate(); return null; }
function open(entry = '/restaurant/reserve/tok') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<><SeatReserve /><Probe /></>} />
      </Routes>
    </MemoryRouter>,
  );
}
const alertText = () => screen.getAllByRole('alert').map((node) => node.textContent).join('\n');

/** 時刻を選んで仮押さえし、確定を送って結果が分からない（確定は 500・読み直しも失敗）ところまで進める。 */
async function toUnconfirmed() {
  open();
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
  await screen.findByText('ご予約の内容');
  vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
  mineOnce('unknown');
  fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
  await screen.findByRole('button', { name: 'もう一度確かめる' });
  expect(alertText()).toContain(TEXT.unknown);
  expect(alertText()).not.toContain(TEXT.notSent);
  expect(seat.mine).toHaveBeenCalledTimes(1);
  expect(await storedUnconfirmedHold('st')).toBe('h-1');
}

async function expectDone() {
  expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
  expect(seat.cancel).not.toHaveBeenCalled();
  expect(seat.hold).toHaveBeenCalledTimes(1);
  await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
}
async function expectBackOnPick(state: 'held' | 'cancelled' | 'expired') {
  expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
  if (state === 'held') await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
  else expect(seat.cancel).not.toHaveBeenCalled();
  expect(seat.cancel).toHaveBeenCalledTimes(state === 'held' ? 1 : 0);
  expect(screen.queryByText(TEXT.blocked, { exact: false })).toBeNull();
  await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
}
async function expectBlockedOnConfirm() {
  await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
  expect(screen.getByText('ご予約の内容')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'もう一度確かめる' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '予約の一覧で確かめる' })).toBeTruthy();
  expect(seat.cancel).not.toHaveBeenCalled();
  expect(seat.hold).toHaveBeenCalledTimes(1);
  expect(await storedUnconfirmedHold('st')).toBe('h-1');
}

beforeEach(() => {
  vi.resetAllMocks();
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
  vi.mocked(seat.cancel).mockResolvedValue({ success: true, data: booking({ status: 'cancelled', version: 3 }) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('確定の返事ごとの扱い（読み直しも失敗した時）', () => {
  it.each([
    ['お店の失敗（500）', err(500), TEXT.unknown],
    ['通信の失敗（状態なし）', err(undefined), TEXT.unknown],
    ['版の競合', err(409, { error: 'version_conflict' }), TEXT.unknown],
    ['送り直しの競合（保存内容なし）', err(409, { error: 'request_conflict' }), TEXT.unknown],
    ['送り直しの競合（保存内容つき＝お店は受付済みと答えた）', err(409, { error: 'request_conflict', savedAllergies: null, savedAllergyNote: null }), TEXT.accepted],
  ])('%s：言い切らず、主のボタンは［もう一度確かめる］', async (_label, failure, text) => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    vi.mocked(seat.confirm).mockRejectedValueOnce(failure);
    mineOnce('unknown');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByRole('button', { name: 'もう一度確かめる' });
    expect(alertText()).toContain(text);
    expect(alertText()).not.toContain(TEXT.notSent);
    expect(screen.queryByRole('button', { name: '予約を確定する' })).toBeNull();
    expect(screen.getByRole('button', { name: '予約の一覧で確かめる' })).toBeTruthy();
    expect(seat.mine).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['入力の直し（400）', err(400, { error: 'invalid_reservation_answers' })],
    ['予約が無い（404）', err(404, { error: 'not_found' })],
  ])('%s：お店が断ったと分かるので読み直さず、［予約する］のまま', async (_label, failure) => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    vi.mocked(seat.confirm).mockRejectedValueOnce(failure);
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '予約を確定する' }).hasAttribute('disabled')).toBe(false));
    expect(seat.mine).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'もう一度確かめる' })).toBeNull();
    expect(await storedUnconfirmedHold('st')).toBeNull();
  });
});

describe('確定が失敗した直後の読み直し × 予約の状態', () => {
  it.each(STATES)('%s', async (state) => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    mineOnce(state);
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    if (state === 'confirmed') return expectDone();
    if (state === 'unknown') {
      await screen.findByRole('button', { name: 'もう一度確かめる' });
      expect(alertText()).toContain(TEXT.unknown);
      return;
    }
    await waitFor(() => expect(alertText()).toContain(state === 'held' ? TEXT.notSent : TEXT[state]));
    const send = screen.getByRole('button', { name: '予約を確定する' });
    expect(send.hasAttribute('disabled')).toBe(state !== 'held');
    expect(await storedUnconfirmedHold('st')).toBeNull();
  });
});

describe('離れ方 × 予約の状態', () => {
  const leave: Record<string, () => Promise<void>> = {
    '← 時刻を選び直す': async () => { fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' })); },
    '上の戻る': async () => { fireEvent.click(screen.getByRole('button', { name: '日時の段に戻る' })); },
    '端末の戻る': async () => { await act(async () => { go(-1); }); },
  };
  for (const [way, run] of Object.entries(leave)) {
    describe(way, () => {
      it.each(STATES)('%s', async (state) => {
        await toUnconfirmed();
        mineOnce(state);
        await run();
        if (state === 'confirmed') return expectDone();
        if (state === 'unknown') return expectBlockedOnConfirm();
        await expectBackOnPick(state);
        // 確かめた後は、今までどおり選び直して仮押さえできる。
        vi.mocked(seat.hold).mockResolvedValueOnce({ success: true, data: booking({ id: 'h-2' }) });
        fireEvent.click(await screen.findByRole('radio', { name: '18:00 空きあり' }));
        fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
        await screen.findByText('ご予約の内容');
        expect(seat.hold).toHaveBeenCalledTimes(2);
      });
    });
  }

  describe('もう一度確かめる', () => {
    it.each(STATES)('%s', async (state) => {
      await toUnconfirmed();
      mineOnce(state);
      fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
      if (state === 'confirmed') return expectDone();
      if (state === 'unknown') {
        await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
        await screen.findByRole('button', { name: 'もう一度確かめる' });
        expect(alertText()).toContain(TEXT.unknown);
        expect(await storedUnconfirmedHold('st')).toBe('h-1');
        return;
      }
      await waitFor(() => expect(alertText()).toContain(state === 'held' ? TEXT.notSent : TEXT[state]));
      expect(screen.getByRole('button', { name: '予約を確定する' }).hasAttribute('disabled')).toBe(state !== 'held');
      expect(seat.cancel).not.toHaveBeenCalled();
      expect(await storedUnconfirmedHold('st')).toBeNull();
      if (state === 'held') {
        // 受け付けていないと確かめた仮押さえは、お店の今の版で送り直す。
        vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: booking({ status: 'confirmed', version: 3, holdExpiresAt: null }) });
        fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
        await screen.findByText('ご予約を受け付けました');
        expect(vi.mocked(seat.confirm).mock.calls.at(-1)?.slice(0, 2)).toEqual(['h-1', 2]);
      }
    });
  });

  describe('時間切れ', () => {
    it.each(STATES)('%s', async (state) => {
      await toUnconfirmed();
      const later = NOW + 700000;
      mineOnce(state, later + 600000);
      vi.setSystemTime(new Date(later));
      await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2), { timeout: 3000 });
      if (state === 'confirmed') return expectDone();
      if (state === 'unknown') {
        await screen.findByRole('button', { name: 'もう一度確かめる' });
        expect(alertText()).toContain(TEXT.unknown);
        return;
      }
      await waitFor(() => expect(alertText()).toContain(state === 'held' ? TEXT.notSent : TEXT[state]));
      // まだ仮押さえ（お店の時計では期限内）なら、今の期限で持ち直して押し直せる。
      expect(screen.getByRole('button', { name: '予約を確定する' }).hasAttribute('disabled')).toBe(state !== 'held');
    });
  });

  describe('予約の一覧を見てから新しく予約する', () => {
    it.each(STATES)('%s', async (state) => {
      await toUnconfirmed();
      vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [] });
      fireEvent.click(screen.getByRole('button', { name: '予約の一覧で確かめる' }));
      await screen.findByRole('button', { name: '新しく予約する' });
      mineOnce(state);
      fireEvent.click(screen.getByRole('button', { name: '新しく予約する' }));
      if (state === 'unknown') {
        await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
        expect(screen.getByRole('button', { name: '新しく予約する' })).toBeTruthy();
        expect(seat.cancel).not.toHaveBeenCalled();
        return;
      }
      // 受付済みと確かめられた後なら、別の時刻を取れる（わざと2件目を取る人は止めない）。
      expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
      if (state === 'held') await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
      else expect(seat.cancel).not.toHaveBeenCalled();
      vi.mocked(seat.hold).mockResolvedValueOnce({ success: true, data: booking({ id: 'h-2' }) });
      fireEvent.click(await screen.findByRole('radio', { name: '18:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByText('ご予約の内容');
      expect(seat.hold).toHaveBeenCalledTimes(2);
      expect(await storedUnconfirmedHold('st')).toBeNull();
    });
  });
});

describe('開き直し × 予約の状態（端末の控えを先に照合する）', () => {
  it.each(STATES)('%s', async (state) => {
    await rememberUnconfirmedHold('st', 'h-1');
    mineOnce(state);
    open();
    if (state === 'confirmed') {
      expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
      expect(seat.hold).not.toHaveBeenCalled();
      await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
      return;
    }
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
    if (state === 'unknown') {
      await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      // 読めないままは新しい仮押さえを作らない。確かめられたら（受付済み）受付済みの画面へ。
      mineOnce('unknown');
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      expect(seat.hold).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '予約の一覧で確かめる' })).toBeTruthy();
      mineOnce('confirmed');
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
      expect(seat.hold).not.toHaveBeenCalled();
      return;
    }
    if (state === 'held') await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
    else expect(seat.cancel).not.toHaveBeenCalled();
    await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    expect(seat.hold).toHaveBeenCalledTimes(1);
    expect(seat.mine).toHaveBeenCalledTimes(1);
  });

  it('コースのある店：読めない間はコースの段の［次へ］でも仮押さえを作らない', async () => {
    vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [{ id: 'season', name: '季節のコース', price: 8800, durationMinutes: 120, allergens: [], photoUrl: null }] });
    await rememberUnconfirmedHold('st', 'h-1');
    mineOnce('unknown');
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByRole('button', { name: 'このコースで進む' });
    expect(alertText()).toContain(TEXT.blocked);
    mineOnce('unknown');
    fireEvent.click(screen.getByRole('button', { name: 'このコースで進む' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'このコースで進む' }).hasAttribute('disabled')).toBe(false));
    expect(alertText()).toContain(TEXT.blocked);
    expect(seat.hold).not.toHaveBeenCalled();
  });

  it('照合の結果が遅れて届いても、確かめ終えて進んだ画面は動かさない', async () => {
    let late!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    await rememberUnconfirmedHold('st', 'h-1');
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
    mineOnce('cancelled');
    vi.mocked(seat.hold).mockResolvedValueOnce({ success: true, data: booking({ id: 'h-2' }) });
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    await act(async () => { late({ success: true, data: [rowFor('confirmed')] }); });
    expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
    expect(screen.getByText('ご予約の内容')).toBeTruthy();
  });

  it('ほかの店・ほかの人の控えは照合しない', async () => {
    await rememberUnconfirmedHold('other-store', 'h-x');
    setLiffContext({ liffId: 'liff', lineUserId: 'U-2', idToken: 'fixture' });
    await rememberUnconfirmedHold('st', 'h-y');
    setLiffContext({ liffId: 'liff', lineUserId: 'U-1', idToken: 'fixture' });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    expect(seat.mine).not.toHaveBeenCalled();
    expect(seat.hold).toHaveBeenCalledTimes(1);
  });

  it('端末に保存できなくても、画面の中では確かめるまで新しい仮押さえを作らない', async () => {
    const spy = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('SecurityError'); });
    try {
      open();
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByText('ご予約の内容');
      vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
      mineOnce('unknown');
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      await screen.findByRole('button', { name: 'もう一度確かめる' });
      mineOnce('unknown');
      fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
      await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      expect(seat.cancel).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('コースのある店：コースの段へ戻る時も先に読み直す', () => {
  it.each(['held', 'unknown'] as const)('%s', async (state) => {
    vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [{ id: 'season', name: '季節のコース', price: 8800, durationMinutes: 120, allergens: [], photoUrl: null }] });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    fireEvent.click(await screen.findByRole('button', { name: 'このコースで進む' }));
    await screen.findByText('ご予約の内容');
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    mineOnce('unknown');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByRole('button', { name: 'もう一度確かめる' });
    mineOnce(state);
    fireEvent.click(screen.getByRole('button', { name: 'コースの段に戻る' }));
    if (state === 'unknown') return expectBlockedOnConfirm();
    expect(await screen.findByRole('button', { name: 'このコースで進む' })).toBeTruthy();
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
  });
});

describe('結果が分かっている時は今までどおり', () => {
  it('確定の前に選び直す時は読み直さずに返す', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
    await screen.findByRole('button', { name: 'この時刻で進む' });
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 1));
    expect(seat.mine).not.toHaveBeenCalled();
  });
});
