// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { CustomerCoupon } from '@line-crm/shared';
const fx = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), use: vi.fn(), count: vi.fn() }));
vi.mock('../lib/api.js', () => ({ api: { customerLook: vi.fn().mockResolvedValue({ success: true, data: { settings: { liff_theme: 'line' } } }), coupons: fx,
  bookingSettings: vi.fn().mockResolvedValue({}), liffConfig: vi.fn().mockResolvedValue({ success: true, data: { accountName: 'お店' } }) } }));
vi.mock('@line/liff', () => ({ default: { closeWindow: vi.fn() } }));
import Coupons, { couponDeadlineNote, couponLine } from './coupons.js';
import { LiffApiError } from '../lib/api-error.js';

const coupon = (patch: Partial<CustomerCoupon> = {}): CustomerCoupon => ({
  id: 'c1', receiptId: 'r1', state: 'usable', title: 'はじめてのご来店 20%引き', kindLabel: '割引', countLabel: '1回のみ使用可能', benefit: '20%引き', beforePrice: '',
  conditions: '3,000円以上', code: 'WELCOME20', instructions: 'お会計で見せてください', imageUrl: '', periodShort: '12/31 23:59 まで',
  periodLong: '2026年12月1日 0:00 〜 2026年12月31日 23:59', startShort: '12/1', daysLeft: 27, usedCount: 0, remainingUses: 1, lastUsedAt: null, receivedAt: '2026-12-01', ...patch,
});
beforeEach(() => {
  fx.list.mockReset().mockResolvedValue({ usable: [coupon(), coupon({ id: 'c2', title: '味玉 1個サービス', benefit: '', daysLeft: 3 })], past: [coupon({ id: 'c3', title: 'ドリンク 1杯無料', state: 'used', lastUsedAt: '2026-12-02T13:40:00+09:00' })] });
  fx.detail.mockReset().mockResolvedValue(coupon());
  fx.use.mockReset().mockResolvedValue({ message: 'クーポンの使用を記録しました', replayed: false, usedAt: '2026-12-04T13:20:07+09:00', coupon: coupon({ state: 'used', usedCount: 1, remainingUses: 0, lastUsedAt: '2026-12-04T13:20:07+09:00' }) });
});
afterEach(cleanup);
const mount = (path = '/coupons') => render(<MemoryRouter initialEntries={[path]}><Coupons /></MemoryRouter>);

test('札と1行の言葉: あと○日・今日まで・開始前・使用済み・期限切れ', () => {
  expect(couponDeadlineNote(coupon({ daysLeft: 3 }))).toEqual({ label: 'あと3日', urgent: true });
  expect(couponDeadlineNote(coupon({ daysLeft: 0 }))).toEqual({ label: '今日まで', urgent: true });
  expect(couponDeadlineNote(coupon({ daysLeft: 4 }))).toBeNull();
  expect(couponDeadlineNote(coupon({ state: 'expired' }))).toEqual({ label: '期限切れ', urgent: false });
  expect(couponLine(coupon({ state: 'upcoming', startShort: '12/10' }))).toBe('12/10 から使えます');
  expect(couponLine(coupon({ state: 'used', lastUsedAt: '2026-12-02T13:40:00+09:00' }))).toBe('12/2 13:40 に使用');
});

test('一覧は使える・使用済みをタブで分け、行を押すと詳細が開く。押しただけでは使用済みにしない', async () => {
  mount();
  expect(await screen.findByRole('tab', { name: '使える 2' })).toBeTruthy();
  expect(screen.getByText('あと3日')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: '使用済み・期限切れ 1' }));
  expect(screen.getByText('使用済み')).toBeTruthy();
  expect(screen.getByText('12/2 13:40 に使用')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: '使える 2' }));
  fireEvent.click(screen.getByRole('button', { name: /はじめてのご来店 20%引き/ }));
  expect(await screen.findByRole('heading', { name: 'はじめてのご来店 20%引き' })).toBeTruthy();
  expect(fx.detail).toHaveBeenCalledWith('c1');
  expect(fx.use).not.toHaveBeenCalled();
  for (const value of ['3,000円以上', '2026年12月1日 0:00 〜 2026年12月31日 23:59', 'WELCOME20', 'お会計で見せてください', 'お店の方の前で押してください']) expect(screen.getByText(value)).toBeTruthy();
});

