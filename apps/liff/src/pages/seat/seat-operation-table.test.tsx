// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type Location, type NavigateFunction } from 'react-router-dom';
import {
  defaultRestaurantReservationForm,
  type CustomerSeatWaitlist,
  type RestaurantCustomerBooking,
  type RestaurantCustomerSlot,
} from '@line-crm/shared';

/**
 * 席の予約の「今の操作」の表（use-seat-operation.ts）。
 * 操作（照合・返却・仮押さえ・確定・変更・再読込・一覧・取り消し・待ち解除・移動）の返事を遅らせ、その間に利用者が段・URL を変える
 * （端末の戻る・一覧へ直接戻る・戻ってから進む・画面の上の戻るボタン・店替え・閉じる）。
 * 返事が届いても、離れた直後と何も変わらないことを見る：段と画面（画面の HTML）・URL・busy（画面の HTML に出る）・控え（端末）・お店への呼び出し
 * （席を返したかを含む）。例外は1つだけ：離れた後に届いた仮押さえ（確定は送っていない）は返す。
 * もう一度押す：押下が効かなければ、何もしなかった時（対照）と同じ結果になる。新しい操作が始まったら、古い返事は何も変えない。
 * 除いた組：押すボタンが無い操作の「もう一度押す」、最初の段・一覧の段で始まる操作の「上の戻るボタン」（上は LIFF を閉じる × だけ）。
 */

// ほかの試験と並べて重い時も、待ち（1秒）を越えて揺れないようにする。
configure({ asyncUtilTimeout: 15000 });
vi.setConfig({ testTimeout: 120000 });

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
const { rememberUnconfirmedHold } = await import('../../lib/seat-unconfirmed.js');
const liff = (await import('@line/liff')).default;

const NOW = Date.parse('2026-10-07T00:00:00Z');
const KEY = 'musubo-seat-unconfirmed-v1';
const STORE_A = { id: 'st', name: '見本 本店', timezone: 'Asia/Tokyo' };
const STORE_B = { id: 'st2', name: '見本 二号店', timezone: 'Asia/Tokyo' };
const COURSE = { id: 'season', name: '季節のコース', price: 8800, durationMinutes: 120, allergens: [], photoUrl: null };
const REFERRAL = { storeId: 'c', storeName: '見本 東口店', distanceKm: 0.8, startsAt: new Date('2026-10-07T19:00:00+09:00').toISOString(), endsAt: new Date('2026-10-07T21:00:00+09:00').toISOString(), bookingUrl: 'https://liff.line.me/c' };
let coldUserSeq = 0;

function slots(date: string, full = false): RestaurantCustomerSlot[] {
  const list = ['18:00', '19:00'].map((hm) => {
    const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
    return { startsAt, endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(), available: true, remainingTables: 3, seatTypes: ['table'] };
  });
  return full ? [...list, { ...list[1]!, startsAt: new Date(`${date}T19:30:00+09:00`).toISOString(), available: false, remainingTables: 0 }] : list;
}
function booking(overrides: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'h-1', storeId: 'st', startsAt: new Date('2026-10-07T19:00:00+09:00').toISOString(), endsAt: new Date('2026-10-07T21:00:00+09:00').toISOString(),
    guestCount: 2, status: 'pending', version: 1, holdExpiresAt: new Date(NOW + 600000).toISOString(),
    note: null, customerPhone: null, seatType: 'table', ...overrides,
  };
}
function waitlistItem(overrides: Partial<CustomerSeatWaitlist> = {}): CustomerSeatWaitlist {
  return {
    id: 'w-1',
    store_id: 'st',
    store_name: '見本 本店',
    starts_at: new Date('2026-10-08T19:00:00+09:00').toISOString(),
    ends_at: new Date('2026-10-08T21:00:00+09:00').toISOString(),
    guest_count: 2,
    status: 'waiting',
    hold_minutes: 30,
    hold_expires_at: null,
    created_at: '2026-10-07T00:00:00Z',
    ...overrides,
  };
}
function err(status: number | undefined, body?: Record<string, unknown>) {
  return Object.assign(new Error(`API ${status ?? 'network'}`), status === undefined ? {} : { status, body: { success: false, ...body } });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, ng) => { resolve = ok; reject = ng; });
  return { promise, resolve, reject };
}
const never = () => new Promise<never>(() => {});

