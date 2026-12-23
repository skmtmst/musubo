import { afterEach, expect, it, vi } from 'vitest';
vi.mock('./broadcast-delivery-limit.js', () => ({}));
vi.mock('./broadcast-preflight.js', () => ({}));
vi.mock('../../services/dedup-broadcast.js', () => ({}));
import { recordBroadcastApprovalEvent } from './broadcast-approval.js';

afterEach(() => vi.useRealTimers());
it('writes approval activity in the same JST format as lifecycle activity', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T01:05:00.123Z'));
  const bind = vi.fn(() => ({ run: vi.fn().mockResolvedValue({ success: true }) }));
  const db = { prepare: () => ({ bind }) } as unknown as D1Database;
  await recordBroadcastApprovalEvent(db, 'broadcast', 'staff', 'approved');
  expect(bind.mock.calls[0]?.at(-1)).toBe('2026-12-11T10:05:00.123+09:00');
});
