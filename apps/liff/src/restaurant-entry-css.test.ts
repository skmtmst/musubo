import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';

const loaded = vi.hoisted(() => [] as string[]);
vi.mock('./embedded.css', () => { loaded.push('embedded'); return {}; });

// 画面本体も共通CSSを読むため、入口自身の指定は salon-entry-wiring で確かめる。
test('席の予約の配備入口は共通CSSと画面を読む', async () => {
  const deployed = await import('../../worker/src/client/restaurant/main.js');
  expect(loaded).toEqual(['embedded']);
  const shared = await import('./restaurant-entry.js');
  expect(deployed.mountRestaurant).toBe(shared.mountRestaurant);
  expect(deployed.unmountRestaurant).toBe(shared.unmountRestaurant);
});

test('枠の付くまとまり（fieldset・legend）はブラウザの標準の線と余白を外す', () => {
  // この入口は全体の preflight を読まないので、外し忘れると選択肢のまわりに灰色の線が出る。
  const css = readFileSync(fileURLToPath(new URL('./embedded.css', import.meta.url)), 'utf8');
  const base = css.slice(css.indexOf('@layer base'));
  const rule = base.match(/:is\(fieldset,legend\)\s*\{([^}]*)\}/)?.[1] ?? '';
  for (const part of ['margin:0', 'padding:0', 'border:0']) expect(rule).toContain(part);
});