type Reply = 'confirmed' | 'cancelled' | 'expired' | 'unknown';
const REPLIES: Reply[] = ['confirmed', 'cancelled', 'expired', 'unknown'];
type Rows = { success: true; data: RestaurantCustomerBooking[] };
function rowFor(state: Exclude<Reply, 'unknown'> | 'held'): RestaurantCustomerBooking {
  if (state === 'held') return booking({ version: 2, holdState: 'held' });
  if (state === 'confirmed') return booking({ status: 'confirmed', version: 2, holdExpiresAt: null });
  if (state === 'cancelled') return booking({ status: 'cancelled', version: 2, holdExpiresAt: null });
  return booking({ holdState: 'expired' });
}
/** お店の照合（hold.id を読み直す・一覧を読む）の返事。 */
function rowsReply(d: ReturnType<typeof deferred<Rows>>) {
  return (reply: Reply) => (reply === 'unknown' ? d.reject(err(500)) : d.resolve({ success: true, data: [rowFor(reply)] }));
}

let go: NavigateFunction = () => {};
let here: Location | null = null;
let assign: ReturnType<typeof vi.fn>;
function Probe() { go = useNavigate(); here = useLocation(); return null; }
/** 前に予約の一覧の履歴がある所から開く（日時の段で始まる操作にも戻る先がある）。 */
function open(entries = ['/restaurant/reserve/tok?view=mine&guestCount=2', '/restaurant/reserve/tok?guestCount=2'], index = 1) {
  render(
    <MemoryRouter initialEntries={entries} initialIndex={index}>
      <Routes>
        <Route path="/restaurant/reserve/:token" element={<><SeatReserve /><Probe /></>} />
      </Routes>
    </MemoryRouter>,
  );
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
async function settle() {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

function prime() {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  window.localStorage.clear();
  setLiffContext({ liffId: 'liff', lineUserId: 'U-1', idToken: 'fixture' });
  vi.mocked(liff.getProfile).mockResolvedValue({ displayName: '見本 太郎', userId: 'U-1' });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } } as never);
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountName: '見本 アカウント' } } as never);
  vi.mocked(api.bookingSettings).mockResolvedValue({ booking_window_days: 60 } as never);
  vi.mocked(api.seatWaitlists).mockResolvedValue({ waitlist: [] });
  vi.mocked(seat.link).mockImplementation(async (token: string) => ({ success: true, data: token === 'tok2' ? STORE_B : STORE_A }) as never);
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.availability).mockImplementation(async (storeId, date, guestCount) => ({
    success: true,
    data: { storeId, date, guestCount, slots: slots(date), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
  }));
  // 用意の後に始まるお店への呼び出しは返事をしない（見る返事は遅らせた1つだけ）。
  for (const fn of [seat.mine, seat.hold, seat.confirm, seat.cancel, seat.reschedule, seat.referral, api.cancelSeatWaitlist]) {
    vi.mocked(fn).mockImplementation(never as never);
  }
  assign = vi.fn();
  vi.spyOn(window.location, 'assign').mockImplementation(assign as never);
}

async function toConfirm() {
  vi.mocked(seat.hold).mockResolvedValueOnce({ success: true, data: booking() });
  open();
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  click('この時刻で進む');
  await waitFor(() => expect(screen.getByRole('button', { name: '予約を確定する' }).hasAttribute('disabled')).toBe(false));
}
async function toUnknown() {
  await toConfirm();
  vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
  vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
  click('予約を確定する');
  await screen.findByRole('button', { name: 'もう一度確かめる' });
  await settle();
}
/** 端末に控えがあり、開いた時の照合は読めなかった（日時の段）。 */
async function openWithUnknown() {
  await rememberUnconfirmedHold('st', 'h-1');
  vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
  open();
  fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
  await waitFor(() => expect(seat.mine).toHaveBeenCalledTimes(1));
  await settle();
}
/** 1件確定して完了画面から予約の一覧を開く（前に履歴があり、控えは残っていない状態）。 */
async function toMineWithBooking(waitlists: CustomerSeatWaitlist[] = []) {
  await toConfirm();
  const existing = booking({
    id: 'b-1',
    startsAt: new Date('2026-10-08T19:00:00+09:00').toISOString(),
    endsAt: new Date('2026-10-08T21:00:00+09:00').toISOString(),
    status: 'confirmed',
    version: 2,
    holdExpiresAt: null,
  });
  vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: existing });
  click('予約を確定する');
  await screen.findByText('ご予約を受け付けました');
  vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [existing] });
  vi.mocked(api.seatWaitlists).mockResolvedValueOnce({ waitlist: waitlists });
  click('予約を変更する・取り消す');
  await screen.findByRole('button', { name: '日時・人数を変更する' });
  await settle();
  return existing;
}
async function waitCalls(fn: unknown, n: number) {
  await waitFor(() => expect(vi.mocked(fn as () => void)).toHaveBeenCalledTimes(n));
}

