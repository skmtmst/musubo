// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import RepeatCard from './repeat-card.js';
import type { LastBookingResponse, MenuItem, StaffItem } from '../lib/api.js';

/**
 * 「前回と同じ」の札は、今より前に済んだ予約だけを「前回」と呼ぶ。
 * 口が未来の予約や読めない日時を返しても（古い版の口・壊れた値）、「前回 <未来の日>」と案内しない。
 * 未来の予約は予約の履歴の「これから」で確かめる。
 */
vi.mock('../lib/user-message.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/user-message.js')>()), logFailure: vi.fn() }));
const { api } = await import('../lib/api.js');
vi.mock('../lib/api.js', () => ({ api: { menus: vi.fn(), lastBooking: vi.fn(), staffOf: vi.fn() } }));

const MENU: MenuItem = { id: 'm1', name: 'トリミング（小型犬）', category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 5000, sort_order: 0 };
const STAFF: StaffItem = { id: 's1', display_name: '担当A', role: null, profile_image_url: null, bio: null, is_designation_optional: 0, price: 5000, duration_minutes: 60 };
const last = (startsAt: string, status: string): LastBookingResponse => ({
  available: true,
  booking: { id: 'b1', starts_at: startsAt, status, menu: { id: 'm1', name: MENU.name }, staff: { id: 's1', display_name: '担当A', profile_image_url: null } },
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function settle() {
  await vi.waitFor(() => expect(api.lastBooking).toHaveBeenCalledTimes(1));
  // 札が出るなら出るまで（メニュー・前回・担当の3つの読み込み）待ってから確かめる。
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
}

it.each([
  ['未来の確定した予約', last('2099-01-01T01:00:00.000Z', 'confirmed')],
  ['未来の来店済み（時刻のずれ・壊れた値）', last('2099-01-01T01:00:00.000Z', 'completed')],
  ['日時が読めない予約', last('not-a-date', 'completed')],
])('%sは「前回」と呼ばず、札を出さない', async (_case, response) => {
  vi.mocked(api.menus).mockResolvedValue({ menus: [MENU] });
  vi.mocked(api.lastBooking).mockResolvedValue(response);
  vi.mocked(api.staffOf).mockResolvedValue({ staff: [STAFF] });
  render(<RepeatCard onRepeat={() => {}} />);
  await settle();
  expect(screen.queryByRole('button', { name: '前回と同じで予約する' })).toBeNull();
  expect(screen.queryByText(/前回/)).toBeNull();
});

it('今より前に済んだ予約は、これまでどおり「前回」の日を添えて出す', async () => {
  vi.mocked(api.menus).mockResolvedValue({ menus: [MENU] });
  vi.mocked(api.lastBooking).mockResolvedValue(last('2020-09-20T05:00:00.000Z', 'completed'));
  vi.mocked(api.staffOf).mockResolvedValue({ staff: [STAFF] });
  render(<RepeatCard onRepeat={() => {}} />);
  expect(await screen.findByRole('button', { name: '前回と同じで予約する' })).toBeTruthy();
  expect(screen.getByText(/担当A・前回 2020\/9\/20/)).toBeTruthy();
});
