// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { FormInputBlock } from '@line-crm/shared';
import SeatBookingBlock from './seat-booking-block.js';

vi.mock('../lib/api.js', () => ({
  restaurantBookingApi: {
    courses: vi.fn(),
    availability: vi.fn(),
  },
}));

const { restaurantBookingApi } = await import('../lib/api.js');
const courses = vi.mocked(restaurantBookingApi.courses);
const availability = vi.mocked(restaurantBookingApi.availability);

const seatBlock: FormInputBlock = {
  id: 'seat-1',
  kind: 'input',
  type: 'booking',
  name: '席予約',
  label: 'お席のご予約',
  required: true,
  booking: {
    menuId: '',
    kind: 'seats',
    storeId: 'store-1',
    daysAhead: 14,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  courses.mockResolvedValue({
    success: true,
    timezone: 'Asia/Tokyo',
    data: [],
  });
  availability.mockImplementation(async (storeId, date, guestCount) => {
    if (!Number.isInteger(guestCount) || guestCount < 1) {
      throw Object.assign(new Error('API 400'), { status: 400 });
    }
    return {
      success: true,
      data: {
        storeId,
        date,
        guestCount,
        cancelDeadlineMinutesBefore: 60,
        cutoffMinutesBefore: 30,
        slots: [{
          startsAt: '2026-12-20T09:00:00.000Z',
          endsAt: '2026-12-20T11:00:00.000Z',
          available: true,
          remainingTables: 2,
          seatTypes: ['table'],
        }],
      },
    };
  });
});

afterEach(() => {
  cleanup();
});

describe('GL-小-10 席予約ブロックで人数を空欄にしたときの挙動', () => {
  it('人数入力を空欄にしても guestCount=0 で空き枠APIを呼ばず、有効な人数を入れたら再取得する', async () => {
    const onChange = vi.fn();
    render(<SeatBookingBlock block={seatBlock} value="" onChange={onChange} />);

    expect(screen.queryByRole('radio')).toBeNull();
    expect(availability).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '2' } });
    expect(await screen.findByRole('radio', { name: '18:00' })).toBeTruthy();
    const initialCalls = availability.mock.calls.length;

    const guestInput = screen.getByLabelText(/人数/) as HTMLInputElement;
    fireEvent.change(guestInput, { target: { value: '' } });

    expect(guestInput.value).toBe('');
    expect(availability).toHaveBeenCalledTimes(initialCalls);
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(guestInput, { target: { value: '4' } });
    await waitFor(() => {
      expect(availability).toHaveBeenCalledTimes(initialCalls + 1);
    });
    expect(availability.mock.calls.at(-1)?.[2]).toBe(4);
    expect(await screen.findByRole('radio', { name: '18:00' })).toBeTruthy();
  });
});
