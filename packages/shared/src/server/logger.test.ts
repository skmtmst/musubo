import { afterEach, expect, it, vi } from 'vitest';
import { logger } from './logger.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
it('回収の失敗は固定コードと件数だけを出し、内部IDや例外本文を出さない', () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  logger.error('events.waitlist.recovery_row_failed.expired', {
    failedCount: 1,
    waitlistId: 'synthetic-row-1',
    error: '非公開の本文',
    token: 'synthetic-private-token',
  } as Parameters<typeof logger.error>[1]);
  const event = JSON.parse(output.mock.calls[0][0] as string);
  expect(event).toMatchObject({ code: 'events.waitlist.recovery_row_failed.expired', failedCount: 1 });
  expect(Object.keys(event).sort()).toEqual(['timestamp', 'level', 'code', 'requestId', 'invocationId', 'source', 'failedCount'].sort());
  expect(JSON.stringify(event)).not.toContain('synthetic-row-1');
  expect(JSON.stringify(event)).not.toContain('非公開の本文');
  expect(JSON.stringify(event)).not.toContain('synthetic-private-token');
});
it.each([
  'https://example.test/private?name=人工の顧客',
  '非公開の本文',
  'events.waitlist.recovery_row_failed\nprivate',
])('イベントコードの形が不正なら固定の無効コードに置き換える：%s', invalidCode => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  logger.error(invalidCode, { failedCount: 1 });
  const event = JSON.parse(output.mock.calls[0][0] as string);
  expect(event.code).toBe('invalid_log_event');
  expect(JSON.stringify(event)).not.toContain(invalidCode.trim());
});

it('通常の数値メトリクスと基本フィールドをそのまま出力する', () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2099-06-01T00:00:00.000Z'));
  const output = vi.spyOn(console, 'warn').mockImplementation(() => {});
  logger.warn('standard_event', { count: 2, failedCount: 1, status: 429, durationMs: 12.4 });
  expect(JSON.parse(output.mock.calls[0][0] as string)).toEqual({
    timestamp: '2099-06-01T00:00:00.000Z', level: 'warn', code: 'standard_event',
    requestId: null, invocationId: null, source: 'background',
    count: 2, failedCount: 1, status: 429, durationMs: 12,
  });
});
