// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type Location, type NavigateFunction } from 'react-router-dom';
import type { RestaurantCustomerBooking, RestaurantCustomerSlot } from '@line-crm/shared';

/**
 * 席の予約で、確定の結果が分からない時（通信の失敗・お店の失敗・内容の競合で受付済みを確かめられない時）。
 * - 「送信できませんでした」と言い切らず「ご予約を受け付けたか確認できませんでした」。主のボタンは［もう一度確かめる］
 * - 離れる・選び直す・端末の戻る・時間切れ・開き直し・新しく予約するの前に、その予約（hold.id）を読み直す
 *   受付済み → 受付済みの画面 ／ まだ仮押さえ → 返して選び直す ／ 取り消し済み・期限切れ → 選び直す
 *   読めない → 新しい仮押さえを作らず「前のご予約が入っている可能性があります」、予約の一覧へ進める
 * - 1件目が受付済みと確かめられた後（予約の一覧で見た後）なら、別の時刻を取れる
 */

// ほかの試験と並べて重い時も、待ち（1秒）を越えて揺れないようにする。
configure({ asyncUtilTimeout: 15000 });
vi.setConfig({ testTimeout: 60000 });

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
const { rememberUnconfirmedHold, storedUnconfirmedEntry } = await import('../../lib/seat-unconfirmed.js');
/** この店・この本人の控えの hold.id（無ければ null）。 */
const storedUnconfirmedHold = async (storeId: string, now?: number) => (await storedUnconfirmedEntry(storeId, now))?.holdId ?? null;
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
  if (state === 'held') return booking({ version: 2, holdExpiresAt: new Date(expiresAfter).toISOString(), holdState: 'held' });
  if (state === 'confirmed') return booking({ status: 'confirmed', version: 2, holdExpiresAt: null });
  if (state === 'cancelled') return booking({ status: 'cancelled', version: 2, holdExpiresAt: null });
  return booking({ holdState: 'expired' });
}
function mineOnce(state: State, expiresAfter?: number) {
  if (state === 'unknown') vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
  else vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor(state, expiresAfter)] });
}
/** 門の照合：まだ仮押さえなら返した後にもう一度読むので、その読み直しは取り消し済みと答える。 */
function gateOnce(state: State) {
  mineOnce(state);
  if (state === 'held') mineOnce('cancelled');
}

