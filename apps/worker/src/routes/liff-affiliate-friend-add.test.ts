import { signedLiffState } from '../test-utils/liff-oauth.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// 実 OAuth コールバックの入口で、新規の友だちだけを参加者へ通知する。自己クリックと既存友だちの再訪は通知しない。DB・通知と LINE の応答だけを差し替える。

const dbMocks = {

  getLineAccounts: vi.fn().mockResolvedValue([
    { id: 'account-main', login_channel_id: '2000000000' },
  ]),
  getStaffByApiKey: vi.fn(),
  recoverStalledBroadcasts: vi.fn(),
  recoverStuckDeliveries: vi.fn(),
  // /auth/callback deps
  getFriendByLineUserIdForAccount: vi.fn(),
  upsertFriend: vi.fn(),
  createUser: vi.fn().mockResolvedValue({ id: 'U-uuid' }),
  getUserByEmailForAccess: vi.fn().mockResolvedValue(null),
  linkFriendToUser: vi.fn().mockResolvedValue(undefined),
  resolveEntryRouteRef: vi.fn(async (_db: unknown, ref: string) => ref),
  getEntryRouteByRefCode: vi.fn().mockResolvedValue(null),
  recordRefTracking: vi.fn().mockResolvedValue(undefined),
  recordFriendAddAttributionCandidate: vi.fn().mockResolvedValue({ status: 'pending' }),
  getTrackedLinkById: vi.fn().mockResolvedValue(null),
  getMessageTemplateById: vi.fn().mockResolvedValue(null),
  getAffiliateLinkByRefCode: vi.fn().mockResolvedValue(null),
  getAffiliateOfferById: vi.fn().mockResolvedValue(null),
  getAffiliateById: vi.fn().mockResolvedValue(null),
  addTagToFriend: vi.fn().mockResolvedValue(undefined),
  getLineAccountByChannelId: vi.fn().mockResolvedValue(null),
  getLineAccountById: vi.fn().mockResolvedValue({ id: 'account-main', login_channel_id: '2000000000', tenant_id: null }),
  isLineAccountTenantActive: vi.fn().mockResolvedValue(true),
  getScenarios: vi.fn().mockResolvedValue([]),
  enrollFriendInScenario: vi.fn().mockResolvedValue(null),
  getScenarioSteps: vi.fn().mockResolvedValue([]),
  getTrafficPoolBySlug: vi.fn().mockResolvedValue(null),
  getTrafficPoolById: vi.fn().mockResolvedValue(null),
  getRandomPoolAccount: vi.fn().mockResolvedValue(null),
  getPoolAccounts: vi.fn().mockResolvedValue([]),
  jstNow: () => '2026-07-07 00:00:00',
};
vi.mock('@line-crm/db', async (importOriginal) => ({
  ...dbMocks,
  followTimeSql: (await importOriginal<typeof import('@line-crm/db')>()).followTimeSql,
}));

const notifyAffiliateFriendAdd = vi.fn().mockResolvedValue(undefined);
vi.mock('../services/affiliate-notifier.js', () => ({ notifyAffiliateFriendAdd }));

const worker = (await import('../index.js')).default;

// 通知の期待値に関係しない SQL は、何もしない prepared statement で依存を満たす。
const DB = {
  prepare: () => ({
    bind: () => ({
      run: async () => ({ meta: { changes: 0 } }),
      first: async () => null,
      all: async () => ({ results: [] }),
    }),
  }),
} as unknown as D1Database;

const env = {
  DB,
  LIFF_URL: 'https://liff.line.me/1000000000-DefaultAA',
  WORKER_URL: 'https://worker.example.com',
  LINE_LOGIN_CHANNEL_ID: '2000000000',
  LINE_LOGIN_CHANNEL_SECRET: 'secret',
  LINE_CHANNEL_SECRET: 'test-oauth-secret',
  LINE_CHANNEL_ACCESS_TOKEN: 'env-token',
} as unknown as import('../index.js').Env['Bindings'];

