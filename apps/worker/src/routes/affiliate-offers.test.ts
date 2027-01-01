import { describe, it, expect, vi, beforeEach } from 'vitest';

// 実 INSERT/UPDATE は DB パッケージで検証し、ここでは入力の接続、必須名・非負整数の報酬、応答の camelCase と404を確かめる。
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

  createAffiliateOffer: vi.fn(),
  updateAffiliateOffer: vi.fn(),
  listAffiliateOffers: vi.fn(),
  getAffiliateOfferById: vi.fn(),
  createOfferVersion: vi.fn(),
  getCurrentOfferVersion: vi.fn(),
  listOfferVersions: vi.fn(),
  getOfferCapStatus: vi.fn(),
};
vi.mock('@line-crm/db', async (original) => {
  const { readFolderAssignment, FolderAssignmentError, followTimeSql, isDeletedCustomerId } = await original<typeof import('@line-crm/db')>();
  return { ...dbMocks, readFolderAssignment, FolderAssignmentError, followTimeSql, isDeletedCustomerId };
});

const worker = (await import('../index.js')).default;

const API_KEY = 'test-owner-key';
const env = {
  DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as unknown as D1Database,
  LINE_LOGIN_CHANNEL_ID: '2000000000',
  API_KEY,
  WORKER_URL: 'https://worker.example.com',
} as unknown as import('../index.js').Env['Bindings'];