type Started = { deliver: (reply: Reply) => void; again: (() => void) | null };
const NO_AGAIN_OPS = new Set([
  '端末の戻るの門（日時）',
  '開いた時の照合（日時）',
  '一覧の読み込み（一覧）',
  '予約取り消し後の再取得（一覧）',
  'キャンセル待ち解除（一覧）',
  'キャンセル待ち解除404の確認（一覧）',
]);
/** 操作を始め、返事を遅らせる。again はその操作のボタンをもう一度押す（ボタンが無い操作は null）。 */
const OPS: Record<string, () => Promise<Started>> = {
  '確定直後の照合（確認）': async () => {
    await toConfirm();
    const d = deferred<Rows>();
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('予約を確定する');
    await waitCalls(seat.mine, 1);
    return { deliver: rowsReply(d), again: () => click('予約を確定する') };
  },
  'もう一度確かめる（確認）': async () => {
    await toUnknown();
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('もう一度確かめる');
    await waitCalls(seat.mine, 2);
    return { deliver: rowsReply(d), again: () => click('もう一度確かめる') };
  },
  '選び直しの門（確認）': async () => {
    await toUnknown();
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('← 時刻を選び直す');
    await waitCalls(seat.mine, 2);
    return { deliver: rowsReply(d), again: () => click('← 時刻を選び直す') };
  },
  '端末の戻るの門（日時）': async () => {
    await toUnknown();
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    await act(async () => { go(-1); });
    await waitCalls(seat.mine, 2);
    return { deliver: rowsReply(d), again: null };
  },
  '次への門（日時）': async () => {
    await openWithUnknown();
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('この時刻で進む');
    await waitCalls(seat.mine, 2);
    return { deliver: rowsReply(d), again: () => click('この時刻で進む') };
  },
  'コースの次への門（コース）': async () => {
    vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [COURSE] });
    await openWithUnknown();
    click('この時刻で進む');
    await screen.findByRole('button', { name: 'このコースで進む' });
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('このコースで進む');
    await waitCalls(seat.mine, 2);
    return { deliver: rowsReply(d), again: () => click('このコースで進む') };
  },
  '一覧から新しく予約の門（一覧）': async () => {
    await toUnknown();
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor('confirmed')] });
    click('予約の一覧で確かめる');
    const createBtn = await screen.findByRole('button', { name: '新しく予約する' });
    await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));
    await settle();
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('新しく予約する');
    await waitCalls(seat.mine, 3);
    return { deliver: rowsReply(d), again: () => click('新しく予約する') };
  },
  '開いた時の照合（日時）': async () => {
    await rememberUnconfirmedHold('st', 'h-1');
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    open();
    await screen.findByRole('radio', { name: '19:00 空きあり' });
    await waitCalls(seat.mine, 1);
    return { deliver: rowsReply(d), again: null };
  },
  '返却（門の中・確認）': async () => {
    await toUnknown();
    const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor('held')] });
    vi.mocked(seat.cancel).mockReturnValueOnce(d.promise);
    click('← 時刻を選び直す');
    await waitFor(() => expect(seat.cancel).toHaveBeenCalledWith('h-1', 2));
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: booking({ status: 'cancelled', version: 3 }) }) : d.reject(err(reply === 'cancelled' ? 409 : reply === 'expired' ? 410 : 500))),
      again: () => click('← 時刻を選び直す'),
    };
  },
  ...(['日時', 'コース'] as const).reduce<Record<string, () => Promise<Started>>>((all, step) => ({
    ...all,
    [`仮押さえ（${step}）`]: async () => {
      if (step === 'コース') vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [COURSE] });
      open();
      fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
      const button = step === 'コース' ? 'このコースで進む' : 'この時刻で進む';
      if (step === 'コース') {
        click('この時刻で進む');
        await screen.findByRole('button', { name: button });
      }
      const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
      vi.mocked(seat.hold).mockReturnValueOnce(d.promise);
      click(button);
      await waitCalls(seat.hold, 1);
      return {
        deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: booking() })
          : d.reject(reply === 'cancelled' ? err(409, { error: 'slot_conflict' }) : reply === 'expired' ? err(400, { error: 'course_period_unavailable' }) : err(500))),
        again: () => click(button),
      };
    },
  }), {}),
  '確定（確認）': async () => {
    await toConfirm();
    const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.confirm).mockReturnValueOnce(d.promise);
    click('予約を確定する');
    await waitCalls(seat.confirm, 1);
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: rowFor('confirmed') })
        : d.reject(reply === 'cancelled' ? err(400, { error: 'invalid_customer_details' }) : reply === 'expired' ? err(400, { error: 'hold_expired' }) : err(500))),
      again: () => click('予約を確定する'),
    };
  },
  '確定の控え準備（確認）': async () => {
    await toConfirm();
    setLiffContext({ liffId: 'liff', lineUserId: `U-cold-${++coldUserSeq}`, idToken: 'fixture' });
    const d = deferred<ArrayBuffer>();
    vi.spyOn(crypto.subtle, 'digest').mockReturnValueOnce(d.promise);
    click('予約を確定する');
    await waitFor(() => expect(crypto.subtle.digest).toHaveBeenCalledTimes(1));
    return {
      deliver: (reply) => {
        if (reply === 'confirmed') vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: rowFor('confirmed') });
        else if (reply === 'cancelled') vi.mocked(seat.confirm).mockRejectedValueOnce(err(400, { error: 'invalid_customer_details' }));
        else if (reply === 'expired') vi.mocked(seat.confirm).mockRejectedValueOnce(err(400, { error: 'hold_expired' }));
        else {
          vi.mocked(seat.confirm).mockRejectedValueOnce(err(500));
          vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
        }
        d.resolve(new Uint8Array(32).buffer);
      },
      again: () => click('予約を確定する'),
    };
  },
  'フォーム更新の再読込（確認）': async () => {
    await toConfirm();
    const d = deferred<{ success: true; data: unknown }>();
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(409, { error: 'reservation_form_changed' }));
    vi.mocked(seat.link).mockReturnValueOnce(d.promise as never);
    click('予約を確定する');
    await waitCalls(seat.link, 2);
    return {
      deliver: (reply) => (reply === 'confirmed'
        ? d.resolve({
            success: true,
            data: { ...STORE_A, reservationForm: { version: 2, definition: { ...defaultRestaurantReservationForm(), title: '更新後のご予約' } } },
          })
        : d.reject(err(500))),
      again: () => click('予約を確定する'),
    };
  },
  'アレルギー候補の再読込（確認）': async () => {
    await toConfirm();
    fireEvent.click(screen.getByRole('button', { name: /アレルギー/ }));
    // 窓は開いた時に読むので、中身（候補）が出るまで待つ。
    await screen.findByRole('checkbox', { name: '卵' });
    const sheet = screen.getByRole('dialog', { name: 'アレルギー' });
    fireEvent.click(within(sheet).getByRole('checkbox', { name: '卵' }));
    fireEvent.click(within(sheet).getByRole('button', { name: '決定' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await settle();
    const d = deferred<{ success: true; data: unknown }>();
    vi.mocked(seat.confirm).mockRejectedValueOnce(err(400, { error: 'allergy_option_unavailable' }));
    vi.mocked(seat.link).mockReturnValueOnce(d.promise as never);
    click('予約を確定する');
    await waitCalls(seat.link, 2);
    return {
      deliver: (reply) => (reply === 'confirmed'
        ? d.resolve({
            success: true,
            data: { ...STORE_A, allergyOptions: ['乳'], reservationForm: { version: 2, definition: { ...defaultRestaurantReservationForm(), title: '更新後のご予約' } } },
          })
        : d.reject(err(500))),
      again: () => click('予約を確定する'),
    };
  },
  '変更の送信（確認）': async () => {
    const existing = await toMineWithBooking();
    click('日時・人数を変更する');
    fireEvent.click(await screen.findByRole('radio', { name: '18:00 空きあり' }));
    click('この時刻で進む');
    await waitFor(() => expect(screen.getByRole('button', { name: 'この内容に変更する' }).hasAttribute('disabled')).toBe(false));
    const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.reschedule).mockReturnValueOnce(d.promise);
    click('この内容に変更する');
    await waitCalls(seat.reschedule, 1);
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: { ...existing, version: 3 } })
        : d.reject(reply === 'cancelled' ? err(409, { error: 'slot_conflict' }) : reply === 'expired' ? err(409, { error: 'version_conflict' }) : err(500))),
      again: () => click('この内容に変更する'),
    };
  },
  '一覧の読み込み（一覧）': async () => {
    await toUnknown();
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('予約の一覧で確かめる');
    await waitCalls(seat.mine, 2);
    return { deliver: rowsReply(d), again: null };
  },
  '予約の取り消し（一覧）': async () => {
    const existing = await toMineWithBooking();
    click('取り消す');
    const dialog = await screen.findByRole('alertdialog', { name: 'ご予約を取り消しますか' });
    const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.cancel).mockReturnValueOnce(d.promise);
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }));
    await waitCalls(seat.cancel, 1);
    return {
      deliver: (reply) => (reply === 'confirmed'
        ? d.resolve({ success: true, data: { ...existing, status: 'cancelled', version: 3 } })
        : d.reject(err(reply === 'cancelled' ? 409 : reply === 'expired' ? 410 : 500))),
      again: () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '取り消す' })),
    };
  },
  '予約取り消し後の再取得（一覧）': async () => {
    const existing = await toMineWithBooking();
    const other = booking({
      id: 'b-2',
      startsAt: new Date('2026-10-09T19:00:00+09:00').toISOString(),
      endsAt: new Date('2026-10-09T21:00:00+09:00').toISOString(),
      status: 'confirmed',
      version: 1,
      holdExpiresAt: null,
    });
    click('取り消す');
    const dialog = await screen.findByRole('alertdialog', { name: 'ご予約を取り消しますか' });
    const d = deferred<Rows>();
    vi.mocked(seat.cancel).mockResolvedValueOnce({ success: true, data: { ...existing, status: 'cancelled', version: 3 } });
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }));
    await waitCalls(seat.mine, 2);
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: [other] }) : d.reject(err(500))),
      again: null,
    };
  },
  'キャンセル待ち解除（一覧）': async () => {
    const wait = waitlistItem();
    await toMineWithBooking([wait]);
    click('登録を外す');
    const dialog = await screen.findByRole('alertdialog', { name: 'お知らせの登録を外しますか' });
    const d = deferred<{ status: string }>();
    vi.mocked(api.cancelSeatWaitlist).mockReturnValueOnce(d.promise);
    fireEvent.click(within(dialog).getByRole('button', { name: '登録を外す' }));
    await waitCalls(api.cancelSeatWaitlist, 1);
    return {
      deliver: (reply) => {
        if (reply === 'confirmed') d.resolve({ status: 'cancelled' });
        else if (reply === 'cancelled') {
          vi.mocked(api.seatWaitlists).mockResolvedValueOnce({ waitlist: [{ ...wait, status: 'cancelled' }] });
          d.reject(err(404));
        } else d.reject(err(500));
      },
      again: null,
    };
  },
  'キャンセル待ち解除404の確認（一覧）': async () => {
    const wait = waitlistItem();
    await toMineWithBooking([wait]);
    click('登録を外す');
    const dialog = await screen.findByRole('alertdialog', { name: 'お知らせの登録を外しますか' });
    const d = deferred<{ waitlist: CustomerSeatWaitlist[] }>();
    vi.mocked(api.cancelSeatWaitlist).mockRejectedValueOnce(err(404));
    vi.mocked(api.seatWaitlists).mockReturnValueOnce(d.promise);
    const beforeWaitlistCalls = vi.mocked(api.seatWaitlists).mock.calls.length;
    fireEvent.click(within(dialog).getByRole('button', { name: '登録を外す' }));
    await waitCalls(api.seatWaitlists, beforeWaitlistCalls + 1);
    return {
      deliver: (reply) => {
        if (reply === 'confirmed') {
          vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [rowFor('confirmed')] });
          d.resolve({ waitlist: [{ ...wait, status: 'converted' }] });
        } else if (reply === 'cancelled') {
          d.resolve({ waitlist: [{ ...wait, status: 'cancelled' }] });
        } else {
          d.reject(err(500));
        }
      },
      again: null,
    };
  },
  '系列店の再読込（日時）': async () => {
    vi.mocked(seat.availability).mockImplementation(async (storeId, date, guestCount) => ({
      success: true,
      data: { storeId, date, guestCount, slots: slots(date, true), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
    }));
    vi.mocked(seat.referrals).mockRejectedValueOnce(err(500));
    open();
    const retryBtn = await screen.findByRole('button', { name: 'もう一度読み込む' });
    const d = deferred<{ success: true; data: typeof REFERRAL[] }>();
    vi.mocked(seat.referrals).mockReturnValueOnce(d.promise as never);
    fireEvent.click(retryBtn);
    await waitCalls(seat.referrals, 2);
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: [REFERRAL] }) : d.reject(err(500))),
      again: () => fireEvent.click(screen.getByRole('button', { name: /もう一度読み込む|読み込んでいます/ })),
    };
  },
  '系列店への移動（日時）': async () => {
    vi.mocked(seat.availability).mockImplementation(async (storeId, date, guestCount) => ({
      success: true,
      data: { storeId, date, guestCount, slots: slots(date, true), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
    }));
    vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [REFERRAL] } as never);
    const d = deferred<{ success: true; data: { bookingUrl: string } }>();
    vi.mocked(seat.referral).mockReturnValueOnce(d.promise as never);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'この店で予約する' }));
    await waitCalls(seat.referral, 1);
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: { bookingUrl: REFERRAL.bookingUrl } })
        : d.reject(err(reply === 'cancelled' ? 409 : reply === 'expired' ? 410 : 500))),
      again: () => fireEvent.click(screen.getByRole('button', { name: /この店で予約する|移動しています/ })),
    };
  },
};