test('0件と読めないときの案内', async () => {
  fx.list.mockResolvedValueOnce({ usable: [], past: [] });
  mount();
  expect(await screen.findByText('使えるクーポンはありません')).toBeTruthy();
  expect(screen.getByText('新しいクーポンが届くと、ここに表示されます。')).toBeTruthy();
  cleanup();
  fx.list.mockRejectedValueOnce(new Error('offline'));
  mount();
  expect(await screen.findByText('クーポンを読み込めませんでした')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
  expect(await screen.findByRole('tab', { name: '使える 2' })).toBeTruthy();
});

test('確認の窓のあとだけ使用済みにし、失敗したら同じ操作の番号でやり直す。使用後は時計を出しボタンを消す', async () => {
  mount('/coupons?couponId=c1');
  fireEvent.click(await screen.findByRole('button', { name: '使用済みにする' }));
  const dialog = await screen.findByRole('dialog', { name: '使用済みにしますか？' });
  expect(within(dialog).getByText('お店の方に確認してから押してください。使用済みにすると元に戻せません。')).toBeTruthy();
  expect(fx.use).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'お店の方に確認しました' }));
  fx.use.mockRejectedValueOnce(new Error('timeout'));
  fireEvent.click(within(dialog).getByRole('button', { name: '使用を確定する' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: '使用を確定する' }));
  expect(await screen.findByText('使用済みにしました')).toBeTruthy();
  expect(fx.use).toHaveBeenCalledTimes(2);
  expect(fx.use.mock.calls[0]).toEqual(fx.use.mock.calls[1]);
  expect(screen.getByText('12/4 13:20 に使用')).toBeTruthy();
  expect(screen.getByText(/^いま \d{2}:\d{2}:\d{2}$/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '使用済みにする' })).toBeNull();
});

test('使えなかった理由はサーバの文をそのまま出す。確認をやめれば記録しない', async () => {
  mount('/coupons?couponId=c1');
  fireEvent.click(await screen.findByRole('button', { name: '使用済みにする' }));
  const dialog = await screen.findByRole('dialog', { name: '使用済みにしますか？' });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'お店の方に確認しました' }));
  fx.use.mockRejectedValueOnce(new LiffApiError(409, { success: false, error: 'クーポンの期限が切れています' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '使用を確定する' }));
  expect((await screen.findByRole('alert')).textContent).toContain('クーポンの期限が切れています');
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }));
  expect(screen.queryByText('使用済みにしました')).toBeNull();
});

test('使用済み・期限切れ・開始前・無いクーポンはボタンを出さず理由を1行で出す', async () => {
  for (const [patch, text] of [
    [{ state: 'used', lastUsedAt: '2026-12-02T13:40:00+09:00' }, 'このクーポンは使用済みです（12/2 13:40 に使用）'],
    [{ state: 'expired' }, 'クーポンの期限が切れています'],
    [{ state: 'upcoming', startShort: '12/10' }, '12/10 から使えます'],
  ] as const) {
    fx.detail.mockResolvedValueOnce(coupon(patch as Partial<CustomerCoupon>));
    mount('/coupons?couponId=c1');
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '使用済みにする' })).toBeNull();
    cleanup();
  }
  fx.detail.mockRejectedValueOnce(new LiffApiError(404, { success: false, error: 'このクーポンは使えません' }));
  mount('/coupons?couponId=gone');
  expect(await screen.findByText('このクーポンは使えません')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '使用済みにする' })).toBeNull();
});


test('連続タップだけでは使用せず、スタッフ確認後の1回だけ記録する。開き直したら確認し直す', async () => {
  mount('/coupons?couponId=c1');
  fireEvent.click(await screen.findByRole('button', { name: '使用済みにする' }));
  let dialog = await screen.findByRole('dialog', { name: '使用済みにしますか？' });
  fireEvent.click(within(dialog).getByRole('button', { name: '使用を確定する' }));
  expect(fx.use).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'お店の方に確認しました' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '閉じる' }));
  fireEvent.click(screen.getByRole('button', { name: '使用済みにする' }));
  dialog = await screen.findByRole('dialog', { name: '使用済みにしますか？' });
  expect((within(dialog).getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  const confirm = within(dialog).getByRole('button', { name: '使用を確定する' });
  expect((confirm as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(within(dialog).getByRole('checkbox'));
  let finish!: (value: unknown) => void;
  fx.use.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  fireEvent.click(confirm); fireEvent.click(confirm);
  expect(fx.use).toHaveBeenCalledTimes(1);
  finish({ message: 'クーポンの使用を記録しました', usedAt: '2026-12-04T13:20:07+09:00', coupon: coupon({ state: 'used' }) });
  expect(await screen.findByText('使用済みにしました')).toBeTruthy();
});

test('店員の確認を外すと確定を止め、送信中は確認欄を変えられない', async () => {
  fx.use.mockImplementationOnce(() => new Promise(() => {}));
  mount('/coupons?couponId=c1');
  fireEvent.click(await screen.findByRole('button', { name: '使用済みにする' }));
  const dialog = await screen.findByRole('dialog', { name: '使用済みにしますか？' });
  const check = within(dialog).getByRole('checkbox', { name: 'お店の方に確認しました' }) as HTMLInputElement;
  const confirm = within(dialog).getByRole('button', { name: '使用を確定する' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(fx.use).not.toHaveBeenCalled();
  fireEvent.click(check);
  expect(confirm.disabled).toBe(false);
  fireEvent.click(check);
  expect(confirm.disabled).toBe(true);
  fireEvent.click(check);
  fireEvent.click(confirm);
  expect(fx.use).toHaveBeenCalledTimes(1);
  expect(check.disabled).toBe(true);
});
