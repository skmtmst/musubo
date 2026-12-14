import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { finalizeEventIdempotencyResponse, purgeExpiredEventIdempotency, reserveEventIdempotency } from './event-booking-idempotency.js';

let db: SqliteD1;
const now = new Date('2026-12-12T00:00:00.000Z');
const input = { key: 'booking-key', lineAccountId: 'account-a', friendId: 'friend-a', ttlMinutes: 5, now };
beforeEach(() => { db = createTestD1(); });
afterEach(() => db.raw.close());

describe('イベント申込の重複防止キーの実行権', () => {
  test('同時要求のうちキーを確保できた1件だけが進める', async () => {
    const results = await Promise.all([reserveEventIdempotency(db.db, input), reserveEventIdempotency(db.db, input)]);
    expect(results.map((result) => result.kind).sort()).toEqual(['in_progress', 'inserted']);
  });
  test.each([
    { lineAccountId: 'other-account', friendId: 'friend-a' },
    { lineAccountId: 'account-a', friendId: 'other-friend' },
  ])('同じキーを別の店・友だちで使っても実行権を渡さない：%j', async (other) => {
    await reserveEventIdempotency(db.db, input);
    await finalizeEventIdempotencyResponse(db.db, { ...input, status: 201, body: { id: 'private-booking' } });
    expect(await reserveEventIdempotency(db.db, { ...input, ...other })).toEqual({ kind: 'in_progress' });
    expect(await reserveEventIdempotency(db.db, input)).toEqual({ kind: 'cached', status: 201, body: { id: 'private-booking' } });
  });
  test('期限切れでもINSERTに失敗した要求を実行者とせず、期限切れ回収後に改めて確保する', async () => {
    await reserveEventIdempotency(db.db, input);
    const later = new Date(now.getTime() + 6 * 60_000);
    expect(await reserveEventIdempotency(db.db, { ...input, now: later })).toEqual({ kind: 'in_progress' });
    expect(await purgeExpiredEventIdempotency(db.db, later)).toBe(1);
    expect(await reserveEventIdempotency(db.db, { ...input, now: later })).toEqual({ kind: 'inserted' });
    expect(await reserveEventIdempotency(db.db, { ...input, now: later })).toEqual({ kind: 'in_progress' });
  });
});