let go: NavigateFunction = () => {};
let here: Location | null = null;
function Probe() { go = useNavigate(); here = useLocation(); return null; }
function open(entry = '/restaurant/reserve/tok?guestCount=2') {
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
    // まだ仮押さえで持ち直す時は、先の確定が後から通る恐れがあるので控えを残す（離れる時に門で確かめる）。
    expect(await storedUnconfirmedHold('st')).toBe(state === 'held' ? 'h-1' : null);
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
        gateOnce(state);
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
      expect(await storedUnconfirmedHold('st')).toBe(state === 'held' ? 'h-1' : null);
      if (state === 'held') {
        // 受け付けていないと確かめた仮押さえは、お店の今の版で送り直す。
        vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: booking({ status: 'confirmed', version: 3, holdExpiresAt: null }) });
        fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
        await screen.findByText('ご予約を受け付けました');
        expect(vi.mocked(seat.confirm).mock.calls.at(-1)?.slice(0, 2)).toEqual(['h-1', 2]);
      }
    });
    it('確かめている間は「確認できませんでした」を消し、確かめていますだけを出す', async () => {
      await toUnconfirmed();
      vi.mocked(seat.mine).mockReturnValueOnce(new Promise(() => {}));
      fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
      await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
      expect(screen.getByText('ご予約を確かめています…', { exact: false })).toBeTruthy();
      expect(screen.queryByText(TEXT.unknown, { exact: false })).toBeNull();
    });

    it('同じ時に2回押しても、照合は1回だけ', async () => {
      await toUnconfirmed();
      vi.mocked(seat.mine).mockReturnValueOnce(new Promise(() => {}));
      const again = screen.getByRole('button', { name: 'もう一度確かめる' });
      // 画面が押せない形に変わる前の2回目（同じ描画の中の二度押し）。
      act(() => { fireEvent.click(again); fireEvent.click(again); });
      await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
      await act(async () => { await Promise.resolve(); });
      expect(seat.mine).toHaveBeenCalledTimes(2);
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
    it.each(STATES)('一覧にその状態の予約が出ている時（%s）', async (state) => {
      await toUnconfirmed();
      vi.mocked(seat.mine).mockResolvedValueOnce(
        state === 'unknown' ? { success: true, data: [] } : { success: true, data: [rowFor(state)] },
      );
      fireEvent.click(screen.getByRole('button', { name: '予約の一覧で確かめる' }));
      const createBtn = await screen.findByRole('button', { name: '新しく予約する' });
      await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));
      gateOnce(state);
      fireEvent.click(createBtn);
      if (state === 'unknown') {
        await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
        expect(screen.getByRole('button', { name: '新しく予約する' })).toBeTruthy();
        expect(seat.cancel).not.toHaveBeenCalled();
        return;
      }
      // 一覧を読み終えて失敗が無く、確定済みとして画面に出ている予約だけは、そのまま別の時刻を取れる。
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

    it.each([
      ['一覧が0件のまま（反映前・件数外）', 'empty'],
      ['一覧ではまだ仮押さえ中', 'held'],
      ['一覧の読み込みに失敗した', 'error'],
      ['一覧の再読み込みに失敗した', 'refresh-error'],
    ] as const)('%sの時は、照合で受付済みと分かったら先に「ご予約を受け付けました」を出す', async (_label, listKind) => {
      await toUnconfirmed();
      const other = booking({ id: 'b-other', status: 'confirmed', version: 1, holdExpiresAt: null });
      if (listKind === 'error') vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
      else if (listKind === 'held') vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor('held')] });
      else if (listKind === 'refresh-error') vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor('confirmed'), other] });
      else vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [] });

      fireEvent.click(screen.getByRole('button', { name: '予約の一覧で確かめる' }));
      const createBtn = await screen.findByRole('button', { name: '新しく予約する' });
      await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));

      if (listKind === 'refresh-error') {
        // 一覧に予約が出た後、取り消し後の再取得が失敗して最新の一覧を確かめられていない状態にする。
        await screen.findAllByRole('button', { name: '取り消す' });
        vi.mocked(seat.cancel).mockResolvedValueOnce({ success: true, data: { ...other, status: 'cancelled', version: 2 } });
        vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
        fireEvent.click(screen.getAllByRole('button', { name: '取り消す' })[1]!);
        fireEvent.click(screen.getByRole('alertdialog').querySelectorAll('button')[1]!);
        await screen.findByText('最新の一覧を読み込めませんでした。');
      }

      gateOnce('confirmed');
      fireEvent.click(screen.getByRole('button', { name: '新しく予約する' }));
      expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'この時刻で進む' })).toBeNull();
      expect(seat.hold).toHaveBeenCalledTimes(1);
      await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
    });

    it('一覧を読み込んでいる間は［新しく予約する］を押せない', async () => {
      await toUnconfirmed();
      let resolveList!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
      vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
      fireEvent.click(screen.getByRole('button', { name: '予約の一覧で確かめる' }));
      const createBtn = await screen.findByRole('button', { name: '新しく予約する' });
      expect(createBtn.hasAttribute('disabled')).toBe(true);
      fireEvent.click(createBtn);
      expect(seat.mine).toHaveBeenCalledTimes(2);
      await act(async () => { resolveList({ success: true, data: [rowFor('confirmed')] }); });
      await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));
    });
  });

  describe('?view=mine から入った後に一覧へ戻る', () => {
    it('［日時・人数を変更する］から［キャンセル］で戻ると、一覧を読み直して表示する', async () => {
      const existing = rowFor('confirmed');
      vi.mocked(seat.mine)
        .mockResolvedValueOnce({ success: true, data: [existing] })
        .mockResolvedValueOnce({ success: true, data: [existing] });
      open('/restaurant/reserve/tok?view=mine&guestCount=2');
      fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変更する' }));
      fireEvent.click(await screen.findByRole('button', { name: 'キャンセル' }));
      expect(await screen.findByRole('button', { name: '日時・人数を変更する' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '新しく予約する' }).hasAttribute('disabled')).toBe(false);
      expect(seat.mine).toHaveBeenCalledTimes(2);
    });

    it('［新しく予約する］で確定した後に［予約を変更する・取り消す］を押すと、一覧を読み込んで表示する', async () => {
      const confirmed = rowFor('confirmed');
      vi.mocked(seat.mine)
        .mockResolvedValueOnce({ success: true, data: [] })
        .mockResolvedValueOnce({ success: true, data: [confirmed] });
      vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: confirmed });
      open('/restaurant/reserve/tok?view=mine&guestCount=2');
      const startBtn = await screen.findByRole('button', { name: '新しく予約する' });
      await waitFor(() => expect(startBtn.hasAttribute('disabled')).toBe(false));
      fireEvent.click(startBtn);
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByText('ご予約の内容');
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      await screen.findByText('ご予約を受け付けました');
      fireEvent.click(screen.getByRole('button', { name: '予約を変更する・取り消す' }));
      expect(await screen.findByRole('button', { name: '日時・人数を変更する' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '新しく予約する' }).hasAttribute('disabled')).toBe(false);
      expect(seat.mine).toHaveBeenCalledTimes(2);
    });

    it('［新しく予約する］から確定の結果が分からなくなり、［予約の一覧で確かめる］を押すと一覧を読み込んで確かめられる', async () => {
      const confirmed = rowFor('confirmed');
      vi.mocked(seat.mine)
        .mockResolvedValueOnce({ success: true, data: [] })
        .mockRejectedValueOnce(err(500))
        .mockResolvedValueOnce({ success: true, data: [confirmed] })
        .mockResolvedValueOnce({ success: true, data: [confirmed] });
      vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
      open('/restaurant/reserve/tok?view=mine&guestCount=2');
      const startBtn = await screen.findByRole('button', { name: '新しく予約する' });
      await waitFor(() => expect(startBtn.hasAttribute('disabled')).toBe(false));
      fireEvent.click(startBtn);
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByText('ご予約の内容');
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      await screen.findByRole('button', { name: 'もう一度確かめる' });
      fireEvent.click(screen.getByRole('button', { name: '予約の一覧で確かめる' }));
      expect(await screen.findByRole('button', { name: '日時・人数を変更する' })).toBeTruthy();
      const nextBtn = screen.getByRole('button', { name: '新しく予約する' });
      expect(nextBtn.hasAttribute('disabled')).toBe(false);
      fireEvent.click(nextBtn);
      expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
    });
  });
});