type Action = '戻る' | '一覧へ直接戻る' | '戻ってから進む' | '上の戻るボタン' | '店替え' | '閉じる' | 'もう一度押す';
const ACTIONS: Action[] = ['戻る', '一覧へ直接戻る', '戻ってから進む', '上の戻るボタン', '店替え', '閉じる', 'もう一度押す'];
const LEAVE: Record<Exclude<Action, 'もう一度押す'>, () => Promise<void>> = {
  '戻る': async () => { await act(async () => { go(-1); }); },
  // 履歴のいちばん前（予約の一覧）へ一度に戻る（間の段の門を通らない）。
  '一覧へ直接戻る': async () => { await act(async () => { go(-10); }); },
  '上の戻るボタン': async () => { fireEvent.click(screen.getByRole('button', { name: /日時の段に戻る|コースの段に戻る/ })); },
  '戻ってから進む': async () => { await act(async () => { go(-1); }); await settle(); await act(async () => { go(1); }); },
  '店替え': async () => { await act(async () => { go('/restaurant/reserve/tok2?guestCount=2'); }); },
  '閉じる': async () => { cleanup(); },
};

/** 見る5つ：段と画面（busy・知らせを含む HTML）・URL・控え（端末）・お店への呼び出し（席を返したか・系列店への移動を含む）。 */
function snapshot() {
  return {
    url: `${here?.pathname ?? ''}${here?.search ?? ''}`,
    screen: document.body.innerHTML,
    stored: window.localStorage.getItem(KEY),
    calls: {
      link: vi.mocked(seat.link).mock.calls.length,
      mine: vi.mocked(seat.mine).mock.calls.length,
      hold: vi.mocked(seat.hold).mock.calls.length,
      confirm: vi.mocked(seat.confirm).mock.calls.length,
      reschedule: vi.mocked(seat.reschedule).mock.calls.length,
      cancel: vi.mocked(seat.cancel).mock.calls.map((c) => c.join(':')),
      referrals: vi.mocked(seat.referrals).mock.calls.length,
      referral: vi.mocked(seat.referral).mock.calls.length,
      waitlists: vi.mocked(api.seatWaitlists).mock.calls.length,
      cancelWaitlist: vi.mocked(api.cancelSeatWaitlist).mock.calls.length,
      assign: assign.mock.calls.length,
    },
  };
}

