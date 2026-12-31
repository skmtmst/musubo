import { describe, it, expect, vi, beforeEach } from 'vitest';

// 実 SQL の一意制約と再試行は DB 側で試す。ここでは入力・既定値・リンク発行・404/409/400の変換を確かめる。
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

  getAffiliates: vi.fn(),
  getAffiliateById: vi.fn(),
  getAffiliateByCode: vi.fn(),
  createAffiliate: vi.fn(),
  createAffiliateWithRandomCode: vi.fn(),
  createAffiliateLink: vi.fn(),
  updateAffiliate: vi.fn(),
  deleteAffiliate: vi.fn(),
  recordAffiliateClick: vi.fn(),
  getAffiliateReport: vi.fn(),
  getAffiliateReportV2: vi.fn(),
  getFriendById: vi.fn(),
  getFriendJourney: vi.fn(),
  getAffiliateByFriendId: vi.fn(),
  getAffiliateJourneys: vi.fn(),
  listAffiliateLinks: vi.fn(),
  listAffiliateOffers: vi.fn().mockResolvedValue([]),
  // resolveLinkBaseUrl → getLinkBaseUrl
  getLinkBaseUrl: vi.fn(),
};
vi.mock('@line-crm/db', async (importOriginal) => {
  const { followTimeSql, isDeletedCustomerId } = await importOriginal<typeof import('@line-crm/db')>();
  return { ...dbMocks, followTimeSql, isDeletedCustomerId };
});

const worker = (await import('../index.js')).default;

const API_KEY = 'test-owner-key';
const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const ACCOUNT_ID = 'account-1';
const env = {
  DB: {} as D1Database,
  LINE_LOGIN_CHANNEL_ID: '2000000000',
  API_KEY,
  WORKER_URL: 'https://worker.example.com',
} as unknown as import('../index.js').Env['Bindings'];

