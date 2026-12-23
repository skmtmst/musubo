// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RestaurantCustomerSlot } from '@line-crm/shared';
import SeatWaitlistSheet from './seat-waitlist-sheet.js';

const net = vi.hoisted(() => ({ seatWaitlists: vi.fn(), registerSeatWaitlist: vi.fn(), cancelSeatWaitlist: vi.fn() }));
vi.mock('../lib/api.js', () => ({ api: net }));
beforeEach(() => { net.seatWaitlists.mockReset(); net.registerSeatWaitlist.mockReset(); });
afterEach(cleanup);

const slot: RestaurantCustomerSlot = {
  startsAt: '2099-10-20T10:00:00.000Z',
  endsAt: '2099-10-20T12:00:00.000Z',
  available: false,
  remainingTables: 0,
  seatTypes: [],
};
function open() {
  render(
    <SeatWaitlistSheet
      storeId="store"
      storeName="お店"
      timeZone="Asia/Tokyo"
      date="2099-10-20"
      slots={[slot]}
      guestCount={2}
      onClose={() => {}}
    />,
  );
}

it('未知の待ち状態は未登録と扱わず、読み直せる', async () => {
  net.seatWaitlists.mockResolvedValueOnce({ waitlist: [{ status: 'unknown' }] }).mockResolvedValueOnce({ waitlist: [] });
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'もう一度' }));
  expect(await screen.findByText('知らせてほしい時刻（3つまで）')).toBeTruthy();
  expect(net.registerSeatWaitlist).not.toHaveBeenCalled();
});

it('不正な登録結果は成功と表示せず、一覧を読み直して確認する', async () => {
  net.seatWaitlists
    .mockResolvedValueOnce({ waitlist: [] })
    .mockResolvedValueOnce({ waitlist: [{ id: 'w', store_id: 'store', starts_at: slot.startsAt, guest_count: 2, status: 'waiting' }] });
  net.registerSeatWaitlist.mockResolvedValueOnce({ id: '' });
  open();
  fireEvent.click(await screen.findByRole('button', { name: '19:00' }));
  fireEvent.click(screen.getByRole('button', { name: '1件を登録する' }));
  const retry = await screen.findByRole('button', { name: 'もう一度' });
  expect(screen.queryByText('登録しました。空いたらLINEで知らせます。')).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText('登録ずみの時刻')).toBeTruthy();
  expect(net.registerSeatWaitlist).toHaveBeenCalledTimes(1);
});
