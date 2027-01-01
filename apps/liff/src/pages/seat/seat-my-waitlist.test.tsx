// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type {
  CustomerSeatWaitlist,
  RestaurantCustomerBooking,
  RestaurantCustomerSlot,
} from '@line-crm/shared';

vi.mock('@line/liff', () => ({
  default: { getProfile: vi.fn().mockResolvedValue({ displayName: '見本 太郎' }), closeWindow: vi.fn() },
}));
vi.mock('../../lib/api.js', () => ({
  api: {
    customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountName: '然 - NEN -' } }),
    bookingSettings: vi.fn().mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: true }),
    seatWaitlists: vi.fn().mockResolvedValue({ waitlist: [] }),
    registerSeatWaitlist: vi.fn(),
    cancelSeatWaitlist: vi.fn().mockResolvedValue({ status: 'cancelled' }),
    acceptSeatWaitlist: vi.fn().mockResolvedValue({ reservation_id: 'res-accepted', status: 'confirmed' }),
    bookingWaitlists: vi.fn().mockResolvedValue({ waitlist: [] }),
    acceptWaitlist: vi.fn(),
    cancelWaitlist: vi.fn(),
  },
  restaurantBookingApi: {
    link: vi.fn(),
    menu: vi.fn(),
    courses: vi.fn().mockResolvedValue({ success: true, data: [] }),
    referrals: vi.fn().mockResolvedValue({ success: true, data: [] }),
    referral: vi.fn(),
    availability: vi.fn(),
    availabilityWeek: vi.fn(),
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

const { restaurantBookingApi: seat, api } = await import('../../lib/api.js');
const { default: SeatReserve } = await import('./seat-reserve.js');
const liff = (await import('@line/liff')).default;

function slots(date: string): RestaurantCustomerSlot[] {
  const startsAt = new Date(`${date}T18:00:00+09:00`).toISOString();
  return [
    {
      startsAt,
      endsAt: new Date(Date.parse(startsAt) + 7_200_000).toISOString(),
      available: true,
      remainingTables: 3,
      seatTypes: ['table'],
    },
  ];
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

function waitlistRow(overrides: Partial<CustomerSeatWaitlist> = {}): CustomerSeatWaitlist {
  return {
    id: 'w-1',
    store_id: 'st',
    store_name: '然 - NEN - 本店',
    starts_at: new Date('2026-10-09T18:30:00+09:00').toISOString(),
    ends_at: null as unknown as string,
    guest_count: 4,
    status: 'waiting',
    hold_minutes: 30,
    hold_expires_at: null,
    created_at: '2026-10-07T00:00:00Z',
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

function openMinePage(entry = '/restaurant/reserve/tok?view=mine&guestCount=2') {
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
  vi.setSystemTime(new Date('2026-10-07T09:00:00Z'));
  vi.mocked(liff.getProfile).mockResolvedValue({ displayName: '見本 太郎', userId: 'u-1' });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } } as never);
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountName: '然 - NEN -' } } as never);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: true });
  vi.mocked(api.seatWaitlists).mockResolvedValue({ waitlist: [] });
  vi.mocked(api.cancelSeatWaitlist).mockResolvedValue({ status: 'cancelled' });
  vi.mocked(api.acceptSeatWaitlist).mockResolvedValue({ reservation_id: 'res-accepted', status: 'confirmed' });
  vi.mocked(seat.link).mockResolvedValue({ success: true, data: { id: 'st', name: '然 - NEN - 本店', timezone: 'Asia/Tokyo' } });
  vi.mocked(seat.courses).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.referrals).mockResolvedValue({ success: true, data: [] });
  vi.mocked(seat.availabilityWeek).mockImplementation(async (_store, dates, guestCount) => ({
    success: true,
    data: dates.map((d) => ({
      storeId: 'st',
      date: d,
      guestCount,
      slots: slots(d),
      cancelDeadlineMinutesBefore: 120,
      cutoffMinutesBefore: 60,
    })),
  }));
  vi.mocked(seat.mine).mockResolvedValue({ success: true, data: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('ご予約の変更・取り消し画面での空いたら知らせる一覧と登録解除', () => {
  it('予約のカードも空いたら知らせるのカードも、共通の Card（枠・影・角丸の標準）で出し、画面側で枠を手書きしない', async () => {
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [booking()] });
    vi.mocked(api.seatWaitlists).mockResolvedValueOnce({ waitlist: [waitlistRow({ id: 'w-card', status: 'waiting' })] });
    openMinePage();
    const reservation = await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' });
    await screen.findByRole('heading', { name: '空いたら知らせる' });
    const waitCard = document.querySelector('section[aria-label$="の空いたら知らせる"]') as HTMLElement;
    for (const section of [reservation, waitCard]) {
      const card = section.querySelector('[data-liff-card]');
      expect(card).toBeTruthy();
      expect(card!.className).toContain('p-3.5');
      expect(section.className).not.toMatch(/outline|rounded|shadow|border/);
    }
  });

  it('待ちが0件のときは見出しごと出さない', async () => {
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [booking()] });
    vi.mocked(api.seatWaitlists).mockResolvedValueOnce({ waitlist: [] });

    openMinePage();
    expect(await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' })).toBeTruthy();
    await waitFor(() => expect(api.seatWaitlists).toHaveBeenCalledWith({ active: true, storeId: 'st' }));
    expect(screen.queryByRole('heading', { name: '空いたら知らせる' })).toBeNull();
  });

  it('予約0件や新規待ち受付OFFでも有効な待ちを開始時刻順に出し、待っていますと空きが出ましたを区別して案内入口へつなぐ', async () => {
    vi.mocked(api.bookingSettings).mockResolvedValueOnce({ liff_date_view: 'list', booking_window_days: 60, liff_waitlist_enabled: false });
    const laterWaiting = waitlistRow({
      id: 'w-later',
      starts_at: new Date('2026-10-10T20:00:00+09:00').toISOString(),
      guest_count: 4,
      status: 'waiting',
    });
    const earlierInvited = waitlistRow({
      id: 'w-invited',
      starts_at: new Date('2026-10-08T19:00:00+09:00').toISOString(),
      guest_count: 2,
      status: 'invited',
      hold_expires_at: new Date('2026-10-07T19:30:00+09:00').toISOString(),
    });
    vi.mocked(api.seatWaitlists)
      .mockResolvedValueOnce({ waitlist: [laterWaiting, earlierInvited] })
      .mockResolvedValueOnce({ waitlist: [earlierInvited] })
      .mockResolvedValueOnce({ waitlist: [laterWaiting] });
    vi.mocked(seat.mine)
      .mockResolvedValueOnce({ success: true, data: [] })
      .mockResolvedValueOnce({ success: true, data: [booking({ id: 'res-accepted' })] });

    openMinePage();
    expect(await screen.findByText('これからのご予約はありません。')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: '空いたら知らせる' })).toBeTruthy();

    const waitlistSection = screen.getByRole('region', { name: '空いたら知らせる' });
    const cards = within(waitlistSection).getAllByRole('region');
    expect(cards).toHaveLength(2);

    // 1枚目（開始時刻が早い案内中）
    expect(cards[0]!.textContent).toContain('10月8日（木）19:00〜');
    expect(cards[0]!.textContent).toContain('2名・然 - NEN - 本店');
    expect(cards[0]!.textContent).toContain('空きが出ました 19:30まで');
    expect(within(cards[0]!).getByRole('button', { name: '予約する' })).toBeTruthy();
    expect(within(cards[0]!).getByRole('button', { name: '見送る' })).toBeTruthy();
    expect(within(cards[0]!).queryByRole('button', { name: '登録を外す' })).toBeNull();

    // 2枚目（開始時刻が後の待ち）
    expect(cards[1]!.textContent).toContain('10月10日（土）20:00〜');
    expect(cards[1]!.textContent).toContain('4名・然 - NEN - 本店');
    expect(cards[1]!.textContent).toContain('待っています');
    expect(within(cards[1]!).getByRole('button', { name: '登録を外す' })).toBeTruthy();
    expect(within(cards[1]!).queryByRole('button', { name: '予約する' })).toBeNull();

    // 案内中の「予約する」を押すと既存の案内シートが開き、確定して閉じると予約と待ちが更新される
    fireEvent.click(within(cards[0]!).getByRole('button', { name: '予約する' }));
    const offerDialog = (await screen.findByRole('button', { name: 'この枠で予約する' })).closest<HTMLElement>('[role="dialog"]')!;
    fireEvent.click(await within(offerDialog).findByRole('button', { name: 'この枠で予約する' }));
    expect(await within(offerDialog).findByText('予約が確定しました。')).toBeTruthy();
    fireEvent.click(within(offerDialog).getByText('閉じる'));

    expect(await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' })).toBeTruthy();
  });

  it('案内期限切れ・終了済み・別店舗の行は有効な待ちとして表示しない', async () => {
    const expiredInvite = waitlistRow({
      id: 'w-expired',
      status: 'invited',
      hold_expires_at: new Date('2026-10-07T17:59:00+09:00').toISOString(),
    });
    const otherStore = waitlistRow({
      id: 'w-other-store',
      store_id: 'other-st',
      store_name: '別店舗',
      status: 'waiting',
    });
    const cancelledRow = waitlistRow({
      id: 'w-cancelled',
      status: 'cancelled',
    });
    vi.mocked(api.seatWaitlists).mockResolvedValueOnce({ waitlist: [expiredInvite, otherStore, cancelledRow] });

    openMinePage();
    expect(await screen.findByText('これからのご予約はありません。')).toBeTruthy();
    await waitFor(() => expect(api.seatWaitlists).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: '空いたら知らせる' })).toBeNull();
    expect(screen.queryByText(/空きが出ました/)).toBeNull();
    expect(screen.queryByText(/別店舗/)).toBeNull();
  });

  it('登録を外すときは確かめる窓から送信中の面を出し、二度押しを防いで一覧からすぐ除く', async () => {
    const w1 = waitlistRow({ id: 'w-1', starts_at: new Date('2026-10-09T18:30:00+09:00').toISOString() });
    const w2 = waitlistRow({ id: 'w-2', starts_at: new Date('2026-10-10T19:00:00+09:00').toISOString(), guest_count: 2 });
    const cancelDeferred = deferred<{ status: string }>();
    const reloadDeferred = deferred<{ waitlist: CustomerSeatWaitlist[] }>();
    vi.mocked(api.seatWaitlists)
      .mockResolvedValueOnce({ waitlist: [w1, w2] })
      .mockReturnValueOnce(reloadDeferred.promise);
    vi.mocked(api.cancelSeatWaitlist).mockReturnValueOnce(cancelDeferred.promise);

    openMinePage();
    const card1 = await screen.findByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' });
    fireEvent.click(within(card1).getByRole('button', { name: '登録を外す' }));

    const dialog = screen.getByRole('alertdialog', { name: 'お知らせの登録を外しますか' });
    expect(dialog.textContent).toContain('10月9日（金）18:30〜・4名（然 - NEN - 本店）の席が空いても、お知らせは届かなくなります。');
    fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.cancelSeatWaitlist).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' })).getByRole('button', { name: '登録を外す' }));
    const confirmBtn = within(screen.getByRole('alertdialog')).getByRole('button', { name: '登録を外す' });
    act(() => {
      confirmBtn.click();
      confirmBtn.click();
    });
    expect(api.cancelSeatWaitlist).toHaveBeenCalledTimes(1);
    expect(api.cancelSeatWaitlist).toHaveBeenCalledWith('w-1');
    expect(
      within(screen.getByRole('region', { name: '10月10日（土）19:00の空いたら知らせる' }))
        .getByRole('button', { name: '登録を外す' })
        .hasAttribute('disabled'),
    ).toBe(true);

    const overlay = document.querySelector('[data-liff-submitting-overlay]');
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain('登録を外しています…');

    await act(async () => {
      cancelDeferred.resolve({ status: 'cancelled' });
      await cancelDeferred.promise;
    });
    // 裏の一覧再取得を待たずに送信中の面が閉じ、一覧からすぐ除かれる
    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    expect(screen.queryByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' })).toBeNull();
    expect(screen.getByRole('region', { name: '10月10日（土）19:00の空いたら知らせる' })).toBeTruthy();

    await act(async () => {
      reloadDeferred.resolve({ waitlist: [w2] });
      await reloadDeferred.promise;
    });
    expect(screen.queryByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' })).toBeNull();
  });

  it('登録解除が失敗したら送信中の面を閉じて元のカードを一覧へ復元し、エラーで知らせる', async () => {
    const w1 = waitlistRow({ id: 'w-1', starts_at: new Date('2026-10-09T18:30:00+09:00').toISOString() });
    const failDeferred = deferred<{ status: string }>();
    vi.mocked(api.seatWaitlists).mockResolvedValueOnce({ waitlist: [w1] });
    vi.mocked(api.cancelSeatWaitlist).mockReturnValueOnce(failDeferred.promise);

    openMinePage();
    const card = await screen.findByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' });
    fireEvent.click(within(card).getByRole('button', { name: '登録を外す' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '登録を外す' }));
    expect(document.querySelector('[data-liff-submitting-overlay]')?.textContent).toContain('登録を外しています…');

    await act(async () => {
      failDeferred.reject(Object.assign(new Error('API 500'), { status: 500 }));
      await failDeferred.promise.catch(() => undefined);
    });

    expect(document.querySelector('[data-liff-submitting-overlay]')).toBeNull();
    const restoredCard = screen.getByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' });
    expect(restoredCard.textContent).toContain('待っています');
    expect(within(restoredCard).getByRole('button', { name: '登録を外す' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('登録を外せませんでした');
  });

  it('登録解除が404でも既に予約確定済みならカードを戻さず案内を出し予約一覧を読み直す', async () => {
    const w1 = waitlistRow({ id: 'w-conv', starts_at: new Date('2026-10-09T18:30:00+09:00').toISOString() });
    vi.mocked(api.seatWaitlists)
      .mockResolvedValueOnce({ waitlist: [w1] })
      .mockResolvedValueOnce({ waitlist: [{ ...w1, status: 'converted' }] });
    vi.mocked(api.cancelSeatWaitlist).mockRejectedValueOnce(Object.assign(new Error('not_found'), { status: 404 }));
    vi.mocked(seat.mine)
      .mockResolvedValueOnce({ success: true, data: [] })
      .mockResolvedValueOnce({ success: true, data: [booking({ id: 'bk-converted', startsAt: w1.starts_at })] });

    openMinePage();
    const card = await screen.findByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' });
    fireEvent.click(within(card).getByRole('button', { name: '登録を外す' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '登録を外す' }));

    expect(await screen.findByText('この待ちは予約が確定しています。上の予約一覧をご確認ください。')).toBeTruthy();
    expect(screen.queryByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' })).toBeNull();
    expect(await screen.findByRole('region', { name: '10月9日（金）18:30のご予約' })).toBeTruthy();
  });

  it('待ち一覧の取得に失敗しても予約一覧は表示し、もう一度読み込むで再取得できる', async () => {
    const w1 = waitlistRow({ id: 'w-retry', starts_at: new Date('2026-10-09T18:30:00+09:00').toISOString() });
    vi.mocked(seat.mine).mockResolvedValueOnce({ success: true, data: [booking()] });
    vi.mocked(api.seatWaitlists)
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({ waitlist: [w1] });

    openMinePage();
    expect(await screen.findByRole('region', { name: '10月8日（木）19:00のご予約' })).toBeTruthy();
    expect(await screen.findByText('空いたら知らせるの登録を読み込めませんでした。もう一度お試しください。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
    expect(await screen.findByRole('region', { name: '10月9日（金）18:30の空いたら知らせる' })).toBeTruthy();
  });
});