describe('開き直し × 予約の状態（端末の控えを先に照合する）', () => {
  it.each(STATES)('%s', async (state) => {
    await rememberUnconfirmedHold('st', 'h-1');
    gateOnce(state);
    open();
    if (state === 'confirmed') {
      expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
      expect(seat.hold).not.toHaveBeenCalled();
      await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
      return;
    }
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(state === 'held' ? 2 : 1));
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
    expect(seat.mine).toHaveBeenCalledTimes(state === 'held' ? 2 : 1);
  });

  it('コースのある店：読めない間はコースの段の［次へ］でも仮押さえを作らず、［予約の一覧で確かめる］から一覧へ進める', async () => {
    vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [{ id: 'season', name: '季節のコース', price: 8800, durationMinutes: 120, allergens: [], photoUrl: null }] });
    await rememberUnconfirmedHold('st', 'h-1');
    mineOnce('unknown');
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByRole('button', { name: 'このコースで進む' });
    expect(alertText()).toContain(TEXT.blocked);
    expect(screen.getByRole('button', { name: '予約の一覧で確かめる' })).toBeTruthy();
    mineOnce('unknown');
    fireEvent.click(screen.getByRole('button', { name: 'このコースで進む' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'このコースで進む' }).hasAttribute('disabled')).toBe(false));
    expect(alertText()).toContain(TEXT.blocked);
    expect(seat.hold).not.toHaveBeenCalled();
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor('confirmed')] });
    fireEvent.click(screen.getByRole('button', { name: '予約の一覧で確かめる' }));
    expect(await screen.findByRole('button', { name: '日時・人数を変更する' })).toBeTruthy();
  });

  it.each(['held', 'confirmed', 'cancelled', 'unknown'] as const)('控えの読み取り・照合の途中で［次へ］を押しても、終わるまで仮押さえを作らない（%s）', async (state) => {
    let late!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    let fail!: (reason: unknown) => void;
    await rememberUnconfirmedHold('st', 'h-1');
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve, reject) => { late = resolve; fail = reject; }));
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    expect(await screen.findByText('ご予約を確かめています…')).toBeTruthy();
    expect(seat.hold).not.toHaveBeenCalled();
    if (state === 'unknown') mineOnce('unknown');
    if (state === 'held') mineOnce('cancelled');
    await act(async () => {
      if (state === 'unknown') fail(err(500));
      else late({ success: true, data: [rowFor(state)] });
    });
    if (state === 'confirmed') {
      expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
      expect(seat.hold).not.toHaveBeenCalled();
      return;
    }
    if (state === 'unknown') {
      await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      expect(seat.hold).not.toHaveBeenCalled();
      return;
    }
    await screen.findByText('ご予約の内容');
    expect(seat.hold).toHaveBeenCalledTimes(1);
    if (state === 'cancelled') { expect(seat.cancel).not.toHaveBeenCalled(); return; }
    // まだ仮押さえ：返して読み直し、取り消し済みと分かってから仮押さえする。
    expect(seat.cancel).toHaveBeenCalledWith('h-1', 2);
    expect(vi.mocked(seat.cancel).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(seat.hold).mock.invocationCallOrder[0]!);
  });

  it('予約の一覧で開いた時は、控えが受付済みなら一覧を再取得して確定が出てから控えを解く（出なければ残す）', async () => {
    await rememberUnconfirmedHold('st', 'h-1');
    let listCalls = 0;
    vi.mocked(seat.mine).mockImplementation(async (_store: string, id?: string) => {
      if (id) return { success: true, data: [rowFor('confirmed')] } as never;
      listCalls += 1;
      // 初回の一覧はまだ仮押さえ、照合後の再取得で確定として返る。
      return { success: true, data: [listCalls === 1 ? rowFor('held') : rowFor('confirmed')] } as never;
    });
    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    await waitFor(() => expect(seat.mine).toHaveBeenCalledWith('st', 'h-1'));
    expect(await screen.findByRole('button', { name: '日時・人数を変更する' })).toBeTruthy();
    expect(screen.queryByText('お取りしている途中', { exact: false })).toBeNull();
    await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
    expect(listCalls).toBe(2);
    expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
    const createBtn = screen.getByRole('button', { name: '新しく予約する' });
    await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));
    fireEvent.click(createBtn);
    expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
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
    gateOnce(state);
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

const FIELDS = ['seat-name', 'seat-phone', 'seat-birthday', 'seat-allergy', 'seat-note'];
const fieldStates = () => FIELDS.map((id) => [id, (document.getElementById(id) as HTMLInputElement | null)?.disabled]);

