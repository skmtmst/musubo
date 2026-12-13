import { afterEach, expect, it, vi } from 'vitest';
import { logger } from './logger.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
it('回収の失敗は内部IDと許可した判定だけを出し、例外本文を出さない', () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  logger.error('events.waitlist.recovery_row_failed', {
    waitlistRecovery: { id: 'synthetic-row-1', decision: 'expired' },
    error: '非公開の本文', token: 'synthetic-private-token',
  } as Parameters<typeof logger.error>[1]);
  const event = JSON.parse(output.mock.calls[0][0] as string);
  expect(event).toMatchObject({ waitlistId: 'synthetic-row-1', decision: 'expired' });
  expect(Object.keys(event).sort()).toEqual(['timestamp', 'level', 'code', 'requestId', 'invocationId', 'source', 'waitlistId', 'decision'].sort());
  expect(JSON.stringify(event)).not.toContain('非公開の本文');
  expect(JSON.stringify(event)).not.toContain('synthetic-private-token');
});
it.each([
  { id: 'https://example.test/private?name=人工の顧客', decision: 'expired' },
  { id: 'synthetic-row-1', decision: '非公開の本文' },
  { id: 'synthetic-row-1\nprivate', decision: 'expired' },
])('内部IDや判定の形が不正ならログへ出さない：%j', value => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  logger.error('events.waitlist.recovery_row_failed', { waitlistRecovery: value } as Parameters<typeof logger.error>[1]);
  const event = JSON.parse(output.mock.calls[0][0] as string);
  expect(event).not.toHaveProperty('waitlistId');
  expect(event).not.toHaveProperty('decision');
});
it('回収エラー以外のコードから内部IDの項目を出せない', () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  logger.error('unrelated_event', { waitlistRecovery: { id: 'synthetic-row-1', decision: 'expired' } });
  expect(JSON.parse(output.mock.calls[0][0] as string)).not.toHaveProperty('waitlistId');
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