function installFetchMock() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api.line.me/oauth2/v2.1/token') {
        return new Response(
          JSON.stringify({ access_token: 'at', id_token: 'idt', token_type: 'Bearer' }),
          { status: 200 },
        );
      }
      if (url === 'https://api.line.me/oauth2/v2.1/verify') {
        return new Response(JSON.stringify({ sub: 'U-new-friend', name: 'Tester' }), {
          status: 200,
        });
      }
      if (url === 'https://api.line.me/v2/profile') {
        return new Response(
          JSON.stringify({ userId: 'U-new-friend', displayName: 'Tester' }),
          { status: 200 },
        );
      }
      // bot/info などは404を返し、完了ページへの代替経路を試す。
      return new Response('not found', { status: 404 });
    }),
  );
}

async function callback(ref: string) {
  const signed = await signedLiffState(env.LINE_CHANNEL_SECRET, { ref });
  const state = signed.state;
  return worker.fetch(
    new Request(
      `https://worker.example.com/auth/callback?code=abc&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: signed.cookie } },
    ),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  installFetchMock();
  dbMocks.createUser.mockResolvedValue({ id: 'U-uuid' });
  dbMocks.upsertFriend.mockResolvedValue({
    id: 'F-new',
    line_user_id: 'U-new-friend',
    line_account_id: null,
    user_id: null,
  });
});

describe('GET /auth/callback — affiliate friend-add notification', () => {
  it('notifies the affiliate for a new friend via an offer affiliate link', async () => {
    dbMocks.getFriendByLineUserIdForAccount.mockResolvedValue(null);
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue({
      id: 'AL-1',
      affiliate_id: 'AFF-1',
      ref_code: 'aff-ref',
      offer_id: 'OFF-1',
    });
    dbMocks.getAffiliateOfferById.mockResolvedValue({
      id: 'OFF-1',
      name: '案件A',
      tag_id: null,
      scenario_id: null,
      is_active: 1,
    });
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'AFF-1', friend_id: 'F-owner' });

    await callback('aff-ref');

    expect(notifyAffiliateFriendAdd).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'AFF-1',
      '案件A',
    );
    expect(dbMocks.recordFriendAddAttributionCandidate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        lineAccountId: 'account-main',
        friendId: 'F-new',
        refCode: 'aff-ref',
        source: 'line_login',
      }),
    );
  });

  it('notifies with null offer name for a generic (offer-less) affiliate link', async () => {
    dbMocks.getFriendByLineUserIdForAccount.mockResolvedValue(null);
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue({
      id: 'AL-2',
      affiliate_id: 'AFF-1',
      ref_code: 'aff-generic',
      offer_id: null,
    });
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'AFF-1', friend_id: 'F-owner' });

    await callback('aff-generic');

    expect(notifyAffiliateFriendAdd).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'AFF-1',
      null,
    );
  });

  it('does NOT notify on a self-click (affiliate adds their own bot)', async () => {
    dbMocks.getFriendByLineUserIdForAccount.mockResolvedValue(null);
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue({
      id: 'AL-3',
      affiliate_id: 'AFF-1',
      ref_code: 'aff-self',
      offer_id: 'OFF-1',
    });
    dbMocks.getAffiliateOfferById.mockResolvedValue({
      id: 'OFF-1',
      name: '案件A',
      tag_id: null,
      scenario_id: null,
      is_active: 1,
    });
    // 自分自身の友だち追加を再現する。
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'AFF-1', friend_id: 'F-new' });

    await callback('aff-self');

    expect(notifyAffiliateFriendAdd).not.toHaveBeenCalled();
  });

  it('does NOT notify when the friend already existed (re-touch)', async () => {
    // 保存済みの友だちは新規追加と扱わない。
    dbMocks.getFriendByLineUserIdForAccount.mockResolvedValue({
      id: 'F-new',
      line_user_id: 'U-new-friend',
      line_account_id: null,
      user_id: 'U-uuid',
    });
    dbMocks.getAffiliateLinkByRefCode.mockResolvedValue({
      id: 'AL-4',
      affiliate_id: 'AFF-1',
      ref_code: 'aff-ref',
      offer_id: 'OFF-1',
    });
    dbMocks.getAffiliateOfferById.mockResolvedValue({
      id: 'OFF-1',
      name: '案件A',
      tag_id: null,
      scenario_id: null,
      is_active: 1,
    });
    dbMocks.getAffiliateById.mockResolvedValue({ id: 'AFF-1', friend_id: 'F-owner' });

    await callback('aff-ref');

    expect(notifyAffiliateFriendAdd).not.toHaveBeenCalled();
  });
});