async function run(op: string, action: Action | 'なし', reply: Reply) {
  prime();
  const started = await OPS[op]!();
  await settle();
  const before = snapshot();
  if (action === 'もう一度押す') started.again!();
  else if (action !== 'なし') await LEAVE[action]();
  await settle();
  const left = snapshot();
  await act(async () => { started.deliver(reply); });
  await settle();
  return { before, left, after: snapshot() };
}

const CELLS = Object.keys(OPS).flatMap((op) => ACTIONS.flatMap((action) => REPLIES.map((reply) => [op, action, reply] as [string, Action, Reply])))
  .filter(([op, action]) => !(action === 'もう一度押す' && NO_AGAIN_OPS.has(op)))
  .filter(([op, action]) => !(action === '上の戻るボタン' && /（日時）|（一覧）/.test(op)));

/** PUSH を2回挟んで同じ段・同じ入力条件へ進んだ後に、元の履歴キーへ直接 POP（go(-2)）する組。 */
const SAME_STEP_POP_OPS: Record<string, () => Promise<Started>> = {
  '日時の系列店移動（PUSH 経由で最初の履歴キーへ POP）': async () => {
    vi.mocked(seat.availability).mockImplementation(async (storeId, date, guestCount) => ({
      success: true,
      data: { storeId, date, guestCount, slots: slots(date, true), cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 },
    }));
    vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [REFERRAL] } as never);
    await rememberUnconfirmedHold('st', 'h-1');
    vi.mocked(seat.mine)
      .mockRejectedValueOnce(err(500))
      .mockResolvedValueOnce({ success: true, data: [] })
      .mockResolvedValueOnce({ success: true, data: [rowFor('cancelled')] });
    // k1（日時・startsAt=null）→ PUSH k2（一覧）→ PUSH k3（日時・startsAt=null、k1 と全入力が同一）
    open(['/restaurant/reserve/tok?guestCount=2'], 0);
    await waitCalls(seat.mine, 1);
    await settle();
    click('予約の一覧で確かめる');
    const createBtn = await screen.findByRole('button', { name: '新しく予約する' });
    await waitFor(() => expect(createBtn.hasAttribute('disabled')).toBe(false));
    click('新しく予約する');
    const referBtn = await screen.findByRole('button', { name: 'この店で予約する' });
    await settle();
    const d = deferred<{ success: true; data: { bookingUrl: string } }>();
    vi.mocked(seat.referral).mockReturnValueOnce(d.promise as never);
    fireEvent.click(referBtn);
    await waitCalls(seat.referral, 1);
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: { bookingUrl: REFERRAL.bookingUrl } })
        : d.reject(err(reply === 'cancelled' ? 409 : reply === 'expired' ? 410 : 500))),
      again: null,
    };
  },
  'コースの門（POP 済み履歴キーへ PUSH 経由で再 POP）': async () => {
    vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [COURSE] });
    await rememberUnconfirmedHold('st', 'h-1');
    vi.mocked(seat.mine).mockRejectedValueOnce(err(500));
    open(['/restaurant/reserve/tok?guestCount=2'], 0);
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    await waitCalls(seat.mine, 1);
    await settle();
    click('この時刻で進む');
    await screen.findByRole('button', { name: 'このコースで進む' });
    click('日時の段に戻る');
    await screen.findByRole('button', { name: 'この時刻で進む' });
    // go(-1) でコース（k2）を POP で開き、そこから PUSH（日時）→ PUSH（コース）して go(-2) で k2 へ直接戻る。
    await act(async () => { go(-1); });
    await screen.findByRole('button', { name: 'このコースで進む' });
    click('日時の段に戻る');
    await screen.findByRole('button', { name: 'この時刻で進む' });
    click('この時刻で進む');
    await screen.findByRole('button', { name: 'このコースで進む' });
    const d = deferred<Rows>();
    vi.mocked(seat.mine).mockReturnValueOnce(d.promise);
    click('このコースで進む');
    await waitCalls(seat.mine, 2);
    return { deliver: rowsReply(d), again: null };
  },
  'コースの仮押さえ（POP 済み履歴キーへ PUSH 経由で再 POP）': async () => {
    vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [COURSE] });
    open(['/restaurant/reserve/tok?guestCount=2'], 0);
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    click('この時刻で進む');
    await screen.findByRole('button', { name: 'このコースで進む' });
    click('日時の段に戻る');
    await screen.findByRole('button', { name: 'この時刻で進む' });
    // go(-1) でコース（k2）を POP で開き、そこから PUSH（日時）→ PUSH（コース）して go(-2) で k2 へ戻る。
    await act(async () => { go(-1); });
    await screen.findByRole('button', { name: 'このコースで進む' });
    click('日時の段に戻る');
    await screen.findByRole('button', { name: 'この時刻で進む' });
    click('この時刻で進む');
    await screen.findByRole('button', { name: 'このコースで進む' });
    const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.hold).mockReturnValueOnce(d.promise);
    click('このコースで進む');
    await waitCalls(seat.hold, 1);
    return {
      deliver: (reply) => (reply === 'confirmed' ? d.resolve({ success: true, data: booking() })
        : d.reject(reply === 'cancelled' ? err(409, { error: 'slot_conflict' }) : reply === 'expired' ? err(400, { error: 'course_period_unavailable' }) : err(500))),
      again: null,
    };
  },
  '一覧の取り消し（?view=mine から PUSH 経由で最初の履歴へ POP）': async () => {
    const existing = booking({
      id: 'b-1',
      startsAt: new Date('2026-10-08T19:00:00+09:00').toISOString(),
      endsAt: new Date('2026-10-08T21:00:00+09:00').toISOString(),
      status: 'confirmed',
      version: 2,
      holdExpiresAt: null,
    });
    vi.mocked(seat.mine)
      .mockResolvedValueOnce({ success: true, data: [existing] })
      .mockResolvedValueOnce({ success: true, data: [existing] });
    // k1（?view=mine・一覧）→ PUSH k2（日時・変更）→ PUSH k3（一覧・キャンセルボタン）
    open(['/restaurant/reserve/tok?view=mine&guestCount=2'], 0);
    fireEvent.click(await screen.findByRole('button', { name: '日時・人数を変更する' }));
    fireEvent.click(await screen.findByRole('button', { name: 'キャンセル' }));
    await screen.findByRole('button', { name: '取り消す' });
    await settle();
    click('取り消す');
    const dialog = await screen.findByRole('alertdialog', { name: 'ご予約を取り消しますか' });
    const d = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.cancel).mockReturnValueOnce(d.promise);
    fireEvent.click(within(dialog).getByRole('button', { name: '取り消す' }));
    await waitCalls(seat.cancel, 1);
    return {
      deliver: (reply) => (reply === 'confirmed'
        ? d.resolve({ success: true, data: { ...existing, status: 'cancelled', version: 3 } })
        : d.reject(err(reply === 'cancelled' ? 409 : reply === 'expired' ? 410 : 500))),
      again: null,
    };
  },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
});