function get(path: string) {
  const separator = path.includes('?') ? '&' : '?';
  const headers = new Headers({ Authorization: `Bearer ${API_KEY}` });
  return worker.fetch(
    new Request(`https://worker.example.com${path}${separator}accountId=${ACCOUNT_ID}`, { method: 'GET', headers }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

function post(path: string, body: unknown) {
  const separator = path.includes('?') ? '&' : '?';
  const headers = new Headers({
    Authorization: `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
  });
  return worker.fetch(
    new Request(`https://worker.example.com${path}${separator}accountId=${ACCOUNT_ID}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

function remove(path: string) {
  const separator = path.includes('?') ? '&' : '?';
  const headers = new Headers({ Authorization: `Bearer ${API_KEY}` });
  return worker.fetch(
    new Request(`https://worker.example.com${path}${separator}accountId=${ACCOUNT_ID}`, { method: 'DELETE', headers }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

function put(path: string, body: unknown) {
  const separator = path.includes('?') ? '&' : '?';
  const headers = new Headers({
    Authorization: `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
  });
  return worker.fetch(
    new Request(`https://worker.example.com${path}${separator}accountId=${ACCOUNT_ID}`, {
      method: 'PUT', headers, body: JSON.stringify(body),
    }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

const UNIQUE_CODE_ERR = new Error('D1_ERROR: UNIQUE constraint failed: affiliates.code');
const UNIQUE_FRIEND_ERR = new Error(
  'D1_ERROR: UNIQUE constraint failed: affiliates.friend_id',
);

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getLineAccounts.mockResolvedValue([
    { id: ACCOUNT_ID, tenant_id: TENANT_ID },
  ]);
  dbMocks.getLinkBaseUrl.mockResolvedValue(null); // 設定がなければ WORKER_URL/r を使う。
});

describe('POST /api/affiliates — random-code create', () => {
  it('auto-generates a code when none is supplied', async () => {
    dbMocks.createAffiliateWithRandomCode.mockResolvedValue({
      id: 'aff-1',
      name: 'Alice',
      code: 'Ab3xYz',
      commission_rate: 10,
      is_active: 1,
      created_at: '2026-07-07T00:00:00.000+09:00',
      friend_id: null,
    });

    const res = await post('/api/affiliates', { name: 'Alice', commissionRate: 10 });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      success: boolean;
      data: { code: string };
      link: unknown;
    };
    expect(body.success).toBe(true);
    expect(body.data.code).toBe('Ab3xYz');
    // 友だち指定も明示的な初期リンク発行もなければ、既定では発行しない。
    expect(body.link).toBeNull();
    expect(dbMocks.createAffiliateWithRandomCode).toHaveBeenCalledWith(env.DB, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      name: 'Alice',
      commissionRate: 10,
      friendId: null,
    });
    // 旧形式の明示的な作成関数は呼ばない。
    expect(dbMocks.createAffiliate).not.toHaveBeenCalled();
  });
});

describe('POST /api/affiliates — friend binding', () => {
  it('issues an initial link and uses friend.display_name when name omitted', async () => {
    dbMocks.getFriendById.mockResolvedValue({
      id: 'friend-1', display_name: 'Bob', line_account_id: ACCOUNT_ID,
    });
    dbMocks.createAffiliateWithRandomCode.mockResolvedValue({
      id: 'aff-2',
      name: 'Bob',
      code: 'Cd4wVu',
      commission_rate: 0,
      is_active: 1,
      created_at: '2026-07-07T00:00:00.000+09:00',
      friend_id: 'friend-1',
    });
    dbMocks.createAffiliateLink.mockResolvedValue({
      id: 'link-1',
      affiliate_id: 'aff-2',
      ref_code: 'Ef5tSr',
      label: null,
      line_account_id: null,
      is_active: 1,
      created_at: '2026-07-07T00:00:00.000+09:00',
      click_count: 0,
    });

    const res = await post('/api/affiliates', { friendId: 'friend-1' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      success: boolean;
      data: { name: string; friendId: string };
      link: { refCode: string; url: string };
    };
    expect(body.success).toBe(true);
    expect(body.data.name).toBe('Bob');
    expect(body.data.friendId).toBe('friend-1');
    // 友だち指定があれば初期リンクを既定で発行する。
    expect(body.link.refCode).toBe('Ef5tSr');
    expect(body.link.url).toBe('https://worker.example.com/r/Ef5tSr');
    expect(dbMocks.createAffiliateWithRandomCode).toHaveBeenCalledWith(env.DB, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      name: 'Bob',
      commissionRate: undefined,
      friendId: 'friend-1',
    });
  });

  it('404s when the friend does not exist', async () => {
    dbMocks.getFriendById.mockResolvedValue(null);
    const res = await post('/api/affiliates', { friendId: 'ghost' });
    expect(res.status).toBe(404);
    expect(dbMocks.createAffiliateWithRandomCode).not.toHaveBeenCalled();
  });

  it('409s when the friend is already an affiliate', async () => {
    dbMocks.getFriendById.mockResolvedValue({
      id: 'friend-1', display_name: 'Bob', line_account_id: ACCOUNT_ID,
    });
    dbMocks.createAffiliateWithRandomCode.mockRejectedValue(UNIQUE_FRIEND_ERR);
    dbMocks.getAffiliateByFriendId.mockResolvedValue({
      id: 'aff-existing',
      name: 'Bob',
      code: 'old123',
      commission_rate: 0,
      is_active: 1,
      created_at: '2026-06-01T00:00:00.000+09:00',
      friend_id: 'friend-1',
    });

    const res = await post('/api/affiliates', { friendId: 'friend-1' });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { success: boolean; error: { code: string; message: string } };
    expect(body.success).toBe(false);
    expect(body.error.message).toBe('この友だちは既にアフィリエイターです');
  });
});

describe('POST /api/affiliates — legacy explicit code (back-compat)', () => {
  it('accepts { name, code } and creates via createAffiliate', async () => {
    dbMocks.createAffiliate.mockResolvedValue({
      id: 'aff-3',
      name: 'Legacy',
      code: 'promo2026',
      commission_rate: 5,
      is_active: 1,
      created_at: '2026-07-07T00:00:00.000+09:00',
      friend_id: null,
    });

    const res = await post('/api/affiliates', {
      name: 'Legacy',
      code: 'promo2026',
      commissionRate: 5,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { success: boolean; data: { code: string } };
    expect(body.data.code).toBe('promo2026');
    expect(dbMocks.createAffiliate).toHaveBeenCalledWith(env.DB, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      name: 'Legacy',
      code: 'promo2026',
      commissionRate: 5,
    });
    expect(dbMocks.createAffiliateWithRandomCode).not.toHaveBeenCalled();
  });

  it('409s on a duplicate explicit code', async () => {
    dbMocks.createAffiliate.mockRejectedValue(UNIQUE_CODE_ERR);
    const res = await post('/api/affiliates', { name: 'Dup', code: 'takenCode' });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.message).toBe('このコードは既に使われています');
  });
});

describe('POST /api/affiliates — code validation', () => {
  it('rejects a code shorter than 4 chars', async () => {
    const res = await post('/api/affiliates', { name: 'Short', code: 'ab' });
    expect(res.status).toBe(400);
    expect(dbMocks.createAffiliate).not.toHaveBeenCalled();
  });

  it('rejects a code with non-alphanumeric characters', async () => {
    const res = await post('/api/affiliates', { name: 'Bad', code: 'bad-code!' });
    expect(res.status).toBe(400);
    expect(dbMocks.createAffiliate).not.toHaveBeenCalled();
  });

  it('400s when name, code, and friendId are all missing', async () => {
    const res = await post('/api/affiliates', { commissionRate: 10 });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/affiliates/:id/links — offer_name enrichment', () => {
  it('attaches offer_name to rows with offer_id and null to rows without', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({
      id: 'aff-1',
      name: 'Alice',
      code: 'Ab3xYz',
      commission_rate: 10,
      is_active: 1,
      created_at: '2026-07-07T00:00:00.000+09:00',
      friend_id: null,
    });
    dbMocks.listAffiliateLinks.mockResolvedValue([
      {
        id: 'link-1',
        affiliate_id: 'aff-1',
        ref_code: 'Ref001',
        label: null,
        line_account_id: null,
        offer_id: 'offer-A',
        is_active: 1,
        created_at: '2026-07-07T00:00:00.000+09:00',
        click_count: 0,
      },
      {
        id: 'link-2',
        affiliate_id: 'aff-1',
        ref_code: 'Ref002',
        label: null,
        line_account_id: null,
        offer_id: null,
        is_active: 1,
        created_at: '2026-07-07T00:00:00.000+09:00',
        click_count: 0,
      },
    ]);
    dbMocks.listAffiliateOffers.mockResolvedValue([
      { id: 'offer-A', name: 'Summer Campaign', is_active: 1, reward_amount: 100, description: null, line_account_id: null, tag_id: null, scenario_id: null, created_at: '2026-07-01T00:00:00.000+09:00' },
    ]);

    const res = await get('/api/affiliates/aff-1/links');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: Array<{ id: string; offer_id: string | null; offer_name: string | null }>;
    };
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(2);
    expect(body.data[0].offer_name).toBe('Summer Campaign');
    expect(body.data[1].offer_name).toBeNull();
  });
});

describe('紹介者APIの所属境界', () => {
  it('複数の店を見られても選んだ店だけを取得し、未割当も含めない', async () => {
    dbMocks.getLineAccounts.mockResolvedValue([{ id: ACCOUNT_ID, tenant_id: TENANT_ID }, { id: 'account-2', tenant_id: TENANT_ID }]);
    dbMocks.getAffiliates.mockResolvedValue([]);
    expect((await get('/api/affiliates')).status).toBe(200);
    expect(dbMocks.getAffiliates).toHaveBeenCalledWith(env.DB, {
      tenantId: TENANT_ID,
      allowedLineAccountIds: [ACCOUNT_ID],
      includeUnassigned: false,
    });
  });

  it('選択なしでは一覧を読み出さない', async () => {
    const response = await worker.fetch(new Request('https://worker.example.com/api/affiliates', { headers: { Authorization: `Bearer ${API_KEY}` } }), env, { waitUntil() {} } as unknown as ExecutionContext);
    expect(response.status).toBe(400);
    expect(dbMocks.getAffiliates).not.toHaveBeenCalled();
  });

  it('所属外IDは詳細・更新・停止・関連情報の全てで404にする', async () => {
    dbMocks.getAffiliateById.mockResolvedValue(null);
    const responses = await Promise.all([
      get('/api/affiliates/other'),
      put('/api/affiliates/other', { isActive: false }),
      remove('/api/affiliates/other'),
      get('/api/affiliates/other/report'),
      get('/api/affiliates/other/journeys'),
      get('/api/affiliates/other/links'),
    ]);
    expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404, 404, 404]);
    expect(dbMocks.updateAffiliate).toHaveBeenCalledWith(
      env.DB,
      'other',
      expect.anything(),
      expect.objectContaining({
        tenantId: TENANT_ID,
        allowedLineAccountIds: [ACCOUNT_ID],
      }),
      undefined,
    );
    expect(dbMocks.getAffiliateReportV2).not.toHaveBeenCalled();
    expect(dbMocks.getAffiliateJourneys).not.toHaveBeenCalled();
    expect(dbMocks.listAffiliateLinks).not.toHaveBeenCalled();
  });

  it('所属外アカウントを指定した作成は断る（R348: query と body が食い違う入力は 403）', async () => {
    const response = await post('/api/affiliates', {
      name: '越境',
      lineAccountId: 'account-other',
    });
    // query=account-1・body=account-other の食い違いは middleware が 403 で断り、
    // 存在の有無を route まで届けない。作成は起きない。
    expect(response.status).toBe(403);
    expect(dbMocks.createAffiliateWithRandomCode).not.toHaveBeenCalled();
  });
});

describe('紹介者の比較付き保存', () => {
  const expected = {
    name: 'Alice', rewardMode: 'fixed', commissionRate: 0, isActive: true,
    email: null, holdDays: null, payoutCycle: null, notifyOnConversion: false,
  };

  it('画面が読んだ値をDBの比較条件へ渡し、保存結果を返す', async () => {
    dbMocks.updateAffiliate.mockResolvedValue({ id: 'aff-1', name: '更新後', code: 'code1', commission_rate: 0, is_active: 1 });
    const res = await put('/api/affiliates/aff-1', { name: '更新後', expected });
    expect(res.status).toBe(200);
    expect(dbMocks.updateAffiliate).toHaveBeenCalledWith(env.DB, 'aff-1', expect.objectContaining({ name: '更新後' }), expect.objectContaining({ tenantId: TENANT_ID }), {
      name: 'Alice', reward_mode: 'fixed', commission_rate: 0, is_active: 1,
      email: null, hold_days: null, payout_cycle: null, notify_on_conversion: 0,
    });
    expect(await res.json()).toMatchObject({ success: true, data: { name: '更新後' } });
  });

  it('同時保存の失敗をVERSION_CONFLICTの409にする', async () => {
    dbMocks.updateAffiliate.mockRejectedValueOnce(new Error('AFFILIATE_VERSION_CONFLICT'));
    const res = await put('/api/affiliates/aff-1', { name: '更新後', expected });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, error: { code: 'VERSION_CONFLICT' } });
  });

  it.each([null, [], {}, { ...expected, rewardMode: ['fixed'] }, { ...expected, rewardMode: { toString: 'fixed' } }, { ...expected, isActive: 1 }, { ...expected, email: 1 }, { ...expected, commissionRate: null }, { ...expected, holdDays: '7' }])('不正な比較条件 %j は保存前に400にする', async value => {
    expect((await put('/api/affiliates/aff-1', { name: '更新後', expected: value })).status).toBe(400);
    expect(dbMocks.updateAffiliate).not.toHaveBeenCalled();
  });

  it('比較なしの既存入力は比較を要求しない', async () => {
    dbMocks.updateAffiliate.mockResolvedValue({ id: 'aff-1', name: '従来', commission_rate: 0, is_active: 0 });
    expect((await put('/api/affiliates/aff-1', { isActive: false })).status).toBe(200);
    expect(dbMocks.updateAffiliate.mock.calls[0][4]).toBeUndefined();
  });

  it('過去の承認額が不明な409は版の競合と区別する', async () => {
    dbMocks.updateAffiliate.mockRejectedValueOnce(new Error('APPROVED_REWARD_SNAPSHOT_MISSING'));
    const res = await put('/api/affiliates/aff-1', { rewardMode: 'none', expected });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'APPROVED_REWARD_SNAPSHOT_MISSING' } });
  });
});

