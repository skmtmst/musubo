// @vitest-environment happy-dom
/*
 * LINE の知らせの「この時間で予約する」「今回は見送る」から席予約の画面を開いた時の動き。
 * 入口（Worker の /o）が渡すのと同じ引数で、本物の SeatReserve と案内の窓を描く。通信の口だけを差し替える。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { CustomerSeatWaitlist, RestaurantCustomerBooking } from '@line-crm/shared';

vi.mock('@line/liff', () => ({ default: { getProfile: vi.fn(), closeWindow: vi.fn() } }));
vi.mock('../../lib/api.js', () => ({
  api: {
    customerLook: vi.fn(), liffConfig: vi.fn(), bookingSettings: vi.fn(), seatWaitlists: vi.fn(),
    registerSeatWaitlist: vi.fn(), cancelSeatWaitlist: vi.fn(), acceptSeatWaitlist: vi.fn(),
    bookingWaitlists: vi.fn(), acceptWaitlist: vi.fn(), cancelWaitlist: vi.fn(),
  },
  restaurantBookingApi: {
    link: vi.fn(), menu: vi.fn(), courses: vi.fn(), referrals: vi.fn(), referral: vi.fn(), availability: vi.fn(),
    availabilityWeek: vi.fn(), hold: vi.fn(), mine: vi.fn(), confirm: vi.fn(), cancel: vi.fn(), reschedule: vi.fn(),
  },
}));
vi.mock('../../lib/user-message.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/user-message.js')>(), logFailure: vi.fn(),
}));

const { restaurantBookingApi: seat, api } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');
const liff = (await import('@line/liff')).default;

const ENTRY = '?page=restaurant&token=tok&liffId=liff&view=mine';
const store = { success: true as const, data: { id: 'st', name: '然 - NEN - 本店', timezone: 'Asia/Tokyo' } };
const booked: RestaurantCustomerBooking = {
  id: 'res-accepted', storeId: 'st', startsAt: '2026-10-09T09:30:00.000Z', endsAt: '2026-10-09T11:30:00.000Z', guestCount: 4,
  status: 'confirmed', version: 1, holdExpiresAt: null, note: null, customerPhone: null, seatType: 'table',
};
function offer(overrides: Partial<CustomerSeatWaitlist> = {}): CustomerSeatWaitlist {
  return {
    id: 'w-1', store_id: 'st', store_name: '然 - NEN - 本店', starts_at: booked.startsAt, ends_at: booked.endsAt, guest_count: 4,
    status: 'invited', hold_minutes: 30, hold_expires_at: '2026-10-07T09:27:00.000Z', created_at: '2026-10-07T00:00:00Z', ...overrides,
  };
}
/** 番号つきの読み出し（案内の窓）だけ返し、一覧用の読み出しには待ちなしを返す。 */
function giveOffer(rows: CustomerSeatWaitlist[]) {
  vi.mocked(api.seatWaitlists).mockImplementation(async (query) => ({ waitlist: typeof query === 'string' ? rows : [] }));
}
let search = '';
function Where() { search = useLocation().search; return null; }
function open(link: string) {
  render(<MemoryRouter initialEntries={[`/o${ENTRY}${link}`]}><SeatReserve /><Where /></MemoryRouter>);
}
const offerWindow = () => screen.queryByRole('dialog', { name: '空いたら知らせる' });
/** 窓の中の［閉じる］（窓の外側を押す面も同じ名前なので、後ろのボタンを押す）。 */
const close = () => fireEvent.click(within(offerWindow()!).getAllByRole('button', { name: '閉じる' }).at(-1)!);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T09:00:00Z'));
  vi.mocked(liff.getProfile).mockResolvedValue({ displayName: '見本 太郎', userId: 'u-1' });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } } as never);
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountName: '然 - NEN -' } } as never);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: true });
  vi.mocked(api.cancelSeatWaitlist).mockResolvedValue({ status: 'cancelled' });
  vi.mocked(api.acceptSeatWaitlist).mockResolvedValue({ reservation_id: booked.id, status: 'confirmed' });
  vi.mocked(seat.link).mockResolvedValue(store);
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.availabilityWeek).mockImplementation(async (_store, dates, guestCount) => ({
    success: true,
    data: dates.map((date) => ({ storeId: 'st', date, guestCount, slots: [], cancelDeadlineMinutesBefore: 120, cutoffMinutesBefore: 60 })),
  }));
  vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [] });
  giveOffer([offer()]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('LINE の知らせから空いた枠の案内を開く', () => {
  it('店の読み込みが終わらなくても、空いた枠の受け取りをすぐ出す', async () => {
    vi.mocked(seat.link).mockReturnValue(new Promise(() => {}));
    open('&seat_waitlist=w-1');
    expect(await screen.findByRole('heading', { name: '空きが出ました' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'この枠で予約する' })).toBeTruthy();
    expect(screen.getByRole('timer').textContent).toBe('残り27分00秒');
    expect(api.seatWaitlists).toHaveBeenCalledWith('w-1');
  });

  it('店を読み込めない時も、案内は受け取れる', async () => {
    vi.mocked(seat.link).mockRejectedValue(Object.assign(new Error('missing'), { status: 404 }));
    open('&seat_waitlist=w-1');
    fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
    expect(await screen.findByText('予約が確定しました。')).toBeTruthy();
  });

  it('この枠で予約して閉じると、取れた予約が一覧に出て、URL から案内が外れる', async () => {
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [] }).mockResolvedValue({ success: true, data: [booked] });
    open('&seat_waitlist=w-1');
    await screen.findByRole('heading', { name: 'ご予約の変更・取り消し' });
    fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
    expect(await screen.findByText('予約が確定しました。')).toBeTruthy();
    expect(api.acceptSeatWaitlist).toHaveBeenCalledTimes(1);
    expect(api.acceptSeatWaitlist).toHaveBeenCalledWith('w-1', expect.any(String));
    expect(search).toBe(`${ENTRY}&seat_waitlist=w-1`);

    close();
    expect(await screen.findByRole('region', { name: '10月9日（金）18:30のご予約' })).toBeTruthy();
    expect(offerWindow()).toBeNull();
    expect(search).toBe(ENTRY);
    expect(seat.link).toHaveBeenCalledTimes(1);
  });

  it('店の読み込み中に受け取って閉じても、読み終えた後に一覧を読み直す', async () => {
    let finish!: (value: typeof store) => void;
    vi.mocked(seat.link).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [] }).mockResolvedValue({ success: true, data: [booked] });
    open('&seat_waitlist=w-1');
    fireEvent.click(await screen.findByRole('button', { name: 'この枠で予約する' }));
    await screen.findByText('予約が確定しました。');
    close();
    expect(seat.mine).not.toHaveBeenCalled();
    finish(store);
    expect(await screen.findByRole('region', { name: '10月9日（金）18:30のご予約' })).toBeTruthy();
    expect(seat.mine).toHaveBeenCalledTimes(2);
  });

  it('今回は見送るから開くと見送りだけを出し、押すまで取り消さない', async () => {
    open('&seat_waitlist=w-1&action=decline');
    expect(await screen.findByRole('heading', { name: '今回は見送る' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
    expect(api.cancelSeatWaitlist).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '今回は見送る' }));
    expect(await screen.findByText('取り消しました。次の方へ案内します。')).toBeTruthy();
    expect(vi.mocked(api.cancelSeatWaitlist).mock.calls).toEqual([['w-1']]);
    expect(api.acceptSeatWaitlist).not.toHaveBeenCalled();
    close();
    await waitFor(() => expect(search).toBe(ENTRY));
  });

  it.each([
    ['期限が切れた案内', [offer({ status: 'finished', hold_expires_at: '2026-10-07T08:30:00.000Z' })], '仮押さえの期限が切れました', '仮押さえは17:30で終わりました。別の日時を選んで予約してください。'],
    ['もう予約になった案内', [offer({ status: 'converted' })], 'この案内は予約になりました', 'ご予約の確認・取り消しは、予約の一覧からできます。'],
    ['見送った案内', [offer({ status: 'cancelled' })], 'この待ちは終了しました', 'この待ちは終わりました。仮押さえはありません。'],
    ['別の人・別の店の案内', [], '案内を確認できません', 'この案内が見つかりません。お店から案内が届いたご本人のLINEで、もう一度開いてください。'],
  ])('%s は理由を伝え、予約も見送りも押させない', async (_name, rows, title, body) => {
    giveOffer(rows);
    open('&seat_waitlist=w-1');
    expect(await screen.findByText(body)).toBeTruthy();
    expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'この枠で予約する' })).toBeNull();
    expect(screen.queryByRole('button', { name: '今回は見送る' })).toBeNull();
    close();
    await waitFor(() => expect(search).toBe(ENTRY));
  });

  it('案内の店の名前を出す（入口の店の名前で取り違えさせない）', async () => {
    giveOffer([offer({ store_id: 'st-2', store_name: '然 - NEN - 二号店' })]);
    open('&seat_waitlist=w-1');
    expect(await within(await screen.findByRole('dialog')).findByText('2026年10月9日 18:30・然 - NEN - 二号店 4名')).toBeTruthy();
  });

  it('ふだんの予約のリンクでは、案内の窓を出さない', async () => {
    open('');
    await screen.findByRole('heading', { name: 'ご予約の変更・取り消し' });
    await waitFor(() => expect(api.seatWaitlists).toHaveBeenCalledWith({ active: true, storeId: 'st' }));
    expect(offerWindow()).toBeNull();
    expect(vi.mocked(api.seatWaitlists).mock.calls.every(([query]) => typeof query !== 'string')).toBe(true);
  });
});
