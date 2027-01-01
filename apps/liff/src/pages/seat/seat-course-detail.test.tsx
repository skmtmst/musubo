// @vitest-environment happy-dom
import type { RestaurantCustomerCourse } from '@line-crm/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { restaurantBookingApi } from '../../lib/api.js';
import SeatCourse from './seat-course.js';

vi.mock('../../lib/api.js', () => ({ restaurantBookingApi: { menu: vi.fn() } }));
vi.mock('../../lib/user-message.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/user-message.js')>(), logFailure: vi.fn(),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const base: RestaurantCustomerCourse = { id: 'plain', name: '名前だけのコース', durationMinutes: 60, price: 3000, allergens: [] };
const described = { ...base, id: 'described', name: '説明のあるコース', description: '全8品です', allergens: ['そば'] };
const pictured = { ...base, id: 'pictured', name: '写真のあるコース', photoUrl: 'https://example.test/cover' };
function show(onChange = vi.fn()) {
  render(<SeatCourse storeId="store" courses={[base, described, pictured]} value={null} seatOnlyMinutes={null} disabled={false} error={null} onChange={onChange} />);
  return onChange;
}

it('説明か写真のあるコースだけ詳細を開け、開いてもコースは選ばれない', async () => {
  vi.mocked(restaurantBookingApi.menu).mockRejectedValue(new Error('offline'));
  const onChange = show();
  expect(screen.queryByRole('button', { name: '詳しく見る', description: '名前だけのコース' })).toBeNull();
  expect(screen.getByRole('button', { name: '詳しく見る', description: '写真のあるコース' })).toBeTruthy();
  const opener = screen.getByRole('button', { name: '詳しく見る', description: '説明のあるコース' });
  expect(opener.parentElement?.closest('button')).toBeNull();
  fireEvent.click(opener);
  const dialog = within(await screen.findByRole('dialog', { name: '説明のあるコース' }));
  expect(await dialog.findByText('全8品です', undefined, { timeout: 4000 })).toBeTruthy();
  expect(dialog.getByText('そば')).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: '閉じる' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('開いた時に残りの写真を読み足す', async () => {
  vi.mocked(restaurantBookingApi.menu).mockResolvedValue({ storeId: 'store', storeName: '見本店', bookingUrl: null, items: [{
    id: 'pictured', kind: 'course', name: '写真のあるコース', price: 3000, description: null, durationMinutes: 60, servicePeriods: [],
    photos: [1, 2].map((n) => ({ id: `p${n}`, url: `https://example.test/${n}`, x: 50, y: 50 })),
  }] });
  show();
  fireEvent.click(screen.getByRole('button', { name: '詳しく見る', description: '写真のあるコース' }));
  const dialog = within(await screen.findByRole('dialog', { name: '写真のあるコース' }));
  expect(await dialog.findByText('1 / 2', undefined, { timeout: 4000 })).toBeTruthy();
  expect(restaurantBookingApi.menu).toHaveBeenCalledWith({ storeId: 'store' });
});