describe('分からない間の確認の画面', () => {
  it('残り時間を出さず、欄を押せない。まだ仮押さえと分かったら、入力を残したまま両方を戻す', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    fireEvent.change(document.getElementById('seat-note')!, { target: { value: '窓ぎわ希望' } });
    expect(screen.getByRole('timer').textContent).toContain('残り');
    expect(fieldStates().every(([, disabled]) => disabled === false)).toBe(true);
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    mineOnce('unknown');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByRole('button', { name: 'もう一度確かめる' });
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.queryByText(/お取りしています/)).toBeNull();
    expect(fieldStates()).toEqual(FIELDS.map((id) => [id, true]));
    mineOnce('held');
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
    await screen.findByRole('button', { name: '予約を確定する' });
    expect(screen.getByRole('timer').textContent).toContain('残り');
    expect(fieldStates().every(([, disabled]) => disabled === false)).toBe(true);
    expect((document.getElementById('seat-note') as HTMLInputElement).value).toBe('窓ぎわ希望');
  });

  it('照合が終わるまでは失敗の文を出さず「ご予約を確かめています…」だけ。まだ仮押さえなら今の版・期限で持ち直す', async () => {
    let reply!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    expect(await screen.findByText('ご予約を確かめています…')).toBeTruthy();
    expect(screen.queryAllByRole('alert').map((node) => node.textContent).join()).not.toContain(TEXT.notSent);
    await act(async () => { reply({ success: true, data: [rowFor('held')] }); });
    await waitFor(() => expect(alertText()).toContain(TEXT.notSent));
    vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: rowFor('confirmed') });
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(vi.mocked(seat.confirm).mock.calls.at(-1)?.slice(0, 2)).toEqual(['h-1', 2]);
  });
});

describe('確定を送る前に控える', () => {
  it('確定を送る時には、もう端末に控えてある。受け付けたら消す', async () => {
    let storedAtSend: string | null = 'not-called';
    vi.mocked(seat.confirm).mockImplementationOnce(async () => {
      storedAtSend = await storedUnconfirmedHold('st');
      return { success: true, data: rowFor('confirmed') };
    });
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await screen.findByText('ご予約を受け付けました');
    expect(storedAtSend).toBe('h-1');
    await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
  });

  it('控えの鍵ができていれば、押したその場で確定を送る（待たない）', async () => {
    vi.mocked(seat.confirm).mockReturnValueOnce(new Promise(() => {}));
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    act(() => { fireEvent.click(screen.getByRole('button', { name: '予約を確定する' })); });
    expect(seat.confirm).toHaveBeenCalledTimes(1);
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
  });

  it('送っている間に画面を閉じても、開き直すとその予約を照合する', async () => {
    vi.mocked(seat.confirm).mockReturnValueOnce(new Promise(() => {}));
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(seat.confirm).toHaveBeenCalledTimes(1));
    cleanup();
    mineOnce('confirmed');
    open();
    expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
    expect(seat.hold).toHaveBeenCalledTimes(1);
  });
});

describe('確定を送っている間に戻る × 予約の状態（送った返事は画面に出さず、控えのまま門で照合する）', () => {
  const leave: Record<string, () => Promise<void>> = {
    '端末の戻る': async () => { await act(async () => { go(-1); }); },
    '← 時刻を選び直す': async () => { fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' })); },
  };
  for (const [way, run] of Object.entries(leave)) {
    describe(way, () => {
      it.each(STATES)('%s', async (state) => {
        let answer!: (value: { success: true; data: RestaurantCustomerBooking }) => void;
        vi.mocked(seat.confirm).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        open();
        fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
        fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
        await screen.findByText('ご予約の内容');
        fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
        await waitFor(() => expect(seat.confirm).toHaveBeenCalledTimes(1));
        gateOnce(state);
        await run();
        if (state === 'confirmed') {
          await expectDone();
          return;
        }
        if (state === 'unknown') {
          await expectBlockedOnConfirm();
          // 遅れて届いた受付の返事は画面に出さない。控えは残し、確かめた時に受け付けましたへ。
          await act(async () => { answer({ success: true, data: rowFor('confirmed') }); });
          expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
          expect(await storedUnconfirmedHold('st')).toBe('h-1');
          mineOnce('confirmed');
          fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
          expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
          return;
        }
        await expectBackOnPick(state);
        await act(async () => { answer({ success: true, data: rowFor('confirmed') }); });
        expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
      });
    });
  }
});

describe('確定の後の照合の途中に端末の戻る', () => {
  it('古い照合の結果（まだ仮押さえ）を、門で確かめて進んだ日時の段に出さない', async () => {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    let first!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { first = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
    mineOnce('cancelled');
    await act(async () => { go(-1); });
    await expectBackOnPick('cancelled');
    await act(async () => { first({ success: true, data: [rowFor('held')] }); });
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
    expect(screen.queryByText(TEXT.notSent, { exact: false })).toBeNull();
    expect(screen.queryByText('ご予約の内容')).toBeNull();
  });
});

describe('もう一度確かめるの途中に戻る', () => {
  const leave: Record<string, () => Promise<void>> = {
    '上の戻る': async () => { fireEvent.click(screen.getByRole('button', { name: '日時の段に戻る' })); },
    '端末の戻る': async () => { await act(async () => { go(-1); }); },
  };
  it.each(Object.keys(leave))('%s：門の照合で進んだ後に、先の照合の返事（まだ仮押さえ）で仮押さえを戻さない', async (way) => {
    await toUnconfirmed();
    let first!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { first = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
    mineOnce('cancelled');
    await leave[way]!();
    await expectBackOnPick('cancelled');
    await act(async () => { first({ success: true, data: [rowFor('held')] }); });
    expect(screen.getByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
    expect(screen.queryByText(TEXT.notSent, { exact: false })).toBeNull();
    expect(screen.queryByText('ご予約の内容')).toBeNull();
    expect(await storedUnconfirmedHold('st')).toBeNull();
  });

  it.each(Object.keys(leave))('%s：門の照合の間に先の照合の返事が届いても、確かめていますは消えず押せないまま', async (way) => {
    await toUnconfirmed();
    let first!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    let second!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { first = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { second = resolve; }));
    await leave[way]!();
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(3));
    await act(async () => { first({ success: true, data: [rowFor('held')] }); });
    // 門の照合がまだ busy を持っている（先の照合の終わりで外さない）。
    expect(screen.getByText('ご予約を確かめています…', { exact: false })).toBeTruthy();
    await act(async () => { second({ success: true, data: [rowFor('cancelled')] }); });
    await expectBackOnPick('cancelled');
  });

  it.each(Object.keys(leave))('%s：門の照合が読めず閉じたままの時に、先の照合の返事（まだ仮押さえ）で門を開けない', async (way) => {
    await toUnconfirmed();
    let first!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    vi.mocked(seat.mine).mockReturnValueOnce(new Promise((resolve) => { first = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'もう一度確かめる' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
    mineOnce('unknown');
    await leave[way]!();
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(3));
    await expectBlockedOnConfirm();
    // 控えは同じ予約のままでも、番号が進んでいるので先の照合の返事は効かない。
    await act(async () => { first({ success: true, data: [rowFor('held')] }); });
    expect(alertText()).toContain(TEXT.blocked);
    expect(screen.queryByText(TEXT.notSent, { exact: false })).toBeNull();
    expect(screen.getByRole('button', { name: 'もう一度確かめる' })).toBeTruthy();
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
  });
});

describe('端末の時計では決めない', () => {
  it('端末では期限を過ぎていても、お店がまだ仮押さえと答える間は門を開けない', async () => {
    await toUnconfirmed();
    vi.setSystemTime(new Date(NOW + 3_600_000));
    const stale = booking({ version: 2, holdExpiresAt: new Date(NOW + 600000).toISOString(), holdState: 'held' });
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [stale] }).mockResolvedValueOnce({ success: true, data: [stale] });
    fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
    await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
    expect(screen.getByText('ご予約の内容')).toBeTruthy();
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
  });

  it('お店が holdState を返さない（古いお店側）間は、端末で期限を過ぎていても門を開けない', async () => {
    await toUnconfirmed();
    vi.setSystemTime(new Date(NOW + 3_600_000));
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [booking({ version: 2 })] });
    fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
    await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
    expect(seat.cancel).not.toHaveBeenCalled();
    expect(seat.hold).toHaveBeenCalledTimes(1);
  });
});

