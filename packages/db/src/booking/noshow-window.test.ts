import { expect, test } from 'vitest';
import { noshowWindowSince } from './sales.js';
test.each(['2026-12-10T15:00:00Z', '2026-12-11T14:59:59Z'])('集計開始日は日本時間の0時: %s', now => {
  expect(noshowWindowSince(6, Date.parse(now))).toBe('2026-06-10T15:00:00.000Z');
});
test('日本の日付が変わると集計開始日も変わる', () => {
  expect(noshowWindowSince(6, Date.parse('2026-12-11T15:00:00Z'))).toBe('2026-06-11T15:00:00.000Z');
});
