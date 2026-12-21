// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Confirm from './confirm.js';
import { api, type BookingCancellationPreview, type BookingEntitlement, type CreateBookingResponse } from '../lib/api.js';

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

const primary = () => screen.getByRole('button', { name: /この内容で予約|送信中/ }) as HTMLButtonElement;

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

it('使える券が複数あるときは期限が近い方を初期選択して使った後の残り回数を出し、切り替えられる', async () => {
  vi.mocked(api.entitlements).mockResolvedValue([
    makeEntitlement({ id: 'later', name: 'ヨガ冬券', expiresAt: '2026-12-30T15:00:00.000Z', remaining: 5 }),
    makeEntitlement({ id: 'sooner', name: 'ヨガ秋券', expiresAt: '2026-11-29T15:00:00.000Z', remaining: 4 }),
  ]);
  render(<Confirm menu={menu} staff={staff} slot={slot} autoConfirm onSubmitted={() => {}} />);

  const sooner = await screen.findByRole('button', { name: /ヨガ秋券/ });
  const later = screen.getByRole('button', { name: /ヨガ冬券/ });
  expect(sooner.getAttribute('aria-pressed')).toBe('true');
  expect(later.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByText('ヨガ秋券を使う（残り 4→3）')).toBeTruthy();
  expect(screen.getByText('残り 4→3 回')).toBeTruthy();
  expect(screen.getByText('残り 5 回')).toBeTruthy();

  fireEvent.click(later);
  expect(later.getAttribute('aria-pressed')).toBe('true');
  expect(sooner.getAttribute('aria-pressed')).toBe('false');
  expect(screen.getByText('ヨガ冬券を使う（残り 5→4）')).toBeTruthy();
  expect(screen.getByText('残り 5→4 回')).toBeTruthy();
  expect(screen.getByText('残り 4 回')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '使わない' }));
  expect(screen.queryByText(/→/)).toBeNull();
  expect(screen.getByText('残り 4 回')).toBeTruthy();
  expect(screen.getByText('残り 5 回')).toBeTruthy();

  fireEvent.click(later);
  await waitFor(() => expect(primary().disabled).toBe(false));
  fireEvent.click(primary());
  await waitFor(() => expect(api.createRequest).toHaveBeenCalledWith(expect.objectContaining({ entitlement_id: 'later' }), expect.any(String)));
});

it('券の取得が終わるまで確定を押せず、遅れて券が届いたら初期選択して予約完了まで進む', async () => {
  let resolveEntitlements!: (items: BookingEntitlement[]) => void;
  vi.mocked(api.entitlements).mockReturnValueOnce(new Promise((r) => { resolveEntitlements = r; }));
  let resolveCreate!: (res: CreateBookingResponse) => void;
  vi.mocked(api.createRequest).mockReturnValueOnce(new Promise((r) => { resolveCreate = r; }));
  const onSubmitted = vi.fn();

  render(<Confirm menu={menu} staff={staff} slot={slot} autoConfirm onSubmitted={onSubmitted} />);
  await waitFor(() => expect(screen.queryByText(/キャンセル料の決まりを確かめています/)).toBeNull());

  expect(primary().disabled).toBe(true);
  fireEvent.click(primary());
  expect(api.createRequest).not.toHaveBeenCalled();

  await act(async () => {
    resolveEntitlements([makeEntitlement({ id: 'delayed-pass', name: '遅れて届いた回数券', remaining: 4 })]);
  });

  const passBtn = await screen.findByRole('button', { name: /遅れて届いた回数券/ });
  expect(passBtn.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('遅れて届いた回数券を使う（残り 4→3）')).toBeTruthy();
  await waitFor(() => expect(primary().disabled).toBe(false));

  fireEvent.click(primary());
  await waitFor(() => expect(api.createRequest).toHaveBeenCalledWith(expect.objectContaining({ entitlement_id: 'delayed-pass' }), expect.any(String)));
  expect(primary().textContent).toContain('送信中');

  await act(async () => {
    resolveCreate({ booking_id: 'b-delayed', status: 'confirmed' });
  });
  await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 'b-delayed', status: 'confirmed' })));
  expect(primary().textContent).not.toContain('送信中');
});

