// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Confirm from './confirm.js';
import { api, type BookingCancellationPreview, type BookingEntitlement } from '../lib/api.js';

vi.mock('../lib/api.js', () => ({ api: { cancellationPreview: vi.fn(), entitlements: vi.fn(), createRequest: vi.fn() } }));

const menu = { id: 'm-yoga', name: 'ヨガ', category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 4000, sort_order: 0, payment_mode: 'onsite' as const };
const staff = { id: 's-1', display_name: '担当', role: null, profile_image_url: null, bio: null, is_designation_optional: 0, price: 4000, duration_minutes: 60 };
const slot = { date: '2026-11-15', start: '10:00' };
const preview = (): BookingCancellationPreview => ({
  enabled: false, version: 1, freeUntil: null, afterPercent: 50, noShowPercent: 100, price: 4000, deposit: null,
  payment: { mode: 'onsite', allowedMethods: ['onsite'] },
});

const makeEntitlement = (over: Partial<BookingEntitlement>): BookingEntitlement => ({
  id: 'e-1',
  name: 'ヨガ 10 回券',
  kind: 'ticket',
  menuId: null,
  remaining: 4,
  monthlyLimit: null,
  monthAllowance: null,
  monthUsed: null,
  monthRemaining: null,
  validFrom: '2026-06-01T00:00:00.000Z',
  expiresAt: '2026-12-30T15:00:00.000Z',
  periodStart: null,
  periodEnd: null,
  usable: true,
  unusableReason: null,
  ...over,
});

const primary = () => screen.getByRole('button', { name: /この内容で予約/ }) as HTMLButtonElement;

beforeEach(() => {
  vi.mocked(api.cancellationPreview).mockReset().mockResolvedValue(preview());
  vi.mocked(api.entitlements).mockReset().mockResolvedValue([]);
  vi.mocked(api.createRequest).mockReset().mockResolvedValue({ booking_id: 'b-1', status: 'confirmed' });
  vi.stubGlobal('fetch', vi.fn(async () => { throw Error('external_network_forbidden'); }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('使える券が複数あるときは期限が近い方を初期選択し、別の券や使わないへ切り替えられる', async () => {
  vi.mocked(api.entitlements).mockResolvedValue([
    makeEntitlement({ id: 'later', name: 'ヨガ冬券', expiresAt: '2026-12-30T15:00:00.000Z', remaining: 5 }),
    makeEntitlement({ id: 'sooner', name: 'ヨガ秋券', expiresAt: '2026-11-29T15:00:00.000Z', remaining: 2 }),
  ]);
  render(<Confirm menu={menu} staff={staff} slot={slot} autoConfirm onSubmitted={() => {}} />);

  const sooner = await screen.findByRole('button', { name: /ヨガ秋券/ });
  const later = screen.getByRole('button', { name: /ヨガ冬券/ });
  expect(sooner.getAttribute('aria-pressed')).toBe('true');
  expect(later.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByText('ヨガ秋券を使う')).toBeTruthy();

  fireEvent.click(later);
  expect(later.getAttribute('aria-pressed')).toBe('true');
  expect(sooner.getAttribute('aria-pressed')).toBe('false');

  fireEvent.click(primary());
  await waitFor(() => expect(api.createRequest).toHaveBeenCalledWith(expect.objectContaining({ entitlement_id: 'later' }), expect.any(String)));
});

it('この予約で使えない券も隠さず使えない理由を1行で案内し、通常の支払いで予約できる', async () => {
  vi.mocked(api.entitlements).mockResolvedValue([
    makeEntitlement({ id: 'out-of-scope', name: 'ヨガ専用回数券', usable: false, unusableReason: 'menu_out_of_scope' }),
    makeEntitlement({ id: 'used-up', name: '月謝プラン', kind: 'monthly', monthRemaining: 0, usable: false, unusableReason: 'month_used_up' }),
  ]);
  const onSubmitted = vi.fn();
  render(<Confirm menu={{ ...menu, id: 'm-chiro', name: '整体コース' }} staff={staff} slot={slot} autoConfirm onSubmitted={onSubmitted} />);

  expect(await screen.findByText('ヨガ専用回数券')).toBeTruthy();
  expect(screen.getByText('この予約には使えません（対象外のメニューです）')).toBeTruthy();
  expect(screen.getByText('月謝プラン')).toBeTruthy();
  expect(screen.getByText('この予約には使えません（今月の回数を使い切っています）')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /ヨガ専用回数券/ })).toBeNull();

  await waitFor(() => expect(primary().disabled).toBe(false));
  fireEvent.click(primary());
  await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.createRequest).mock.calls[0][0]).not.toHaveProperty('entitlement_id');
});

it('確定時に 409 entitlement_unavailable が返ったら専用案内を出して券を読み直し、通常の支払いで予約できる', async () => {
  vi.mocked(api.entitlements)
    .mockResolvedValueOnce([makeEntitlement({ id: 'last-one', name: 'ヨガ 10 回券', remaining: 1 })])
    .mockResolvedValueOnce([makeEntitlement({ id: 'last-one', name: 'ヨガ 10 回券', remaining: 0, usable: false, unusableReason: 'month_used_up' })]);
  vi.mocked(api.createRequest)
    .mockRejectedValueOnce({ status: 409, code: 'entitlement_unavailable', body: { error: 'entitlement_unavailable' } })
    .mockResolvedValueOnce({ booking_id: 'b-normal', status: 'confirmed' });
  const onSubmitted = vi.fn();
  render(<Confirm menu={{ ...menu, intake_question: 'ご要望' }} staff={staff} slot={slot} autoConfirm onSubmitted={onSubmitted} />);

  const ticketBtn = await screen.findByRole('button', { name: /ヨガ 10 回券/ });
  expect(ticketBtn.getAttribute('aria-pressed')).toBe('true');
  fireEvent.change(screen.getByRole('textbox', { name: /ご要望/ }), { target: { value: 'マット希望' } });

  await waitFor(() => expect(primary().disabled).toBe(false));
  fireEvent.click(primary());

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('選んだ回数券・月謝は使えなくなりました');
  expect(alert.textContent).not.toContain('予約できませんでした。もう一度お試しください');
  await waitFor(() => expect(api.entitlements).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('この予約には使えません（残りの回数がありません）')).toBeTruthy();
  expect((screen.getByRole('textbox', { name: /ご要望/ }) as HTMLTextAreaElement).value).toBe('マット希望');

  fireEvent.click(primary());
  await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 'b-normal' })));
  expect(vi.mocked(api.createRequest).mock.calls[1][0]).not.toHaveProperty('entitlement_id');
});
