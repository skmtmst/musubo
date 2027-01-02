import { afterEach, expect, test, vi } from 'vitest';
vi.mock('@line/liff', () => ({ default: {} }));
import liff, { setCustomerLiffRuntime, type CustomerLiffRuntime } from './liff-runtime.js';

const runtime = (inClient: boolean, available: boolean): CustomerLiffRuntime => ({
  getProfile: async () => ({ userId: 'U', displayName: '見本' }), getAccessToken: () => 't', closeWindow: () => {},
  isInClient: () => inClient, isApiAvailable: () => available, scanCodeV2: async () => ({ value: 'x' }),
});
afterEach(() => setCustomerLiffRuntime(null));

test.each([[true, true, true], [false, true, false], [true, false, false]])('QRの読み取り：LINEの中=%s・設定がオン=%s なら使える=%s', (inClient, available, expected) => {
  setCustomerLiffRuntime(runtime(inClient, available));
  expect(liff.canScanCode()).toBe(expected);
});
test('LINE の SDK に読み取りが無ければ使えない', () => {
  expect(liff.canScanCode()).toBe(false);
});
