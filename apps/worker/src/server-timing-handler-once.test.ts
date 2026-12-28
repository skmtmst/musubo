import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@line-crm/db', async (original) => ({
  followTimeSql: (await original<typeof import('@line-crm/db')>()).followTimeSql,
  getLineAccounts: vi.fn().mockResolvedValue([]),
  getTrafficPoolBySlug: vi.fn(),
  getTrafficPoolById: vi.fn(),
  getRandomPoolAccount: vi.fn(),
  getPoolAccounts: vi.fn(),
  getEntryRouteByRefCode: vi.fn(),
  getStaffByApiKey: vi.fn(),
  recoverStalledBroadcasts: vi.fn(),
  recoverStuckDeliveries: vi.fn(),
}));

import worker from './index.js';
import type { Env } from './worker-env.js';

afterEach(() => vi.restoreAllMocks());

describe('Server-Timing handler middleware registration', () => {
  it('後段に登録された経路でも handler 時間を二重加算しない', async () => {
    let now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const assets: Fetcher = {
      fetch: vi.fn(async () => {
        now += 50;
        return new Response('static', { status: 200 });
      }),
    } as unknown as Fetcher;

    const res = await worker.fetch(
      new Request('https://worker.example.com/spa-timing-check'),
      { DB: {} as D1Database, ASSETS: assets } as Env['Bindings'],
      { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext,
    );

    expect(res.status).toBe(200);
    const header = res.headers.get('Server-Timing') ?? '';
    expect(header).toContain('total;dur=50.00');
    expect(header).toContain('handler;dur=50.00');
  });
});