function req(method: string, path: string, body?: unknown) {
  const separator = path.includes('?') ? '&' : '?';
  const scopedPath = `${path}${separator}accountId=account-1`;
  const headers = new Headers({ Authorization: `Bearer ${API_KEY}` });
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return worker.fetch(
    new Request(`https://worker.example.com${scopedPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    env,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  );
}

const OFFER_ROW = {
  id: 'off-1',
  name: 'キャンペーンA',
  description: '説明',
  reward_amount: 1000,
  reward_miles: 500,
  mileage_program_id: 'default',
  line_account_id: null,
  tag_id: null,
  scenario_id: null,
  is_active: 1,
  created_at: '2026-01-01 00:00:00',
};

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getLineAccounts.mockResolvedValue([
    { id: 'account-1', tenant_id: '00000000-0000-4000-8000-000000000001' },
  ]);
});

describe('POST /api/affiliate-offers', () => {
  it('creates an offer and serializes snake → camel', async () => {
    dbMocks.createAffiliateOffer.mockResolvedValue(OFFER_ROW);
    const res = await req('POST', '/api/affiliate-offers', {
      name: 'キャンペーンA',
      description: '説明',
      rewardAmount: 1000,
      rewardMiles: 500,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { success: boolean; data: Record<string, unknown> };
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      id: 'off-1',
      name: 'キャンペーンA',
      rewardAmount: 1000,
      rewardMiles: 500,
      isActive: true,
    });
    expect(dbMocks.createAffiliateOffer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ name: 'キャンペーンA', rewardAmount: 1000, rewardMiles: 500 }),
    );
  });

  it('rejects a missing name with 400', async () => {
    const res = await req('POST', '/api/affiliate-offers', { rewardAmount: 100 });
    expect(res.status).toBe(400);
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  it('rejects a negative rewardAmount with 400', async () => {
    const res = await req('POST', '/api/affiliate-offers', { name: 'x', rewardAmount: -1 });
    expect(res.status).toBe(400);
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  it('rejects a non-integer rewardAmount with 400', async () => {
    const res = await req('POST', '/api/affiliate-offers', { name: 'x', rewardAmount: 1.5 });
    expect(res.status).toBe(400);
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  it('accepts an omitted rewardAmount (defaults db-side)', async () => {
    dbMocks.createAffiliateOffer.mockResolvedValue({ ...OFFER_ROW, reward_amount: 0 });
    const res = await req('POST', '/api/affiliate-offers', { name: 'x' });
    expect(res.status).toBe(201);
  });

  it('rejects a negative rewardMiles with 400', async () => {
    const res = await req('POST', '/api/affiliate-offers', { name: 'x', rewardMiles: -1 });
    expect(res.status).toBe(400);
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  //  重大1: 選べる先が複数あるのに空欄で押すと 400。文言はそのまま
  // 画面へ出すので、運用者の言葉で返す。
  it('rejects a missing lineAccountId with 400 when several accounts are visible', async () => {
    dbMocks.getLineAccounts.mockResolvedValue([
      { id: 'account-1', tenant_id: '00000000-0000-4000-8000-000000000001' },
      { id: 'account-2', tenant_id: '00000000-0000-4000-8000-000000000001' },
    ]);
    const res = await req('POST', '/api/affiliate-offers', { name: 'x' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { success: boolean; error: { code: string; message: string } };
    expect(body.error.message).toContain('LINEアカウントを選んでください');
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });
});

describe('GET /api/affiliate-offers', () => {
  it('lists all offers', async () => {
    dbMocks.listAffiliateOffers.mockResolvedValue([OFFER_ROW]);
    const res = await req('GET', '/api/affiliate-offers');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: string }> };
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toBe('off-1');
    expect(dbMocks.listAffiliateOffers).toHaveBeenCalledWith(
      expect.anything(),
      { activeOnly: false, includeUnassigned: true, lineAccountIds: ['account-1'] },
    );
  });

  it('passes activeOnly=true through', async () => {
    dbMocks.listAffiliateOffers.mockResolvedValue([]);
    await req('GET', '/api/affiliate-offers?activeOnly=true');
    expect(dbMocks.listAffiliateOffers).toHaveBeenCalledWith(
      expect.anything(),
      { activeOnly: true, includeUnassigned: true, lineAccountIds: ['account-1'] },
    );
  });
});

describe('GET /api/affiliate-offers/:id', () => {
  it('404s an unknown offer', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue(null);
    const res = await req('GET', '/api/affiliate-offers/nope');
    expect(res.status).toBe(404);
  });
});

describe('PUT /api/affiliate-offers/:id', () => {
  it('updates and returns the serialized offer', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue(OFFER_ROW);
    dbMocks.updateAffiliateOffer.mockResolvedValue({ ...OFFER_ROW, is_active: 0 });
    const res = await req('PUT', '/api/affiliate-offers/off-1', { isActive: false });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { isActive: boolean } };
    expect(body.data.isActive).toBe(false);
    expect(dbMocks.updateAffiliateOffer).toHaveBeenCalledWith(
      expect.anything(),
      'off-1',
      expect.objectContaining({ is_active: 0 }),
    );
  });

  it('404s an unknown offer before updating', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue(null);
    const res = await req('PUT', '/api/affiliate-offers/nope', { name: 'z' });
    expect(res.status).toBe(404);
    expect(dbMocks.updateAffiliateOffer).not.toHaveBeenCalled();
  });

  it('rejects an empty name with 400', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue(OFFER_ROW);
    const res = await req('PUT', '/api/affiliate-offers/off-1', { name: '   ' });
    expect(res.status).toBe(400);
    expect(dbMocks.updateAffiliateOffer).not.toHaveBeenCalled();
  });

  it('rejects a negative rewardAmount with 400', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue(OFFER_ROW);
    const res = await req('PUT', '/api/affiliate-offers/off-1', { rewardAmount: -5 });
    expect(res.status).toBe(400);
  });

  it('passes rewardMiles through on update', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue(OFFER_ROW);
    dbMocks.updateAffiliateOffer.mockResolvedValue({ ...OFFER_ROW, reward_miles: 750 });
    const res = await req('PUT', '/api/affiliate-offers/off-1', { rewardMiles: 750 });
    expect(res.status).toBe(200);
    expect(dbMocks.updateAffiliateOffer).toHaveBeenCalledWith(
      expect.anything(),
      'off-1',
      expect.objectContaining({ reward_miles: 750 }),
    );
  });
});

describe('タグ・シナリオの所属検査（#554 点検#505中3）', () => {
  // タグ・シナリオの存在確認だけ本物の振る舞いにし、他は既存モックを使う。
  // 保管済み・停止中も本物と同じく「見えるが選べない」行を返す。
  const visibleTags = new Map([
    ['tag-1', { accountId: 'account-1', status: 'active' }],
    ['tag-archived', { accountId: 'account-1', status: 'archived' }],
  ]);
  const visibleScenarios = new Map([
    ['sc-1', { accountId: 'account-1', isActive: 1 }],
    ['sc-stopped', { accountId: 'account-1', isActive: 0 }],
  ]);
  const fakeDb = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: async () => {
          const [id, lineAccountId] = args as [string, string];
          if (sql.includes('FROM tags')) {
            const tag = visibleTags.get(id);
            return tag && tag.accountId === lineAccountId ? { id, status: tag.status } : null;
          }
          const scenario = visibleScenarios.get(id);
          return scenario && scenario.accountId === lineAccountId
            ? { id, is_active: scenario.isActive }
            : null;
        },
      }),
    }),
  } as unknown as D1Database;

  function reqWithDb(method: string, path: string, body?: unknown) {
    const separator = path.includes('?') ? '&' : '?';
    const headers = new Headers({ Authorization: `Bearer ${API_KEY}` });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    return worker.fetch(
      new Request(`https://worker.example.com${path}${separator}accountId=account-1`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
      { ...env, DB: fakeDb },
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
  }

  it('同じアカウントのタグ・シナリオ付き作成は通す', async () => {
    dbMocks.createAffiliateOffer.mockResolvedValue(OFFER_ROW);
    const res = await reqWithDb('POST', '/api/affiliate-offers', {
      name: 'キャンペーンA', tagId: 'tag-1', scenarioId: 'sc-1',
    });
    expect(res.status).toBe(201);
    expect(dbMocks.createAffiliateOffer).toHaveBeenCalled();
  });

  it('他アカウントのタグ付き作成を400で弾き、保存しない', async () => {
    const res = await reqWithDb('POST', '/api/affiliate-offers', {
      name: 'キャンペーンA', tagId: 'tag-2',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.message).toContain('タグ');
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  it('存在しないシナリオ付き作成を400で弾く', async () => {
    const res = await reqWithDb('POST', '/api/affiliate-offers', {
      name: 'キャンペーンA', scenarioId: 'sc-9',
    });
    expect(res.status).toBe(400);
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  it('更新で他アカウントのタグを400で弾く', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue({ ...OFFER_ROW, line_account_id: 'account-1' });
    const res = await reqWithDb('PUT', '/api/affiliate-offers/off-1', { tagId: 'tag-2' });
    expect(res.status).toBe(400);
    expect(dbMocks.updateAffiliateOffer).not.toHaveBeenCalled();
  });

  it('更新で同じアカウントのシナリオは通す', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue({ ...OFFER_ROW, line_account_id: 'account-1' });
    dbMocks.updateAffiliateOffer.mockResolvedValue({ ...OFFER_ROW, scenario_id: 'sc-1' });
    const res = await reqWithDb('PUT', '/api/affiliate-offers/off-1', { scenarioId: 'sc-1' });
    expect(res.status).toBe(200);
  });

  /*
   * 保管済みタグ・停止中シナリオは承認時点で実行できない。
   * 「保存は通るが成果の時に動かない」を防ぐため、保存の時点で
   * 具体的な理由つきで止める。
   */
  it('保管済みタグ付きの作成を具体的な理由つきで400で弾く', async () => {
    const res = await reqWithDb('POST', '/api/affiliate-offers', {
      name: 'キャンペーンA', tagId: 'tag-archived',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.message).toContain('保管済み');
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  it('停止中シナリオ付きの作成を具体的な理由つきで400で弾く', async () => {
    const res = await reqWithDb('POST', '/api/affiliate-offers', {
      name: 'キャンペーンA', scenarioId: 'sc-stopped',
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.message).toContain('停止中');
    expect(dbMocks.createAffiliateOffer).not.toHaveBeenCalled();
  });

  it('更新で保管済みタグを400で弾く（古い参照の上書き保存も同じ）', async () => {
    dbMocks.getAffiliateOfferById.mockResolvedValue({ ...OFFER_ROW, line_account_id: 'account-1' });
    const res = await reqWithDb('PUT', '/api/affiliate-offers/off-1', { tagId: 'tag-archived' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.message).toContain('保管済み');
    expect(dbMocks.updateAffiliateOffer).not.toHaveBeenCalled();
  });
});