describe('紹介者の停止と履歴保持', () => {
  it('DELETEでは物理削除せず、停止操作を案内する', async () => {
    dbMocks.getAffiliateById.mockResolvedValue({
      id: 'aff-1', tenant_id: TENANT_ID, line_account_id: ACCOUNT_ID,
    });
    const res = await remove('/api/affiliates/aff-1');
    expect(res.status).toBe(405);
    const body = (await res.json()) as { code: string; error: { code: string; message: string } };
    expect(body.error.code).toBe('PHYSICAL_DELETE_DISABLED');
    expect(body.error.message).toContain('紹介を止める操作');
    expect(dbMocks.deleteAffiliate).not.toHaveBeenCalled();
  });

  it('停止中の紹介コードでは新しいクリックを記録しない', async () => {
    dbMocks.getAffiliateByCode.mockResolvedValue({
      id: 'aff-paused',
      name: 'Stopped',
      code: 'stopped1',
      commission_rate: 10,
      is_active: 0,
      created_at: '2026-07-07T00:00:00.000+09:00',
      friend_id: null,
    });
    const res = await post('/api/affiliates/click', { code: 'stopped1' });
    expect(res.status).toBe(404);
    expect(dbMocks.recordAffiliateClick).not.toHaveBeenCalled();
  });
});