describe('今の操作 × 途中の行動 × 返事（離れた後の返事は何も変えない）', () => {
  it.each(CELLS)('%s・%s・返事 %s', async (op, action, reply) => {
    const { before, left, after } = await run(op, action, reply);
    if (action === 'もう一度押す') {
      const started = JSON.stringify(left.calls) !== JSON.stringify(before.calls);
      if (started) {
        // 押下で新しい操作が始まった：古い返事は何も変えない。
        expect(after).toEqual(left);
        return;
      }
      // 押下が効かなかった：何もしなかった時と同じ結果（同じ物を二度送らない）。
      cleanup();
      vi.restoreAllMocks();
      const control = await run(op, 'なし', reply);
      expect(after).toEqual(control.after);
      return;
    }
    if (op.startsWith('仮押さえ') && reply === 'confirmed') {
      // 離れた後に届いた仮押さえ（確定は送っていない）だけは返す。ほかは何も変えない。
      expect(after.calls.cancel).toEqual([...left.calls.cancel, 'h-1:1']);
      expect({ ...after, calls: { ...after.calls, cancel: left.calls.cancel } }).toEqual(left);
      return;
    }
    expect(after).toEqual(left);
  });

  it.each(
    Object.keys(SAME_STEP_POP_OPS).flatMap((op) => REPLIES.map((reply) => [op, reply] as [string, Reply])),
  )('同じ段の履歴キーへ直接 POP：%s・返事 %s', async (op, reply) => {
    prime();
    const started = await SAME_STEP_POP_OPS[op]!();
    await settle();
    await act(async () => { go(-2); });
    await settle();
    const left = snapshot();
    await act(async () => { started.deliver(reply); });
    await settle();
    const after = snapshot();
    if (op.includes('仮押さえ') && reply === 'confirmed') {
      expect(after.calls.cancel).toEqual([...left.calls.cancel, 'h-1:1']);
      expect({ ...after, calls: { ...after.calls, cancel: left.calls.cancel } }).toEqual(left);
      return;
    }
    expect(after).toEqual(left);
  });

  // 開いた時の照合が読めない時は、開いた時の表示（確かめられていない）のまま変わらないので対照から除く。
  // 離れた直後に、終わった操作の押せない表示（移動しています…・一覧の読み込み中）が残らない。
  it('系列店への移動の途中で戻ってから進むと、［この店で予約する］は押せる形に戻る', async () => {
    prime();
    await OPS['系列店への移動（日時）']!();
    await LEAVE['戻ってから進む']();
    await settle();
    const button = await screen.findByRole('button', { name: 'この店で予約する' });
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText('移動しています…')).toBeNull();
  });
  it.each(REPLIES)('系列店への移動の返事（%s）は、戻ってから始めた次の押下（仮押さえ）の送信中を消さない', async (reply) => {
    prime();
    const started = await OPS['系列店への移動（日時）']!();
    await LEAVE['戻ってから進む']();
    await settle();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    click('この時刻で進む');
    await waitCalls(seat.hold, 1);
    await settle();
    const before = snapshot();
    await act(async () => { started.deliver(reply); });
    await settle();
    expect(snapshot()).toEqual(before);
  });
  it('一覧の読み込みの途中で戻ると、［予約の一覧で確かめる］は読み込み中のまま残らない', async () => {
    prime();
    await OPS['一覧の読み込み（一覧）']!();
    await LEAVE['戻る']();
    await settle();
    const button = await screen.findByRole('button', { name: '予約の一覧で確かめる' });
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(button.getAttribute('aria-busy')).not.toBe('true');
  });
  it('確認の段への URL の並行更新が途中で譲っている間に［予約を確定する］を押しても確定が完了する', async () => {
    prime();
    const holdD = deferred<{ success: true; data: RestaurantCustomerBooking }>();
    vi.mocked(seat.hold).mockReturnValueOnce(holdD.promise);
    open();
    fireEvent.click(await screen.findByRole('radio', { name: '19:00 空きあり' }));
    click('この時刻で進む');
    await waitCalls(seat.hold, 1);
    holdD.resolve({ success: true, data: booking() });
    await waitFor(() => expect(screen.getByRole('button', { name: '予約を確定する' }).hasAttribute('disabled')).toBe(false));
    const baseNow = performance.now();
    let calls = 0;
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => {
      calls += 1;
      return calls >= 8 ? baseNow + 20 : baseNow;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      vi.mocked(seat.confirm).mockResolvedValueOnce({ success: true, data: rowFor('confirmed') });
      click('予約を確定する');
    } finally {
      perfSpy.mockRestore();
    }
    expect(await screen.findByText('ご予約を受け付けました', {}, { timeout: 1500 })).toBeTruthy();
  });

  it.each(Object.keys(OPS).flatMap((op) => REPLIES.map((reply) => [op, reply] as [string, Reply])).filter(([op, reply]) => !(op === '開いた時の照合（日時）' && reply === 'unknown')))('対照：離れなければ返事が画面か控えか呼び出しを変える（%s・%s）', async (op, reply) => {
    const { left, after } = await run(op, 'なし', reply);
    expect(after).not.toEqual(left);
  });
});