describe('持ち直しの後の扱い', () => {
  async function toReheld() {
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    mineOnce('held');
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(alertText()).toContain(TEXT.notSent));
  }

  it('送り直しを断られて（400）も控えは解かず、離れる時は門で確かめる', async () => {
    await toReheld();
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(400, { error: 'invalid_customer_details' }));
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(seat.confirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: '予約を確定する' }).hasAttribute('disabled')).toBe(false));
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
    mineOnce('confirmed');
    fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
    expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
    expect(seat.hold).toHaveBeenCalledTimes(1);
  });

  it('送り直しても控えの期限は最初に控えた時から24時間のまま（延びない）', async () => {
    await toReheld();
    expect(await storedUnconfirmedEntry('st')).toEqual({ holdId: 'h-1', expiresAt: NOW + 24 * 60 * 60 * 1000 });
    vi.setSystemTime(new Date(NOW + 60_000));
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(400, { error: 'invalid_customer_details' }));
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(seat.confirm).toHaveBeenCalledTimes(2));
    expect(await storedUnconfirmedEntry('st')).toEqual({ holdId: 'h-1', expiresAt: NOW + 24 * 60 * 60 * 1000 });
  });

  it('席を返し終わるまで読み直さない（返した後の状態で決める）', async () => {
    await toReheld();
    let released!: (value: { success: true; data: RestaurantCustomerBooking }) => void;
    vi.mocked(seat.cancel).mockReturnValueOnce(new Promise((resolve) => { released = resolve; }));
    mineOnce('held');
    mineOnce('cancelled');
    fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
    await act(async () => { await Promise.resolve(); });
    expect(seat.mine).toHaveBeenCalledTimes(2);
    await act(async () => { released({ success: true, data: booking({ status: 'cancelled', version: 3 }) }); });
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
  });
});

type ReleaseReply = 'ok' | 'other' | '409' | '500' | 'network' | 'shape';
function releaseOnce(kind: ReleaseReply) {
  if (kind === 'ok') vi.mocked(seat.cancel).mockResolvedValueOnce({ success: true, data: booking({ status: 'cancelled', version: 3 }) });
  else if (kind === 'other') vi.mocked(seat.cancel).mockResolvedValueOnce({ success: true, data: booking({ id: 'h-other', status: 'cancelled', version: 3 }) });
  else if (kind === 'shape') vi.mocked(seat.cancel).mockResolvedValueOnce({ success: true, data: booking({ version: 3 }) });
  else vi.mocked(seat.cancel).mockRejectedValueOnce(kind === 'network' ? err(undefined) : err(Number(kind), { error: kind === '409' ? 'version_conflict' : 'internal' }));
}
const RELEASES: ReleaseReply[] = ['ok', 'other', '409', '500', 'network', 'shape'];
const RELEASE_CASES: Array<[ReleaseReply, State]> = RELEASES.flatMap((kind) => STATES.map((after) => [kind, after] as [ReleaseReply, State]));
const opens = (after: State) => after === 'cancelled' || after === 'expired';