describe('報酬率の範囲検査（#554 点検#505中2）', () => {
  it.each([101, 1000, -1, Number.NaN, 'high'])('commissionRate=%s の作成を400で弾く', async (rate) => {
    const res = await post('/api/affiliates', { name: 'Alice', commissionRate: rate });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.message).toContain('0から100');
    expect(dbMocks.createAffiliateWithRandomCode).not.toHaveBeenCalled();
    expect(dbMocks.createAffiliate).not.toHaveBeenCalled();
  });

  it.each([0, 100])('commissionRate=%s の作成は通す', async (rate) => {
    dbMocks.createAffiliateWithRandomCode.mockResolvedValue({
      id: 'aff-1', name: 'Alice', code: 'Ab3xYz', commission_rate: rate,
      is_active: 1, created_at: '2026-07-07T00:00:00.000+09:00', friend_id: null,
    });
    const res = await post('/api/affiliates', { name: 'Alice', commissionRate: rate });
    expect(res.status).toBe(201);
  });

  it('更新で100超を400で弾き、保存しない', async () => {
    const res = await put('/api/affiliates/aff-1', { commissionRate: 10000 });
    expect(res.status).toBe(400);
    expect(dbMocks.updateAffiliate).not.toHaveBeenCalled();
  });

  it('更新で100は通す', async () => {
    dbMocks.updateAffiliate.mockResolvedValue({
      id: 'aff-1', name: 'Alice', code: 'Ab3xYz', commission_rate: 100,
      is_active: 1, created_at: '2026-07-07T00:00:00.000+09:00', friend_id: null,
    });
    const res = await put('/api/affiliates/aff-1', { commissionRate: 100 });
    expect(res.status).toBe(200);
  });
});
