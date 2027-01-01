// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
const liff = vi.hoisted(() => ({ canScanCode: vi.fn(() => true), scanCode: vi.fn() }));
vi.mock('../lib/liff-runtime.js', () => ({ default: liff }));
import StampScanButton, { stampQrPath } from './stamp-scan-button.js';

const QR = 'https://liff.line.me/2000-abc/visit-stamps/qr?accountId=shop&liffId=2000-abc&token=tok_1';
afterEach(() => { cleanup(); liff.canScanCode.mockReturnValue(true); liff.scanCode.mockReset(); });
const scan = async (value: string | null) => {
  liff.scanCode.mockResolvedValue(value);
  const open = vi.fn();
  render(<StampScanButton accountId="shop" open={open} />);
  fireEvent.click(screen.getByRole('button', { name: 'QRコードをスキャン' }));
  await vi.waitFor(() => expect((screen.getByRole('button', { name: 'QRコードをスキャン' }) as HTMLButtonElement).disabled).toBe(false));
  return open;
};

test('お店のQRを読むと、カメラで読んだ時と同じ押印の画面へ進む', async () => {
  expect(await scan(QR)).toHaveBeenCalledExactlyOnceWith('/visit-stamps/qr?accountId=shop&token=tok_1&liffId=2000-abc');
});
test('ほかの店・ほかの用途・ほかのサイトのQRは開かず、理由を出す', async () => {
  for (const value of [QR.replace('accountId=shop', 'accountId=other'), 'https://example.com/visit-stamps/qr?accountId=shop&token=a', 'https://liff.line.me/2000-abc/?page=coupons', 'javascript:alert(1)', 'ただの文字']) expect(stampQrPath(value, 'shop')).toBeNull();
  expect(await scan('https://example.com/')).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('このお店の来店スタンプのQRコードではありません');
});
test('読まずに閉じたら何も言わず、カメラを開けなければ別の読み方を案内する', async () => {
  expect(await scan(null)).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
  liff.scanCode.mockRejectedValue(new Error('denied'));
  fireEvent.click(screen.getByRole('button', { name: 'QRコードをスキャン' }));
  expect((await screen.findByRole('alert')).textContent).toContain('LINEのカメラで');
});
test('LINE側で読み取りを使えない時は、ボタンを出さない', () => {
  liff.canScanCode.mockReturnValue(false);
  render(<StampScanButton accountId="shop" />);
  expect(screen.queryByRole('button')).toBeNull();
});
test.each([
  ['濃い色', '#3c37c8', 'var(--color-canvas)', 'transparent'],
  ['薄い色', '#f6c9d6', 'var(--color-ink)', 'var(--color-liff-line-strong)'],
])('カードが%sなら、ボタンも同じ色にし、文字を読める色に変える', (_name, color, ink, border) => {
  render(<StampScanButton accountId="shop" color={color} />);
  const style = screen.getByRole('button', { name: 'QRコードをスキャン' }).getAttribute('style')!.replace(/\s+/g, '');
  expect(style).toContain(`background-color:${color}`);
  expect(style).toContain(`color:${ink}`);
  expect(style).toContain(border);
});
