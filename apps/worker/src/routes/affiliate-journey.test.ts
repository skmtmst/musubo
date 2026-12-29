import { describe, it, expect, vi, beforeEach } from 'vitest';

// 集計 SQL は DB パッケージの実 SQLite 試験で検証し、ここでは DB を差し替えて引数・カーソルの接続と応答形式を確かめる。
const dbMocks = {

  getLineAccounts: vi.fn().mockResolvedValue([]),
  getLineAccountScopeEntries: vi.fn(async (...args: unknown[]) => dbMocks.getLineAccounts(...args)),
  getAccountSetting: vi.fn().mockResolvedValue(null),
  getVersionedAccountSetting: vi.fn().mockResolvedValue({
    version: 1,
    data: { features: { affiliates: true } },
  }),
  getPlatformSetting: async () => 'false', // Explicit Off fixture for route authorization.
  getStaffByApiKey: vi.fn(),
  recoverStalledBroadcasts: vi.fn(),
  recoverStuckDeliveries: vi.fn(),

  getAffiliateById: vi.fn(),
  getAffiliateReportV2: vi.fn(),
  getFriendById: vi.fn(),
  getFriendJourney: vi.fn(),
  getAffiliateJourneys: vi.fn(),
};
vi.mock('@line-crm/db', async (importOriginal) => {
  const { followTimeSql } = await importOriginal<typeof import('@line-crm/db')>();
  return { ...dbMocks, followTimeSql };
});

const worker = (await import('../index.js')).default;

const API_KEY = 'test-owner-key';
const env = {
  DB: {} as D1Database,
  LINE_LOGIN_CHANNEL_ID: '2000000000',
  API_KEY,
} as unknown as import('../index.js').Env['Bindings'];

// 個別キーの利用者が見つからない場合は、環境の API_KEY を owner とする既存の認証経路を試す。
function call(path: string, init?: RequestInit) {
  const separator = path.includes('?') ? '&' : '?';
  const scopedPath = `${path}${separator}accountId=account-1`;
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${API_KEY}`);
  return worker.fetch(
    new Request(`https://worker.example.com${scopedPath}`, { ...init, headers }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getLineAccounts.mockResolvedValue([
    { id: 'account-1', tenant_id: '00000000-0000-4000-8000-000000000001' },
  ]);
  dbMocks.getFriendById.mockImplementation(async (_db: unknown, id: string) => (
    id === 'friend-1' ? { id, line_account_id: 'account-1' } : null
  ));
});

describe('GET /api/friends/:id/journey', () => {
  it('wraps db events under { events } ascending', async () => {
    const events = [
      { at: '2026-06-12T00:00:00.000+09:00', type: 'touch', refCode: 'refA', affiliateId: 'aff-A' },
      { at: '2026-06-17T00:00:00.000+09:00', type: 'friend_add' },
      { at: '2026-06-27T00:00:00.000+09:00', type: 'touch', refCode: 'refB', affiliateId: 'aff-B' },
      { at: '2026-07-02T00:00:00.000+09:00', type: 'conversion', refCode: 'refB', affiliateId: 'aff-B' },
    ];
    dbMocks.getFriendJourney.mockResolvedValue(events);

    const res = await call('/api/friends/friend-1/journey');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: { events: typeof events } };
    expect(body.success).toBe(true);
    expect(body.data.events).toHaveLength(4);
    expect(body.data.events.map((e) => e.type)).toEqual(['touch', 'friend_add', 'touch', 'conversion']);
    expect(dbMocks.getFriendJourney).toHaveBeenCalledWith(env.DB, 'friend-1');
  });

  it('returns 404 for an unknown or out-of-scope friend', async () => {
    dbMocks.getFriendJourney.mockResolvedValue([]);
    const res = await call('/api/friends/ghost/journey');
    expect(res.status).toBe(404);
    expect(dbMocks.getFriendJourney).not.toHaveBeenCalled();
  });
});

describe('GET /api/affiliates/:id/journeys', () => {
  it('404s when the affiliate does not exist', async () => {
    dbMocks.getAffiliateById.mockResolvedValue(null);
    const res = await call('/api/affiliates/nope/journeys');
    expect(res.status).toBe(404);
    expect(dbMocks.getAffiliateJourneys).not.toHaveBeenCalled();
  });

  it('passes limit + cursor through and returns items + nextCursor', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-A' });
    dbMocks.getAffiliateJourneys.mockResolvedValue({
      items: [{ friendId: 'friend-1', addedAt: '2026-07-01T00:00:00.000+09:00' }],
      nextCursor: { beforeAt: '2026-07-01T00:00:00.000+09:00', beforeId: 'friend-1' },
    });

    const res = await call('/api/affiliates/aff-A/journeys?limit=2&beforeAt=2026-07-05T00:00:00.000%2B09:00&beforeId=friend-9');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: unknown[]; nextCursor: unknown };
    expect(body.data).toHaveLength(1);
    expect(body.nextCursor).toEqual({ beforeAt: '2026-07-01T00:00:00.000+09:00', beforeId: 'friend-1' });
    expect(dbMocks.getAffiliateJourneys).toHaveBeenCalledWith(env.DB, 'aff-A', {
      limit: 2,
      beforeAt: '2026-07-05T00:00:00.000+09:00',
      beforeId: 'friend-9',
    });
  });
});

describe('GET /api/affiliates/:id/report (v2)', () => {
  it('404s when the report is null', async () => {
    dbMocks.getAffiliateReportV2.mockResolvedValue(null);
    const res = await call('/api/affiliates/nope/report');
    expect(res.status).toBe(404);
  });

  it('returns the v2 report and forwards the identity-key fragment', async () => {
    const report = {
      affiliateId: 'aff-A',
      friendAdds: 1,
      conversions: 0,
      clicks: 3,
      linkClicks: 7,
      conversionsByPoint: [],
      revenue: 0,
      estimatedCommission: 0,
      duplicateFlags: [],
    };
    dbMocks.getAffiliateReportV2.mockResolvedValue(report);
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'aff-A', line_account_id: 'account-1' });

    const res = await call('/api/affiliates/aff-A/report');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: typeof report };
    expect(body.data.friendAdds).toBe(1);
    expect(body.data.duplicateFlags).toEqual([]);
    const callArg = dbMocks.getAffiliateReportV2.mock.calls[0][2] as { identityKeySql: string };
    expect(typeof callArg.identityKeySql).toBe('string');
    expect(callArg.identityKeySql).toContain('COALESCE');
  });
});
