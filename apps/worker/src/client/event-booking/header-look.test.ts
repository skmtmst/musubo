// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { DEFAULT_CUSTOMER_LOOK } from '@line-crm/shared';
import { applyCustomerLook } from '../customer-look.js';
afterEach(() => {
  vi.unstubAllGlobals(); vi.resetModules(); document.body.innerHTML = ''; document.body.className = '';
  document.documentElement.removeAttribute('style');
  document.querySelectorAll('#customer-look-style, [data-look-fixture]').forEach(node => node.remove());
});
test.each(['night', 'natural', 'modern', 'gentle', 'line'] as const)('実イベント入口の上帯は%sの主色の上に読める文字を出す', async preset => {
  vi.resetModules(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const style = document.createElement('style'); style.dataset.lookFixture = '';
  style.textContent = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8'); document.head.append(style);
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: [] }))));
  applyCustomerLook({ ...DEFAULT_CUSTOMER_LOOK, preset });
  const { mountEventBooking } = await import('./main.js');
  await act(async () => mountEventBooking(document.getElementById('app')!, { liffId: 'fixture', lineUserId: 'fixture', idToken: 'fixture' }, { kind: 'history' }));
  const header = document.querySelector('header')!;
  expect(header.textContent).toBe('予約履歴');
  expect(getComputedStyle(header).backgroundColor).toBe(document.documentElement.style.getPropertyValue('--customer-primary'));
  expect(getComputedStyle(header).color).toBe(document.documentElement.style.getPropertyValue('--customer-on-primary'));
});