it('送信中に券の選択変更や再描画が起きても送った内容を固定し、予約成功の応答を捨てない', async () => {
  vi.mocked(api.entitlements).mockResolvedValue([
    makeEntitlement({ id: 'pass-a', name: 'ヨガ秋券', expiresAt: '2026-11-29T15:00:00.000Z', remaining: 4 }),
    makeEntitlement({ id: 'pass-b', name: 'ヨガ冬券', expiresAt: '2026-12-30T15:00:00.000Z', remaining: 5 }),
  ]);
  let resolveCreate!: (res: CreateBookingResponse) => void;
  vi.mocked(api.createRequest).mockReturnValueOnce(new Promise((r) => { resolveCreate = r; }));
  const onSubmitted = vi.fn();

  const view = render(<Confirm menu={menu} staff={staff} slot={slot} autoConfirm onSubmitted={onSubmitted} />);
  await screen.findByRole('button', { name: /ヨガ秋券/ });
  await waitFor(() => expect(primary().disabled).toBe(false));

  fireEvent.click(primary());
  await waitFor(() => expect(api.createRequest).toHaveBeenCalledTimes(1));
  expect(primary().textContent).toContain('送信中');

  fireEvent.click(screen.getByRole('button', { name: /ヨガ冬券/ }));
  fireEvent.click(screen.getByRole('button', { name: '使わない' }));
  view.rerender(<Confirm menu={{ ...menu }} staff={{ ...staff }} slot={{ ...slot }} autoConfirm onSubmitted={onSubmitted} />);
  expect(screen.getByText('ヨガ秋券を使う（残り 4→3）')).toBeTruthy();

  await act(async () => {
    resolveCreate({ booking_id: 'b-in-flight', status: 'confirmed' });
  });
  await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 'b-in-flight', status: 'confirmed' })));
  expect(primary().disabled).toBe(false);
});

it('月謝を選んだときも今月の残り回数の変化を出し、再取得の通信失敗時は失敗の案内を出す', async () => {
  vi.mocked(api.entitlements)
    .mockResolvedValueOnce([
      makeEntitlement({ id: 'monthly-1', name: 'ヨガ月謝', kind: 'monthly', remaining: null, monthlyLimit: 4, monthAllowance: 4, monthUsed: 1, monthRemaining: 3, expiresAt: null, periodEnd: '2026-11-30T15:00:00.000Z' }),
    ])
    .mockRejectedValueOnce(new Error('network_down'));
  vi.mocked(api.createRequest).mockRejectedValueOnce({ status: 409, code: 'entitlement_unavailable', body: { error: 'entitlement_unavailable' } });

  render(<Confirm menu={menu} staff={staff} slot={slot} autoConfirm onSubmitted={() => {}} />);
  const monthlyBtn = await screen.findByRole('button', { name: /ヨガ月謝/ });
  expect(monthlyBtn.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('ヨガ月謝を使う（今月 残り 3→2）')).toBeTruthy();
  expect(screen.getByText('今月 あと 3→2 回')).toBeTruthy();

  await waitFor(() => expect(primary().disabled).toBe(false));
  fireEvent.click(primary());

  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('最新の状態を読み込めなかったため'));
  expect(screen.getByRole('alert').textContent).not.toContain('読み直したので');
  expect(screen.queryByRole('button', { name: /ヨガ月謝/ })).toBeNull();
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

it('確定時に 409 entitlement_unavailable が返ったら取り直し中は確認中として古い券を止め、完了後に案内を出して通常支払いで予約できる', async () => {
  let resolveReload!: (items: BookingEntitlement[]) => void;
  vi.mocked(api.entitlements)
    .mockResolvedValueOnce([makeEntitlement({ id: 'last-one', name: 'ヨガ 10 回券', remaining: 1 })])
    .mockReturnValueOnce(new Promise((r) => { resolveReload = r; }));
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

  const alertWhileReloading = await screen.findByRole('alert');
  expect(alertWhileReloading.textContent).toContain('選んだ回数券・月謝は使えなくなりました');
  expect(alertWhileReloading.textContent).toContain('確かめています');
  expect(alertWhileReloading.textContent).not.toContain('読み直したので');
  expect(primary().disabled).toBe(true);

  const staleBtn = screen.queryByRole('button', { name: /ヨガ 10 回券/ }) as HTMLButtonElement | null;
  if (staleBtn) {
    expect(staleBtn.disabled).toBe(true);
    fireEvent.click(staleBtn);
    expect(staleBtn.getAttribute('aria-pressed')).toBe('false');
  }
  fireEvent.click(primary());
  expect(api.createRequest).toHaveBeenCalledTimes(1);

  await act(async () => {
    resolveReload([makeEntitlement({ id: 'last-one', name: 'ヨガ 10 回券', remaining: 0, usable: false, unusableReason: 'month_used_up' })]);
  });

  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('最新の状態を読み直したので'));
  expect(await screen.findByText('この予約には使えません（残りの回数がありません）')).toBeTruthy();
  expect((screen.getByRole('textbox', { name: /ご要望/ }) as HTMLTextAreaElement).value).toBe('マット希望');
  await waitFor(() => expect(primary().disabled).toBe(false));

  fireEvent.click(primary());
  await waitFor(() => expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 'b-normal' })));
  expect(vi.mocked(api.createRequest).mock.calls[1][0]).not.toHaveProperty('entitlement_id');
});

