// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import App from './app.js';
import CustomerStyleScope from './components/customer-style-scope.js';
import { api } from './lib/api.js';

/**
 * 予約トップ（メニューを選ぶ段）から、予約の履歴へ進める。
 * これからの予約（未来）は履歴の「これから」、済んだ予約は「これまで」で分けて確かめる。
 */
vi.mock('./lib/liff-auth.js', () => ({ getLiffId: () => 'fixture', getLineUserId: () => 'me', getIdToken: () => 'fixture' }));
vi.mock('./components/ui/liff-header.js', () => ({ default: ({ title }: { title: string }) => <header>{title}</header> }));
vi.mock('./lib/liff-runtime.js', () => ({ default: { closeWindow: () => {} } }));
vi.mock('./components/online-meeting-card.js', () => ({ default: () => null }));
vi.mock('./lib/api.js', () => ({ api: {
  liffConfig: vi.fn(), customerLook: vi.fn(), menus: vi.fn(), storePhotos: vi.fn(), staffOf: vi.fn(), lastBooking: vi.fn(), addons: vi.fn(), bookingSettings: vi.fn(),
  me: vi.fn(), bookingWaitlists: vi.fn(), entitlements: vi.fn(), myEventBookings: vi.fn(), makeupCredits: vi.fn(),
} }));

const menu = { id: 'm', name: '人工メニュー', category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 5000, sort_order: 0 };
const upcoming = { id: 'next', menu_id: 'm', staff_id: 's', menu_name: 'これからの人工メニュー', staff_name: '人工担当', profile_image_url: null, starts_at: '2099-01-05T01:00:00Z', status: 'confirmed', lock_version: 1 };
function Location() { const l = useLocation(); return <output data-testid="location">{l.pathname + l.search}</output>; }

beforeAll(async () => { await import('./pages/booking.js'); await import('./pages/booking-history.js'); });
beforeEach(() => {
  vi.mocked(api.customerLook).mockResolvedValue({ success: true, data: { settings: {} } } as never);
  vi.mocked(api.menus).mockResolvedValue({ menus: [menu] });
  vi.mocked(api.storePhotos).mockResolvedValue([]);
  vi.mocked(api.lastBooking).mockResolvedValue({ available: false });
  vi.mocked(api.addons).mockResolvedValue([]);
  vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', booking_window_days: 60 });
  vi.mocked(api.me).mockResolvedValue({ upcoming: [upcoming], past: [] });
  vi.mocked(api.bookingWaitlists).mockResolvedValue({ waitlist: [] });
  vi.mocked(api.entitlements).mockResolvedValue([]);
  vi.mocked(api.myEventBookings).mockResolvedValue({ items: [] });
  vi.mocked(api.makeupCredits).mockResolvedValue({ credits: [] });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it.each(['salon', 'standard', 'consult'])('%s の予約トップの下の帯から、予約の履歴へ進める', async (style) => {
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountId: 'a', accountName: '人工事業者', botBasicId: '', style } });
  render(<MemoryRouter initialEntries={['/booking?liffId=fixture']}><CustomerStyleScope><App /><Location /></CustomerStyleScope></MemoryRouter>);
  await screen.findByRole('button', { name: /人工メニュー/ });
  const bar = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-liff-bottom-bar]');
    if (!found) throw new Error('下の帯がまだ出ていない');
    return found;
  });
  // 進む操作（主ボタン）は1つのまま、履歴への入口はその下に添える。
  const buttons = within(bar).getAllByRole('button').map((button) => button.textContent);
  expect(buttons).toEqual(['担当を選ぶ', '予約の履歴を見る']);
  fireEvent.click(within(bar).getByRole('button', { name: '予約の履歴を見る' }));
  expect(await screen.findByRole('tablist', { name: '予約の期間' })).toBeTruthy();
  expect(await screen.findByText('これからの人工メニュー')).toBeTruthy();
  const location = new URL(screen.getByTestId('location').textContent ?? '', 'https://liff.invalid');
  expect(location.pathname).toBe('/booking/history');
  expect(location.searchParams.get('liffId')).toBe('fixture');
});

// 追加メニューがある・2人以上で予約できるメニューを選ぶと、予約トップの帯は人ごとの内訳つきの形に替わる。その帯にも同じ入口を置く。
it.each([
  ['追加メニューのあるメニュー', menu, [{ id: 'addon', name: '人工の追加', duration_minutes: 15, price: 500 }]],
  ['2人以上で予約できるメニュー', { ...menu, max_party_size: 2 }, []],
])('%sを選んだ予約トップからも、予約の履歴へ進める', async (_case, partyMenu, addons) => {
  vi.mocked(api.liffConfig).mockResolvedValue({ success: true, data: { accountId: 'a', accountName: '人工事業者', botBasicId: '', style: 'salon' } });
  vi.mocked(api.menus).mockResolvedValue({ menus: [partyMenu] });
  vi.mocked(api.addons).mockResolvedValue(addons);
  render(<MemoryRouter initialEntries={['/booking?liffId=fixture']}><CustomerStyleScope><App /><Location /></CustomerStyleScope></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /人工メニュー/ }));
  const bar = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-liff-bottom-bar]');
    if (!found?.querySelector('[data-party-summary]')) throw new Error('内訳つきの帯がまだ出ていない');
    return found;
  });
  const buttons = within(bar).getAllByRole('button').map((button) => button.textContent);
  expect(buttons).toEqual(['担当を選ぶ', '予約の履歴を見る']);
  fireEvent.click(within(bar).getByRole('button', { name: '予約の履歴を見る' }));
  expect(await screen.findByRole('tablist', { name: '予約の期間' })).toBeTruthy();
  const location = new URL(screen.getByTestId('location').textContent ?? '', 'https://liff.invalid');
  expect(location.pathname).toBe('/booking/history');
  expect(location.searchParams.get('liffId')).toBe('fixture');
});
