import { expect, it } from 'vitest';
import { tenantDataRetentionDeadline } from './data-retention';

it('同じ瞬間の起点から同じ日本時間の期限を返す', () => {
  expect(tenantDataRetentionDeadline('2026-12-31T15:00:00.000Z')).toBe('2027-04-01T00:00:00.000+09:00');
  expect(tenantDataRetentionDeadline('2027-01-01T00:00:00.000+09:00')).toBe('2027-04-01T00:00:00.000+09:00');
});

it.each([null, '', 'bad', '2027-01-01T00:00:00'])('不明な起点は期限を案内しない: %s', anchor => {
  expect(tenantDataRetentionDeadline(anchor)).toBeNull();
});