it('表示の日時が同じでも開始の瞬間が異なる枠へ切り替わったら、古い枠の成功応答を採用せず新しい枠だけ確定できる', async () => {
  const firstDstSlot = { date: '2026-11-01', start: '01:30', startUtc: '2026-11-01T05:30:00.000Z', timeZone: 'America/New_York' };
  const secondDstSlot = { date: '2026-11-01', start: '01:30', startUtc: '2026-11-01T06:30:00.000Z', timeZone: 'America/New_York' };
  let resolveFirst!: (res: CreateBookingResponse) => void;
  let resolveSecond!: (res: CreateBookingResponse) => void;
  vi.mocked(api.createRequest)
    .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
    .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));
  const onSubmitted = vi.fn();

  const view = render(<Confirm menu={menu} staff={staff} slot={firstDstSlot} autoConfirm onSubmitted={onSubmitted} />);
  await waitFor(() => expect(primary().disabled).toBe(false));

  fireEvent.click(primary());
  await waitFor(() => expect(api.createRequest).toHaveBeenCalledTimes(1));
  expect(vi.mocked(api.createRequest).mock.calls[0][0].starts_at).toBe('2026-11-01T05:30:00.000Z');

  view.rerender(<Confirm menu={menu} staff={staff} slot={secondDstSlot} autoConfirm onSubmitted={onSubmitted} />);

  await act(async () => {
    resolveFirst({ booking_id: 'b-dst-first', status: 'confirmed' });
  });
  expect(onSubmitted).not.toHaveBeenCalled();

  await waitFor(() => expect(primary().disabled).toBe(false));
  fireEvent.click(primary());
  await waitFor(() => expect(api.createRequest).toHaveBeenCalledTimes(2));
  expect(vi.mocked(api.createRequest).mock.calls[1][0].starts_at).toBe('2026-11-01T06:30:00.000Z');
  expect(vi.mocked(api.createRequest).mock.calls[1][1]).not.toBe(vi.mocked(api.createRequest).mock.calls[0][1]);

  await act(async () => {
    resolveSecond({ booking_id: 'b-dst-second', status: 'confirmed' });
  });
  await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
  expect(onSubmitted).toHaveBeenCalledWith(expect.objectContaining({ bookingId: 'b-dst-second', status: 'confirmed' }));
});
