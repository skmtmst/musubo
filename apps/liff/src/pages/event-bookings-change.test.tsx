// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EventBookings from './event-bookings.js';
import type { EventBookingMine, EventSlot } from '../lib/api.js';

/**
 * 自分の申込の開催回変更。
 * - 「時間を変更する」から時間を選んで変える
 * - 新しい席が取れたときだけ今の予約を取り消す (API の約束。画面は結果で分岐しない)
 * - 満席のときは人の言葉で出す
 * - 失敗後の再試行は同じ冪等鍵を使い回す
 */

vi.mock('../lib/api.js', () => ({
  api: { customerLook: vi.fn().mockResolvedValue({success:true,data:{settings:{liff_theme:"line"}}}),
    myEventBookings: vi.fn(),
    cancelMyEventBooking: vi.fn(),
    getEventSlots: vi.fn(),
    changeMyEventBooking: vi.fn(),
    liffConfig: vi.fn().mockResolvedValue({ success: true, data: {} }),
    // 予約の画面の包み (LiffLookScope) が読む。見た目は既定のまま。
    bookingSettings: vi.fn().mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60 }),
  },
}));

vi.mock('../lib/user-message.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/user-message.js')>();
  return { ...actual, logFailure: vi.fn() };
});

const { api } = await import('../lib/api.js');
const myEventBookings = vi.mocked(api.myEventBookings);
const getEventSlots = vi.mocked(api.getEventSlots);
const changeMyEventBooking = vi.mocked(api.changeMyEventBooking);

function booking(over: Partial<EventBookingMine> = {}): EventBookingMine {
  return {
    id: 'b1',
    event_id: 'e1',
    status: 'confirmed',
    customer_note: null,
    event_name: '秋の交流会',
    event_image_url: null,
    venue_name: '公民館',
    venue_url: null,
    cancel_deadline_hours_before: 24,
    slot_starts_at: '2099-06-01T01:00:00.000Z',
    slot_ends_at: '2099-06-01T02:00:00.000Z',
    ...over,
  };
}

function slot(over: Partial<EventSlot> = {}): EventSlot {
  return {
    id: 's1',
    event_id: 'e1',
    starts_at: '2099-06-01T01:00:00.000Z',
    ends_at: '2099-06-01T02:00:00.000Z',
    capacity: 10,
    is_active: 1,
    active_count: 0,
    remaining: 5,
    ...over,
  };
}

function setup(bookings: EventBookingMine[], slots: EventSlot[]) {
  myEventBookings.mockImplementation(async (tab: 'upcoming' | 'past') =>
    tab === 'upcoming' ? { items: bookings } : { items: [] },
  );
  getEventSlots.mockResolvedValue({ items: slots });
  // 自分のイベントは › でイベント詳細へ戻れるため、ルーターの中で描く。
  render(
    <MemoryRouter initialEntries={['/events/me?liffId=test']}>
      <EventBookings />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('U-3 開催回の変更', () => {
  it('時間を選んで変えると changeMyEventBooking を送る', async () => {
    changeMyEventBooking.mockResolvedValue({ id: 'b2', status: 'confirmed' });
    setup(
      [booking()],
      [
        slot({ id: 's1' }),
        slot({ id: 's2', starts_at: '2099-06-08T01:00:00.000Z', ends_at: '2099-06-08T02:00:00.000Z' }),
      ],
    );
    fireEvent.click(await screen.findByRole('button', { name: /時間を変更する/ }));
    // 今の時間は選べない。
    expect(await screen.findByRole('button', { name: /今の時間/ })).toHaveProperty('disabled', true);
    fireEvent.click(await screen.findByRole('button', { name: /空きあり/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'この時間に変更する' }));
    expect(changeMyEventBooking).toHaveBeenCalledTimes(1);
    expect(changeMyEventBooking).toHaveBeenCalledWith('b1', 's2', expect.any(String));
  });

  it('満席のときは人の言葉で出す', async () => {
    changeMyEventBooking.mockRejectedValue({ body: { error: 'slot_full' } });
    setup(
      [booking()],
      [
        slot({ id: 's1' }),
        slot({ id: 's2', starts_at: '2099-06-08T01:00:00.000Z', ends_at: '2099-06-08T02:00:00.000Z' }),
      ],
    );
    fireEvent.click(await screen.findByRole('button', { name: /時間を変更する/ }));
    fireEvent.click(await screen.findByRole('button', { name: /空きあり/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'この時間に変更する' }));
    expect(await screen.findByText('選んだ時間は満席になりました。別の時間を選んでください。')).toBeDefined();
    expect(changeMyEventBooking).toHaveBeenCalledTimes(1);
  });

  it('結果の分からない失敗（通信）の後の再試行は同じ冪等鍵を使い回す', async () => {
    changeMyEventBooking.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    changeMyEventBooking.mockResolvedValueOnce({ id: 'b2', status: 'confirmed' });
    setup(
      [booking()],
      [
        slot({ id: 's1' }),
        slot({ id: 's2', starts_at: '2099-06-08T01:00:00.000Z', ends_at: '2099-06-08T02:00:00.000Z' }),
      ],
    );
    fireEvent.click(await screen.findByRole('button', { name: /時間を変更する/ }));
    fireEvent.click(await screen.findByRole('button', { name: /空きあり/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'この時間に変更する' }));
    expect(await screen.findByText('変えられませんでした。時間をおいて、もう一度お試しください。')).toBeDefined();
    fireEvent.click(await screen.findByRole('button', { name: 'この時間に変更する' }));
    expect(changeMyEventBooking).toHaveBeenCalledTimes(2);
    const firstKey = changeMyEventBooking.mock.calls[0]?.[2];
    const secondKey = changeMyEventBooking.mock.calls[1]?.[2];
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBe(firstKey);
  });

  it('満席で断られた後に別の時間を選ぶと、新しい冪等鍵で送る（監査 L5）', async () => {
    changeMyEventBooking.mockRejectedValueOnce({ body: { error: 'slot_full' } });
    changeMyEventBooking.mockResolvedValueOnce({ id: 'b2', status: 'confirmed' });
    setup(
      [booking()],
      [
        slot({ id: 's1' }),
        slot({ id: 's2', starts_at: '2099-06-08T01:00:00.000Z', ends_at: '2099-06-08T02:00:00.000Z' }),
        slot({ id: 's3', starts_at: '2099-06-15T01:00:00.000Z', ends_at: '2099-06-15T02:00:00.000Z' }),
      ],
    );
    fireEvent.click(await screen.findByRole('button', { name: /時間を変更する/ }));
    const open = await screen.findAllByRole('button', { name: /空きあり/ });
    fireEvent.click(open[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'この時間に変更する' }));
    expect(await screen.findByText('選んだ時間は満席になりました。別の時間を選んでください。')).toBeDefined();
    fireEvent.click((await screen.findAllByRole('button', { name: /空きあり/ }))[1]);
    fireEvent.click(await screen.findByRole('button', { name: 'この時間に変更する' }));
    expect(changeMyEventBooking).toHaveBeenCalledTimes(2);
    const [, firstSlot, firstKey] = changeMyEventBooking.mock.calls[0]!;
    const [, secondSlot, secondKey] = changeMyEventBooking.mock.calls[1]!;
    expect(firstSlot).toBe('s2');
    expect(secondSlot).toBe('s3');
    expect(secondKey).toBeTruthy();
    expect(secondKey).not.toBe(firstKey);
  });
});