describe('仮押さえを返す返事 × 返した後の読み直し（読み直しで取り消し済み・期限切れと分かった時だけ門が開く。返した返事は見ない）', () => {
  async function expectAfterLeave(after: State) {
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
    if (opens(after)) {
      expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
      await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
      return;
    }
    if (after === 'confirmed') {
      expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
      return;
    }
    await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
    expect(screen.getByText('ご予約の内容')).toBeTruthy();
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
    expect(seat.hold).toHaveBeenCalledTimes(1);
  }

  describe('分からないまま ← 時刻を選び直す', () => {
    it.each(RELEASE_CASES)('返す返事 %s・読み直し %s', async (kind, after) => {
      await toUnconfirmed();
      mineOnce('held');
      releaseOnce(kind);
      mineOnce(after);
      fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
      await expectAfterLeave(after);
    });
  });

  describe('まだ仮押さえで持ち直しの後に ← 時刻を選び直す（先の確定が後から通った場合も含む）', () => {
    it.each(RELEASE_CASES)('返す返事 %s・読み直し %s', async (kind, after) => {
      open();
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByText('ご予約の内容');
      vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
      mineOnce('held');
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      await waitFor(() => expect(alertText()).toContain(TEXT.notSent));
      mineOnce('held');
      releaseOnce(kind);
      mineOnce(after);
      fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
      await expectAfterLeave(after);
    });
  });

  describe('開き直し', () => {
    it.each(RELEASE_CASES)('返す返事 %s・読み直し %s', async (kind, after) => {
      await rememberUnconfirmedHold('st', 'h-1');
      mineOnce('held');
      releaseOnce(kind);
      mineOnce(after);
      open();
      if (after === 'confirmed') {
        expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
        return;
      }
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
      if (opens(after)) {
        await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
        fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
        await screen.findByText('ご予約の内容');
        expect(seat.hold).toHaveBeenCalledTimes(1);
        return;
      }
      await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      // 門は閉じたまま：［次へ］はもう一度照合し、読めなければ仮押さえを作らない。
      mineOnce('unknown');
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      expect(seat.hold).not.toHaveBeenCalled();
    });
  });
});

