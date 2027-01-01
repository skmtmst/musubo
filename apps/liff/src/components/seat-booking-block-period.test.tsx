// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup,fireEvent, render, screen } from '@testing-library/react';
import type { FormInputBlock, RestaurantCustomerAvailability, RestaurantCustomerSlot } from '@line-crm/shared';
import SeatBookingBlock from './seat-booking-block.js';

/** 回答フォームの席予約も、お客さまの予約画面と同じ時間帯・理由の判定を通す（レビュー6）。 */
vi.mock('../lib/api.js', () => ({ restaurantBookingApi: { courses: vi.fn(), availability: vi.fn() } }));
const { restaurantBookingApi } = await import('../lib/api.js');

const block = (courseId?: string): FormInputBlock => ({
  id: 'seat-1', kind: 'input', type: 'booking', name: '席予約', label: 'お席のご予約', required: true,
  booking: { menuId: '', kind: 'seats', storeId: 'store-1', daysAhead: 14, ...(courseId ? { courseId } : {}) },
});
function slot(date: string, hm: string, servicePeriod: RestaurantCustomerSlot['servicePeriod']): RestaurantCustomerSlot {
  const startsAt = new Date(`${date}T${hm}:00+09:00`).toISOString();
  return { startsAt, endsAt: new Date(Date.parse(startsAt) + 7200000).toISOString(), available: true, remainingTables: 2, seatTypes: ['table'], servicePeriod };
}
let answer: (date: string) => Partial<RestaurantCustomerAvailability>;
beforeEach(() => {
  vi.mocked(restaurantBookingApi.courses).mockResolvedValue({ success: true, timezone: 'Asia/Tokyo', data: [
    { id: 'lunch', name: 'ランチ', price: 3500, durationMinutes: 120, allergens: [], servicePeriods: ['lunch'] },
  ] });
  answer = (date) => ({ slots: [slot(date, '12:00', 'lunch'), slot(date, '19:00', 'dinner')] });
  vi.mocked(restaurantBookingApi.availability).mockImplementation(async (storeId, date, guestCount) => ({
    success: true, data: { storeId, date, guestCount, slots: [], cancelDeadlineMinutesBefore: 0, cutoffMinutesBefore: 0, ...answer(date) },
  }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('回答フォームの席予約', () => {
  it('ランチだけのコースが決まっているブロックでは、夜の時刻を選べない', async () => {
    render(<SeatBookingBlock block={block('lunch')} value="" onChange={() => {}} />);
 fireEvent.change(screen.getByRole('spinbutton'), {target:{value:'2'}});
    const night = await screen.findByRole('radio', { name: /19:00/ });
    expect(night.hasAttribute('disabled')).toBe(true);
    expect(night.textContent).toContain('コースの時間外');
    expect(screen.getByRole('radio', { name: /12:00/ }).hasAttribute('disabled')).toBe(false);
  });
  it('座れない人数は「空きがありません」ではなく、お店へのお電話を案内する', async () => {
    answer = () => ({ slots: [], unavailableReason: 'party_too_large' });
    render(<SeatBookingBlock block={block()} value="" onChange={() => {}} />);
 fireEvent.change(screen.getByRole('spinbutton'), {target:{value:'2'}});
    expect(await screen.findByText(/名さまのご予約は、この画面ではお受けしていません/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('この日は空きがありません');
  });
});
