// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DEFAULT_CUSTOMER_LOOK } from '@line-crm/shared';
import { applyCustomerLook } from './customer-look.js';

const variants = [
  ['natural', '#ffffff', '#1a1a1a', '23px'],
  ['modern', '#f5f5f5', '#111111', '14px'],
  ['gentle', '#ffffff', '#3b2a22', '21px'],
  ['night', '#172a47', '#f2f5fa', '23px'],
  ['line', '#ffffff', '#1d1d1f', '14px'],
] as const;
const css = (selector: string) => getComputedStyle(document.querySelector(selector)!);
beforeEach(() => {
  vi.resetModules();
  const style = document.createElement('style'); style.dataset.lookFixture = '';
  style.textContent = readFileSync(join(import.meta.dirname, '../../index.html'), 'utf8').match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
  document.head.append(style);
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('liff', { getProfile: async () => ({ userId: 'fixture', displayName: '試験のお客さま' }), getIDToken: () => null });
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = '';
  document.documentElement.removeAttribute('style');
  for (const key of ['data-customer-look', 'data-customer-design', 'data-liff-theme']) document.documentElement.removeAttribute(key);
  document.querySelectorAll('#customer-look-style, [data-look-fixture]').forEach(node => node.remove());
});
test.each(variants)('旧予約の%sは移動案内を読みやすい面で表示する', async (preset, ground, text, radius) => {
  applyCustomerLook({ ...DEFAULT_CUSTOMER_LOOK, preset });
  const { initBooking } = await import('./booking.js'); initBooking();
  expect(document.body.textContent).toContain('このページは移動しました');
  expect(css('.card').backgroundColor).toBe(ground);
  expect(css('.card').borderRadius).toBe(radius);
  expect(css('.card').color).toBe(text);
  expect(fetch).not.toHaveBeenCalled();
});

test.each(['line', 'custom'] as const)('%sの背景面トークンを白いカード面と混ぜない', preset => {
  applyCustomerLook({ ...DEFAULT_CUSTOMER_LOOK, preset });
  expect(document.documentElement.style.getPropertyValue('--color-ground')).toBe('#f5f5f7');
  expect(document.documentElement.style.getPropertyValue('--customer-ground')).toBe('#ffffff');
});