describe('店の切り替え × 返事の遅れ × 結果（前の店の返事は次の店の画面に効かず、前の店を開くと分かる）', () => {
  type Delay = '照合' | '返却' | '送信' | '一覧' | '端末の戻るの門';
  type Next = '読み込み中' | '読み込み済み' | 'B にも控えがある';
  type Result = 'confirmed' | 'cancelled' | 'expired' | 'unknown';
  const DELAYS: Delay[] = ['照合', '返却', '送信', '一覧', '端末の戻るの門'];
  const NEXTS: Next[] = ['読み込み中', '読み込み済み', 'B にも控えがある'];
  const RESULTS: Result[] = ['confirmed', 'cancelled', 'expired', 'unknown'];
  const CASES = DELAYS.flatMap((d) => NEXTS.flatMap((n) => RESULTS.map((r) => [d, n, r] as [Delay, Next, Result])));
  const STORE_A = { id: 'st', name: '見本 本店', timezone: 'Asia/Tokyo' };
  const STORE_B = { id: 'st2', name: '見本 二号店', timezone: 'Asia/Tokyo' };
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((ok, ng) => { resolve = ok; reject = ng; });
    return { promise, resolve, reject };
  }
  type Rows = { success: true; data: RestaurantCustomerBooking[] };
  let coursesB: ReturnType<typeof deferred<{ success: true; data: [] }>> | null;

  beforeEach(() => {
    coursesB = null;
    vi.mocked(seat.link).mockImplementation(async (token: string) => ({ success: true, data: token === 'tok2' ? STORE_B : STORE_A }) as never);
    vi.mocked(seat.courses).mockImplementation(async (id: string) => (id === 'st2' && coursesB ? coursesB.promise : { success: true, data: [] }) as never);
    vi.mocked(seat.availability).mockImplementation(async (storeId, date, guestCount) => ({
      success: true,
      data: { storeId, date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
    }));
  });

  /** 店 A で返事を遅らせ、届ける関数を返す。 */
  async function delayOnA(delay: Delay): Promise<(result: Result) => void> {
    const rowsOf = (result: Result, d: ReturnType<typeof deferred<Rows>>) => (result === 'unknown' ? d.reject(err(500)) : d.resolve({ success: true, data: [rowFor(result)] }));
    if (delay === '照合' || delay === '送信') {
      open();
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByText('ご予約の内容');
      if (delay === '照合') {
        const d = deferred<Rows>();
        vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
        vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
        fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
        await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
        return (result) => rowsOf(result, d);
      }
      const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
      vi.mocked(seat.confirm).mockReturnValueOnce(d.promise);
      fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
      await waitFor(() => expect(seat.confirm).toHaveBeenCalledTimes(1));
      return (result) => (result === 'confirmed' ? d.resolve({ success: true, data: rowFor('confirmed') }) : d.reject(err(500)));
    }
    await toUnconfirmed();
    if (delay === '返却') {
      const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
      mineOnce('held');
      vi.mocked(seat.cancel).mockReturnValueOnce(d.promise);
      fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
      await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
      return () => d.resolve({ success: true, data: booking({ status: 'cancelled', version: 3 }) });
    }
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    if (delay === '一覧') fireEvent.click(screen.getByRole('button', { name: '予約の一覧で確かめる' }));
    else await act(async () => { go(-1); });
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
    return (result) => rowsOf(result, d);
  }

  /** B の画面：A の結果（受け付けました・知らせ・確認の画面）が出ていない。 */
  function expectNoResultOfA() {
    expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
    expect(screen.queryByText('ご予約の内容')).toBeNull();
    expect(screen.queryByText(STORE_A.name, { exact: false })).toBeNull();
    const alerts = screen.queryAllByRole('alert').map((node) => node.textContent).join('\n');
    for (const text of [TEXT.unknown, TEXT.cancelled, TEXT.expired, TEXT.notSent]) expect(alerts).not.toContain(text);
  }

  it.each(CASES)('遅れ %s・B は %s・A の結果 %s', async (delay, next, result) => {
    if (next === 'B にも控えがある') await rememberUnconfirmedHold('st2', 'h-b');
    const deliver = await delayOnA(delay);
    const cancelsBefore = vi.mocked(seat.cancel).mock.calls.length;
    if (next === '読み込み中') coursesB = deferred();
    if (next === 'B にも控えがある') vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
    await act(async () => { go('/restaurant/reserve/tok2?guestCount=2'); });
    if (next === '読み込み済み') await screen.findByRole('radio', { name: '19:00 空きあり' });
    if (next === 'B にも控えがある') await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
    const minesBefore = vi.mocked(seat.mine).mock.calls.length;
    await act(async () => { deliver(result); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    if (coursesB) await act(async () => { coursesB!.resolve({ success: true, data: [] }); });
    await screen.findByRole('radio', { name: '19:00 空きあり' });
    expectNoResultOfA();
    // 前の画面の返事で URL も動かさない（次の店の URL のまま）。
    expect(here?.pathname).toBe('/restaurant/reserve/tok2');
    expect(here?.search).toBe('?guestCount=2');
    // 前の店の返事の続き（読み直し・返却）は行わない。控えはそれぞれの店に残る。
    expect(vi.mocked(seat.mine).mock.calls.length).toBe(minesBefore);
    expect(vi.mocked(seat.cancel).mock.calls.length).toBe(cancelsBefore);
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
    if (next === 'B にも控えがある') {
      expect(alertText()).toContain(TEXT.blocked);
      expect(await storedUnconfirmedHold('st2')).toBe('h-b');
    } else {
      expect(screen.queryByText(TEXT.blocked, { exact: false })).toBeNull();
      fireEvent.click(screen.getByRole('radio', { name: '19:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await waitFor(() => expect(seat.hold).toHaveBeenLastCalledWith(expect.objectContaining({ storeId: 'st2' })));
    }
    // A を開き直すと、A の控えを照合して A の結果が分かる。
    mineOnce(result);
    await act(async () => { go('/restaurant/reserve/tok?guestCount=2'); });
    await waitFor(() => expect(seat.mine).toHaveBeenLastCalledWith('st', 'h-1'));
    if (result === 'confirmed') {
      expect(await screen.findByText('ご予約を受け付けました')).toBeTruthy();
      expect(screen.getByText(STORE_A.name, { exact: false, selector: 'dd' })).toBeTruthy();
      expect(screen.queryByText(STORE_B.name, { exact: false })).toBeNull();
      await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
    } else if (result === 'unknown') {
      await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      expect(await storedUnconfirmedHold('st')).toBe('h-1');
    } else {
      await waitFor(async () => expect(await storedUnconfirmedHold('st')).toBeNull());
      expect(screen.queryByText(TEXT.blocked, { exact: false })).toBeNull();
    }
  });

  describe('店を替える時に席を返すか（確定を一度も送っていない仮押さえだけ返す。送った物・結果が分からない物は返さない）', () => {
    type HoldState = '確定を送る前' | '仮押さえの返事が離れた後に届く' | '確定を送っている間' | '結果が分からない' | '持ち直しの後' | '確定を断られた後（400）';
    const HOLD_CASES: Array<[HoldState, boolean]> = [
      ['確定を送る前', true], ['仮押さえの返事が離れた後に届く', true],
      ['確定を送っている間', false], ['結果が分からない', false], ['持ち直しの後', false], ['確定を断られた後（400）', false],
    ];
    async function toConfirmView() {
      open();
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
      await screen.findByText('ご予約の内容');
    }
    it.each(HOLD_CASES)('%s → 返す %s', async (state, releases) => {
      let lateHold: ReturnType<typeof deferred<{ success: true; data: RestaurantCustomerBooking }>> | null = null;
      if (state === '確定を送る前') await toConfirmView();
      else if (state === '仮押さえの返事が離れた後に届く') {
        lateHold = deferred();
        vi.mocked(seat.hold).mockReturnValueOnce(lateHold.promise);
        open();
        fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
        fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
        await waitFor(() => expect(seat.hold).toHaveBeenCalledTimes(1));
      } else if (state === '確定を送っている間') {
        await toConfirmView();
        vi.mocked(seat.confirm).mockReturnValueOnce(new Promise(() => {}));
        fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
        await waitFor(() => expect(seat.confirm).toHaveBeenCalledTimes(1));
      } else if (state === '結果が分からない') await toUnconfirmed();
      else {
        await toConfirmView();
        if (state === '持ち直しの後') {
          vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
          mineOnce('held');
        } else vi.mocked(seat.confirm).mockRejectedValueOnce(err(400, { error: 'invalid_customer_details' }));
        fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
        await waitFor(() => expect(screen.getByRole('button', { name: '予約を確定する' }).hasAttribute('disabled')).toBe(false));
      }
      await act(async () => { go('/restaurant/reserve/tok2?guestCount=2'); });
      await screen.findByRole('radio', { name: '19:00 空きあり' });
      if (lateHold) await act(async () => { lateHold!.resolve({ success: true, data: booking() }); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      if (releases) expect(seat.cancel).toHaveBeenCalledWith('h-1', 1);
      else expect(seat.cancel).not.toHaveBeenCalled();
    });
  });

  it('一覧から新しく予約して確定 503 の照合を待つ間に、履歴で一覧へ直接戻ったら、古い照合の受付済みで受け付けましたへ進まない', async () => {
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [] });
    open('/restaurant/reserve/tok?view=mine&guestCount=2');
    fireEvent.click(await screen.findByRole('button', { name: '新しく予約する' }));
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    fireEvent.click(screen.getByRole('button', { name: 'この時刻で進む' }));
    await screen.findByText('ご予約の内容');
    const d = deferred<Rows>();
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(503));
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    fireEvent.click(screen.getByRole('button', { name: '予約を確定する' }));
    await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(2));
    vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [] });
    await act(async () => { go(-2); });
    await screen.findByRole('button', { name: '新しく予約する' });
    await act(async () => { d.resolve({ success: true, data: [rowFor('confirmed')] }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
    expect(await storedUnconfirmedHold('st')).toBe('h-1');
  });

  describe('URL の移動（系列店への移動の返事が遅れる）', () => {
    const C = { storeId: 'c', storeName: '見本 東口店', distanceKm: 0.8, startsAt: new Date('2026-10-07T19:00:00+09:00').toISOString(), endsAt: new Date('2026-10-07T21:00:00+09:00').toISOString(), bookingUrl: 'https://liff.line.me/c' };
    let assign: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      assign = vi.fn();
      vi.spyOn(window.location, 'assign').mockImplementation(assign as never);
      // A の 19:30 は満席：系列店の案内を出す。
      vi.mocked(seat.availability).mockImplementation(async (storeId, date, guestCount) => ({
        success: true,
        data: { storeId, date, guestCount, slots: [...slots(date), { ...slots(date)[1]!, startsAt: new Date(`${date}T19:30:00+09:00`).toISOString(), available: false, remainingTables: 0 }], cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
      }));
      vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [C] } as never);
    });
    afterEach(() => { vi.restoreAllMocks(); });
    async function referOnA() {
      const d = deferred<{ success: true; data: { bookingUrl: string } }>();
      vi.mocked(seat.referral).mockReturnValueOnce(d.promise as never);
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'この店で予約する' }));
      await waitFor(() => expect(seat.referral).toHaveBeenCalledTimes(1));
      return () => d.resolve({ success: true, data: { bookingUrl: C.bookingUrl } });
    }

    it('対照：同じ画面のままなら、返事で系列店へ移る', async () => {
      const deliver = await referOnA();
      await act(async () => { deliver(); });
      expect(assign).toHaveBeenCalledWith(C.bookingUrl);
    });

    it.each(NEXTS.flatMap((n) => (['B で届く', 'A に戻ってから届く'] as const).map((w) => [n, w] as [Next, typeof w])))('B は %s・%s：前の画面の返事で URL を動かさない', async (next, when) => {
      if (next === 'B にも控えがある') await rememberUnconfirmedHold('st2', 'h-b');
      const deliver = await referOnA();
      if (next === '読み込み中') coursesB = deferred();
      if (next === 'B にも控えがある') vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
      await act(async () => { go('/restaurant/reserve/tok2?guestCount=2'); });
      if (next === '読み込み済み') await screen.findByRole('radio', { name: '19:00 空きあり' });
      if (next === 'B にも控えがある') await waitFor(() => expect(alertText()).toContain(TEXT.blocked));
      if (when === 'A に戻ってから届く') {
        if (coursesB) await act(async () => { coursesB!.resolve({ success: true, data: [] }); });
        await act(async () => { go('/restaurant/reserve/tok?guestCount=2'); });
        await screen.findByRole('button', { name: 'この店で予約する' });
      }
      await act(async () => { deliver(); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(assign).not.toHaveBeenCalled();
      expect(seat.referral).toHaveBeenCalledTimes(1);
    });
  });
});

describe('控えの24時間は開いたままでも延びない', () => {
  it('24時間ちょうどに門を押すと照合せずに開き、控えは端末に戻らない', async () => {
    await toUnconfirmed();
    vi.setSystemTime(new Date(NOW + 24 * 60 * 60 * 1000));
    fireEvent.click(screen.getByRole('button', { name: '← 時刻を選び直す' }));
    expect(await screen.findByRole('button', { name: 'この時刻で進む' })).toBeTruthy();
    expect(seat.mine).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('musubo-seat-unconfirmed-v1')).toBeNull();
  });
});
