// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './app.js';
import CustomerStyleScope from './components/customer-style-scope.js';
import type { SlotPick } from './components/date-time-picker.js';
import { api } from './lib/api.js';

/**
 * 予約の流れで選んだ担当が、受け付けましたの札まで届く。
 * 日時と確認の段は、選んだ枠で進む・送れたことにするだけの代わりに置く（本物の動きは各段の試験が守る）。
 */
vi.mock('./lib/liff-auth.js', () => ({ getLiffId: () => 'fixture', getLineUserId: () => 'me', getIdToken: () => 'fixture' }));
vi.mock('./components/ui/liff-header.js', () => ({ default: ({ title }: { title: string }) => <header>{title}</header> }));
vi.mock('./lib/liff-runtime.js', () => ({ default: { closeWindow: () => {} } }));
vi.mock('./components/online-meeting-card.js', () => ({ default: () => null }));
vi.mock('./components/date-time-picker.js', () => ({
  default: ({ onSelect, onConfirm }: { onSelect: (slot: SlotPick) => void; onConfirm: () => void }) => (
    <button type="button" onClick={() => { onSelect({ date: '2099-01-05', start: '10:00' }); onConfirm(); }}>枠を選んで確かめる</button>
  ),
}));
vi.mock('./components/confirm.js', () => ({
  default: ({ onSubmitted }: { onSubmitted: (result: { bookingId: string; status: string; payment: null; prepayNotice: null }) => void }) => (
    <button type="button" onClick={() => onSubmitted({ bookingId: 'booking', status: 'requested', payment: null, prepayNotice: null })}>この内容で予約をリクエストする</button>
  ),
}));
vi.mock('./lib/api.js', () => ({ api: {
  liffConfig: vi.fn(), customerLook: vi.fn(), menus: vi.fn(), storePhotos: vi.fn(), staffOf: vi.fn(), lastBooking: vi.fn(), addons: vi.fn(), bookingSettings: vi.fn(), me: vi.fn(),
} }));

const menu = { id: 'm', name: '人工メニュー', category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 5000, sort_order: 0 };
const staff = [
  { id: 'auto', display_name: '自動', role: null, profile_image_url: null, bio: null, is_designation_optional: 1, price: 5000, duration_minutes: 60 },
  { id: 'named', display_name: '人工担当', role: 'スタイリスト', profile_image_url: null, bio: null, is_designation_optional: 0, price: 5000, nomination_fee: 1000, duration_minutes: 60 },
];

beforeAll(async () => { await import('./pages/booking.js'); });
beforeEach(() => {
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountId: 'a', accountName: '人工事業者', botBasicId: '', style: 'salon' } });
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: {} } } as never);
  vi.mocked(api.menus).mockResolvedValue({ menus: [menu] });
  vi.mocked(api.storePhotos).mockResolvedValue([]);
  vi.mocked(api.staffOf).mockResolvedValue({ staff });
  vi.mocked(api.lastBooking).mockResolvedValue({ available: false });
  vi.mocked(api.addons).mockResolvedValue([]);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60 });
  vi.mocked(api.me).mockResolvedValue({ upcoming: [], past: [] });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it.each([
  ['指名した担当', /人工担当.*指名料/, '人工担当'],
  // 指名なしの枠は店の中の仮の担当なので、その名前（自動）ではなく、お客さまが選んだ「指名なし」と出す。
  ['指名なし', /指名なし（指名料なし）/, '指名なし'],
])('%sで予約すると、受け付けましたの札に担当を出す', async (_case, choice, shown) => {
  render(<MemoryRouter initialEntries={['/booking?liffId=fixture']}><CustomerStyleScope><App /></CustomerStyleScope></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /人工メニュー/ }));
  // メニューを選ぶと追加メニューを確かめる間だけ一覧と下の帯が出直すので、担当の段に移るまで押し直す。
  await vi.waitFor(() => {
    if (!screen.queryByRole('heading', { name: '担当を選んでください' })) fireEvent.click(screen.getByRole('button', { name: '担当を選ぶ' }));
    expect(screen.getByRole('heading', { name: '担当を選んでください' })).toBeTruthy();
  });
  fireEvent.click(await screen.findByRole('button', { name: choice }));
  fireEvent.click(screen.getByRole('button', { name: '日時を選ぶ' }));
  fireEvent.click(await screen.findByRole('button', { name: '枠を選んで確かめる' }));
  fireEvent.click(await screen.findByRole('button', { name: 'この内容で予約をリクエストする' }));
  await screen.findByText('リクエストを受け付けました');
  const rows = [...screen.getByText('日時').closest('dl')!.querySelectorAll(':scope > div')]
    .map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]);
  expect(Object.fromEntries(rows).担当).toBe(shown);
  expect(screen.queryByText('自動')).toBeNull();
});
