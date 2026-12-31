import { unhandledWorkerError } from '../lib/unhandled-error.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';

const marks = {
  getSupportMarksWithUsage: vi.fn(),
  getSupportMarkArchiveImpact: vi.fn(),
  getSupportMarkById: vi.fn(),
  createSupportMark: vi.fn(),
  createSupportMarkWithAutomationRules: vi.fn(),
  createSupportMarkIdempotent: vi.fn(),
  SupportMarkCreateError: class SupportMarkCreateError extends Error {
    constructor(public readonly code: string, message: string) {
      super(message);
    }
  },
  updateSupportMark: vi.fn(),
  replaceAndArchiveSupportMark: vi.fn(),
  archiveSupportMarkWithReplacement: vi.fn(),
  SupportMarkArchiveError: class SupportMarkArchiveError extends Error {
    constructor(public readonly code: string, message: string) {
      super(message);
    }
  },
  getDefaultSupportMark: vi.fn(),
  setFriendSupportMark: vi.fn(),
  setFriendSupportMarkBulk: vi.fn(),
  reorderSupportMarks: vi.fn(),
};
const searches = {
  getSavedSearches: vi.fn(),
  getSavedSearchById: vi.fn(),
  createSavedSearch: vi.fn(),
  updateSavedSearch: vi.fn(),
  updateSavedSearchWithRevision: vi.fn(),
  deleteSavedSearch: vi.fn(),
  countSavedSearches: vi.fn(),
  getSavedSearchReferences: vi.fn(),
  getSavedSearchUsageCounts: vi.fn(),
  getSavedSearchReferenceUsageCounts: vi.fn(),
  reorderSavedSearches: vi.fn(),
  SAVED_SEARCH_LIMIT: 50,
  SAVED_SEARCH_SCOPES: ['friends', 'chats', 'bookings'],
  validateSearchConditions: (raw: unknown) => {
    const obj = raw as { all?: unknown[]; any?: unknown[] } | null;
    if (!obj || (!obj.all?.length && !obj.any?.length)) {
      return { ok: false as const, error: '条件が1つもありません' };
    }
    return { ok: true as const, value: obj };
  },
  validateSavedSegmentConditions: (raw: unknown) => {
    const obj = raw as { version?: unknown; condition?: { rules?: unknown[] } } | null;
    if (!obj || obj.version !== 1 || !obj.condition?.rules?.length) {
      return { ok: false as const, error: '対象条件が1つもありません' };
    }
    return { ok: true as const, value: obj };
  },
};
const accountAccess = {
  getVisibleLineAccountScope: vi.fn(),
};
const savedSearchInsights = {
  getSavedSearchMatchInsights: vi.fn(),
  getSavedSearchMatchPreview: vi.fn(),
};
const supportMarkAutomation = {
  SUPPORT_MARK_RULE_EVENTS: [
    'message_received', 'manual_reply_sent', 'staff_assigned', 'response_overdue', 'condition_matched',
  ],
  listSupportMarkAutomationRules: vi.fn(),
  listSupportMarkAutomationRulesForAccount: vi.fn(),
  createSupportMarkAutomationRule: vi.fn(),
  createSupportMarkAutomationRuleIdempotent: vi.fn(),
  SupportMarkRuleCreateError: class SupportMarkRuleCreateError extends Error {
    constructor(public readonly code: string, message: string) {
      super(message);
    }
  },
  updateSupportMarkAutomationRule: vi.fn(),
  archiveSupportMarkAutomationRule: vi.fn(),
  validateSupportMarkAutomationRuleInput: vi.fn(),
};
const segmentQuery = {
  buildSegmentWhere: vi.fn(),
};
const folders = {
  getFolders: vi.fn(),
  getFolderById: vi.fn(),
  createFolder: vi.fn(),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
  getWebinarFolderCounts: vi.fn(),
  getFolderItemCounts: vi.fn().mockResolvedValue(undefined),
  isFolderKind: (v: unknown) =>
    typeof v === 'string' && ['tag', 'template', 'media', 'webinar', 'reminder', 'scenario', 'auto_reply', 'broadcast', 'automation', 'common_action', 'webhook', 'conversion'].includes(v),
};
vi.mock('@line-crm/db', async (importOriginal) => {
  const { isDeletedCustomerId } = await importOriginal<typeof import('@line-crm/db')>();
  return { isDeletedCustomerId, ...marks, ...searches, ...folders };
});
vi.mock('../services/account-access.js', () => accountAccess);
vi.mock('../services/saved-search-insights.js', () => savedSearchInsights);
vi.mock('../services/support-mark-automation.js', () => supportMarkAutomation);
vi.mock('../services/segment-query.js', () => segmentQuery);
vi.mock('../services/segment-condition-owner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/segment-condition-owner.js')>();
  return {
    ...actual,
    validateConditionReferences: vi.fn(async () => ({ ok: true as const })),
  };
});

const { friendAttributes } = await import('./friend-attributes.js');

function makeApp(role: 'owner' | 'admin' | 'staff' = 'owner') {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'u-1', name: 'テスト', role, readOnly: false, tenantId: 'tenant-1' });
    return next();
  });
  app.route('/', friendAttributes);
  app.onError(unhandledWorkerError);
  return app;
}
const env = { DB: {} as D1Database };

function req(
  path: string,
  method: string,
  body?: unknown,
  role?: 'owner' | 'admin' | 'staff',
  headers: Record<string, string> = {},
) {
  return makeApp(role).fetch(
    new Request(`https://example.com${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
}

const MARK = {
  id: 'm-1',
  name: '未対応',
  color: '#F59E0B',
  is_default: 1,
  auto_on_inbound: 1,
  display_order: 0,
  display_locations_json: '["inbox","friends","friend_detail"]',
  created_at: '2026-08-16',
  revision: 1,
  updated_by: 'u-1',
  updated_at: '2026-08-16',
  archived_at: null,
  version: 1,
  created_by: 'u-1',
  tenant_id: 'tenant-1',
  line_account_id: 'account-1',
  is_inherited: 0,
};

const SEARCH = {
  id: 's-1',
  name: '犬の飼い主',
  scope: 'friends',
  conditions_json: '{"all":[{"kind":"tag","op":"has","value":"t1"}]}',
  created_by: 'u-1',
  line_account_id: 'account-1',
  is_shared: 1,
  display_order: 0,
  created_at: '2026-08-16',
};

const FOLDER = {
  id: 'fo-1',
  kind: 'template',
  account_id: null,
  name: 'よく使う',
  parent_id: null,
  display_order: 0,
  created_at: '2026-08-16',
  updated_at: '2026-08-16',
};

beforeEach(() => {
  vi.clearAllMocks();
  marks.getSupportMarksWithUsage.mockResolvedValue([{
    ...MARK,
    friend_count: 7,
    broadcasts: 2,
    scenarios: 1,
    auto_replies: 0,
    saved_searches: 3,
    automations: 1,
  }]);
  marks.getSupportMarkArchiveImpact.mockResolvedValue({
    mark: {
      ...MARK,
      id: 'm-2',
      is_default: 0,
      friend_count: 5,
      broadcasts: 0,
      scenarios: 0,
      auto_replies: 0,
      saved_searches: 0,
      automations: 0,
    },
    revision: 'm-2:1:5:0:0:0:0:0',
    canArchive: true,
    checkedAt: '2026-09-07T03:00:00+09:00',
  });
  marks.getSupportMarkById.mockResolvedValue(MARK);
  marks.createSupportMark.mockResolvedValue(MARK);
  marks.createSupportMarkWithAutomationRules.mockResolvedValue(MARK);
  marks.createSupportMarkIdempotent.mockResolvedValue({ mark: MARK, replayed: false });
  marks.updateSupportMark.mockResolvedValue(MARK);
  marks.getDefaultSupportMark.mockResolvedValue(MARK);
  marks.replaceAndArchiveSupportMark.mockResolvedValue(0);
  marks.archiveSupportMarkWithReplacement.mockResolvedValue({
    archived: true,
    markId: 'm-2',
    replacementMarkId: 'm-1',
    replacedFriendCount: 5,
    version: 2,
  });
  marks.setFriendSupportMark.mockResolvedValue(true);
  marks.setFriendSupportMarkBulk.mockResolvedValue(2);
  marks.reorderSupportMarks.mockResolvedValue(undefined);
  supportMarkAutomation.listSupportMarkAutomationRules.mockResolvedValue([]);
  supportMarkAutomation.listSupportMarkAutomationRulesForAccount.mockResolvedValue([]);
  supportMarkAutomation.createSupportMarkAutomationRule.mockResolvedValue({
    id: 'rule-1', name: '担当者が決まったら対応中へ', markId: 'm-1', event: 'staff_assigned',
    condition: null, priority: 100, manualProtectionMinutes: 60, isActive: true,
    version: 1, updatedAt: '2026-09-04T09:00:00+09:00',
  });
  supportMarkAutomation.createSupportMarkAutomationRuleIdempotent.mockResolvedValue({
    rule: {
      id: 'rule-1', name: '担当者が決まったら対応中へ', markId: 'm-1', event: 'staff_assigned',
      condition: null, priority: 100, manualProtectionMinutes: 60, isActive: true,
      version: 1, updatedAt: '2026-09-04T09:00:00+09:00',
    },
    replayed: false,
  });
  supportMarkAutomation.updateSupportMarkAutomationRule.mockResolvedValue({
    id: 'rule-1', version: 2,
  });
  supportMarkAutomation.archiveSupportMarkAutomationRule.mockResolvedValue('archived');
  searches.getSavedSearches.mockResolvedValue([SEARCH]);
  searches.getSavedSearchById.mockResolvedValue(SEARCH);
  searches.createSavedSearch.mockResolvedValue(SEARCH);
  searches.updateSavedSearch.mockResolvedValue(SEARCH);
  searches.updateSavedSearchWithRevision.mockResolvedValue({ status: 'updated', search: SEARCH });
  searches.deleteSavedSearch.mockResolvedValue(true);
  searches.countSavedSearches.mockResolvedValue(0);
  searches.getSavedSearchReferences.mockResolvedValue([]);
  searches.getSavedSearchUsageCounts.mockResolvedValue(new Map([['s-1', 4]]));
  searches.getSavedSearchReferenceUsageCounts.mockResolvedValue(new Map());
  searches.reorderSavedSearches.mockResolvedValue(undefined);
  savedSearchInsights.getSavedSearchMatchInsights.mockResolvedValue(new Map([
    ['s-1', { matchCount: 7, matchCountError: null }],
  ]));
  savedSearchInsights.getSavedSearchMatchPreview.mockResolvedValue({
    total: 7,
    byChannel: { line: 6, mail: 1 },
    calculatedAt: '2026-09-07T04:00:00.000+09:00',
    error: null,
  });
  segmentQuery.buildSegmentWhere.mockReturnValue({ sql: '1 = 1', bindings: [] });
  accountAccess.getVisibleLineAccountScope.mockResolvedValue({
    accounts: [{ id: 'account-1' }],
    ids: ['account-1'],
    allowedAccountIds: ['account-1'],
    canSeeUnassigned: false,
  });
  folders.getFolders.mockResolvedValue([FOLDER]);
  folders.getFolderById.mockResolvedValue(FOLDER);
  folders.createFolder.mockResolvedValue(FOLDER);
  folders.updateFolder.mockResolvedValue(FOLDER);
  folders.getWebinarFolderCounts.mockResolvedValue({ 'fo-webinar': 2 });
});

describe('対応マーク', () => {
  it('LINE公式アカウント未選択なら一覧を返さない', async () => {
    const res = await req('/api/support-marks', 'GET');
    expect(res.status).toBe(400);
    expect(marks.getSupportMarksWithUsage).not.toHaveBeenCalled();
  });

  it('見えないLINE公式アカウントは404にする', async () => {
    const res = await req('/api/support-marks?lineAccountId=account-other', 'GET');
    expect(res.status).toBe(404);
    expect(marks.getSupportMarksWithUsage).not.toHaveBeenCalled();
  });

  it('所属テナントを確認できない利用者には返さない', async () => {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.set('staff', {
        id: 'u-no-tenant',
        name: '所属不明',
        role: 'staff',
        readOnly: false,
        tenantId: null,
      });
      return next();
    });
    app.route('/', friendAttributes);
  app.onError(unhandledWorkerError);
    const res = await app.fetch(
      new Request('https://example.com/api/support-marks?lineAccountId=account-1'),
      env,
    );
    expect(res.status).toBe(403);
    expect(accountAccess.getVisibleLineAccountScope).not.toHaveBeenCalled();
    expect(marks.getSupportMarksWithUsage).not.toHaveBeenCalled();
  });

  it('一覧に付いている人数が入る', async () => {
    const res = await req('/api/support-marks?lineAccountId=account-1', 'GET');
    const body = (await res.json()) as { data: Array<{ friendCount: number; usedIn: { broadcasts: number; savedSearches: number } }> };
    expect(body.data[0].friendCount).toBe(7);
    expect(body.data[0].usedIn).toMatchObject({ broadcasts: 2, savedSearches: 3 });
    expect(marks.getSupportMarksWithUsage).toHaveBeenCalledWith(env.DB, {
      tenantId: 'tenant-1',
      lineAccountId: 'account-1',
    }, false);
  });

  it('一覧に自動変更・表示先・版を実データから返す', async () => {
    supportMarkAutomation.listSupportMarkAutomationRulesForAccount.mockResolvedValue([{
      id: 'rule-1', name: '担当割当', markId: 'm-1', event: 'staff_assigned',
      condition: null, priority: 100, manualProtectionMinutes: 60, isActive: true,
      version: 1, updatedAt: '2026-09-07',
    }]);
    const res = await req('/api/support-marks?lineAccountId=account-1', 'GET');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: [{
        id: 'm-1', version: 1,
        displayTargets: ['inbox', 'friend_list', 'friend_detail'],
        automationRules: [{ id: 'rule-1', event: 'staff_assigned' }],
      }],
    });
  });

  it('マークと自動変更ルールを一度の複合作成へ渡す', async () => {
    const automationRules = [{
      name: '期限超過で要確認', event: 'response_overdue', condition: null,
      priority: 100, manualProtectionMinutes: 60, isActive: true,
    }];
    const res = await req(
      '/api/support-marks?lineAccountId=account-1',
      'POST',
      { name: '要確認', color: '#EF4B55', displayOrder: 2, automationRules },
      'owner',
      { 'Idempotency-Key': 'create-request-1' },
    );
    expect(res.status).toBe(201);
    expect(marks.createSupportMarkIdempotent).toHaveBeenCalledWith(
      env.DB,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      expect.objectContaining({ name: '要確認', color: '#EF4B55', displayOrder: 2 }),
      'u-1',
      automationRules,
      'create-request-1',
    );
  });

  it('R512: 要求キーなしの作成は実行しない', async () => {
    const res = await req('/api/support-marks?lineAccountId=account-1', 'POST', {
      name: '要確認',
    });
    expect(res.status).toBe(400);
    expect(marks.createSupportMarkIdempotent).not.toHaveBeenCalled();
  });

  it('R512: 同じ要求キーの再送は保存済みを200で返す', async () => {
    marks.createSupportMarkIdempotent.mockResolvedValue({ mark: MARK, replayed: true });
    const res = await req(
      '/api/support-marks?lineAccountId=account-1',
      'POST',
      { name: '要確認' },
      'owner',
      { 'Idempotency-Key': 'create-request-1' },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { id: 'm-1' } });
  });

  it('R512: 同じ要求キーに異なる内容は409で止める', async () => {
    marks.createSupportMarkIdempotent.mockRejectedValue(
      new marks.SupportMarkCreateError('idempotency_conflict', '同じ要求キーに異なる内容が指定されました'),
    );
    const res = await req(
      '/api/support-marks?lineAccountId=account-1',
      'POST',
      { name: '別の名前' },
      'owner',
      { 'Idempotency-Key': 'create-request-1' },
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'idempotency_conflict' });
  });

  it('R513: 読んだ版を送り、合えば保存する', async () => {
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'PATCH', {
      name: '新しい名前', expectedVersion: 1,
    });
    expect(res.status).toBe(200);
    expect(marks.updateSupportMark).toHaveBeenCalledWith(
      env.DB,
      'm-2',
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      expect.objectContaining({ name: '新しい名前', expectedVersion: 1 }),
    );
  });

  it('R513: 古い版の保存は409で止めて最新を返す', async () => {
    marks.updateSupportMark.mockResolvedValue('conflict');
    marks.getSupportMarkById.mockResolvedValue({ ...MARK, id: 'm-2', name: 'Bの名前', version: 2 });
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'PATCH', {
      name: 'Aの名前', expectedVersion: 1,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'SUPPORT_MARK_VERSION_CONFLICT',
      data: { latest: { id: 'm-2', name: 'Bの名前', version: 2 } },
    });
    expect(marks.updateSupportMark).toHaveBeenCalledWith(
      env.DB,
      'm-2',
      expect.anything(),
      expect.objectContaining({ expectedVersion: 1 }),
    );
  });

  it('R513: 版の形が違えば400で止める', async () => {
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'PATCH', {
      name: '新しい名前', expectedVersion: 0,
    });
    expect(res.status).toBe(400);
    expect(marks.updateSupportMark).not.toHaveBeenCalled();
  });

  it('スタッフは複合作成できない', async () => {
    const res = await req(
      '/api/support-marks?lineAccountId=account-1',
      'POST',
      { name: '要確認' },
      'staff',
    );
    expect(res.status).toBe(403);
    expect(marks.createSupportMarkWithAutomationRules).not.toHaveBeenCalled();
  });

  it('保管前に置換人数・使用先・確認版を返す', async () => {
    const res = await req('/api/support-marks/m-2/archive-impact?lineAccountId=account-1', 'GET');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: {
        friendCount: 5,
        canArchive: true,
        impactRevision: 'm-2:1:5:0:0:0:0:0',
        expectedVersion: 1,
      },
    });
  });

  it('確認版と冪等キーを指定して置換・保管する', async () => {
    const res = await req(
      '/api/support-marks/m-2/archive?lineAccountId=account-1',
      'POST',
      { replacementMarkId: 'm-1', expectedVersion: 1, impactRevision: 'impact-1' },
      'owner',
      { 'Idempotency-Key': 'archive-request-1' },
    );
    expect(res.status).toBe(200);
    expect(marks.archiveSupportMarkWithReplacement).toHaveBeenCalledWith(
      env.DB,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      {
        markId: 'm-2', replacementMarkId: 'm-1', expectedVersion: 1,
        impactRevision: 'impact-1', idempotencyKey: 'archive-request-1', actorId: 'u-1',
      },
    );
  });

  it('冪等キーなしの保管は実行しない', async () => {
    const res = await req('/api/support-marks/m-2/archive?lineAccountId=account-1', 'POST', {
      replacementMarkId: 'm-1', expectedVersion: 1, impactRevision: 'impact-1',
    });
    expect(res.status).toBe(400);
    expect(marks.archiveSupportMarkWithReplacement).not.toHaveBeenCalled();
  });

  it('色の形が違えば弾く', async () => {
    const res = await req('/api/support-marks?lineAccountId=account-1', 'POST', { name: 'x', color: 'red' });
    expect(res.status).toBe(400);
    expect(marks.createSupportMark).not.toHaveBeenCalled();
  });

  it('既定を外す操作は止める', async () => {
    // 既定が1つも無いと、新しい友だちに何も付かない。
    const res = await req('/api/support-marks/m-1?lineAccountId=account-1', 'PATCH', { isDefault: false });
    expect(res.status).toBe(409);
    expect(marks.updateSupportMark).not.toHaveBeenCalled();
  });

  it('別のマークを既定にするのは通る', async () => {
    marks.getSupportMarkById.mockResolvedValue({ ...MARK, id: 'm-2', is_default: 0 });
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'PATCH', { isDefault: true });
    expect(res.status).toBe(200);
  });

  it('既定のマークは削除できない', async () => {
    const res = await req('/api/support-marks/m-1?lineAccountId=account-1', 'DELETE');
    expect(res.status).toBe(409);
    expect(marks.replaceAndArchiveSupportMark).not.toHaveBeenCalled();
  });

  it('設定参照があれば友だちと使用先の影響を返して止める', async () => {
    marks.getSupportMarkById.mockResolvedValue({ ...MARK, id: 'm-2', is_default: 0 });
    marks.getSupportMarksWithUsage.mockResolvedValue([{
      ...MARK,
      id: 'm-2',
      is_default: 0,
      friend_count: 5,
      broadcasts: 2,
      scenarios: 1,
      auto_replies: 0,
      saved_searches: 3,
      automations: 1,
    }]);
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'DELETE', {});
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      friendCount: number;
      usedIn: { broadcasts: number; savedSearches: number };
      replacementMark: { id: string; name: string };
    };
    expect(body.friendCount).toBe(5);
    expect(body.usedIn).toMatchObject({ broadcasts: 2, savedSearches: 3 });
    expect(body).toMatchObject({ code: 'REFERENCED' });
    expect(marks.replaceAndArchiveSupportMark).not.toHaveBeenCalled();
  });

  it('使用先が無くても置換先を明示しなければ保管しない', async () => {
    marks.getSupportMarkById.mockResolvedValue({ ...MARK, id: 'm-2', is_default: 0 });
    marks.getSupportMarksWithUsage.mockResolvedValue([{
      ...MARK,
      id: 'm-2',
      is_default: 0,
      friend_count: 0,
      broadcasts: 0,
      scenarios: 0,
      auto_replies: 0,
      saved_searches: 0,
      automations: 0,
    }]);
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'DELETE', {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'REPLACEMENT_REQUIRED' });
    expect(marks.replaceAndArchiveSupportMark).not.toHaveBeenCalled();
  });

  it('確認した影響が同じなら友だちを置換してマークを保管する', async () => {
    marks.getSupportMarkById.mockResolvedValue({ ...MARK, id: 'm-2', is_default: 0 });
    marks.getSupportMarksWithUsage.mockResolvedValue([{
      ...MARK,
      id: 'm-2',
      is_default: 0,
      friend_count: 5,
      broadcasts: 0,
      scenarios: 0,
      auto_replies: 0,
      saved_searches: 0,
      automations: 0,
    }]);
    marks.replaceAndArchiveSupportMark.mockResolvedValue(5);
    const expectedImpact = {
      friendCount: 5,
      usedIn: { broadcasts: 0, scenarios: 0, autoReplies: 0, savedSearches: 0, automations: 0 },
    };
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'DELETE', {
      replacementMarkId: 'm-1',
      expectedImpact,
    });
    expect(res.status).toBe(200);
    expect(marks.replaceAndArchiveSupportMark).toHaveBeenCalledWith(
      env.DB,
      'm-2',
      'm-1',
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      'u-1',
    );
    expect(await res.json()).toMatchObject({
      data: {
        archived: true,
        replacedFriendCount: 5,
        replacementMark: { id: 'm-1' },
      },
    });
  });

  it('確認後に影響が変われば保管せず読み直させる', async () => {
    marks.getSupportMarkById.mockResolvedValue({ ...MARK, id: 'm-2', is_default: 0 });
    marks.getSupportMarksWithUsage.mockResolvedValue([{
      ...MARK,
      id: 'm-2',
      is_default: 0,
      friend_count: 1,
      broadcasts: 0,
      scenarios: 0,
      auto_replies: 0,
      saved_searches: 0,
      automations: 0,
    }]);
    const res = await req('/api/support-marks/m-2?lineAccountId=account-1', 'DELETE', {
      replacementMarkId: 'm-1',
      expectedImpact: {
        friendCount: 0,
        usedIn: { broadcasts: 0, scenarios: 0, autoReplies: 0, savedSearches: 0, automations: 0 },
      },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'IMPACT_CHANGED', friendCount: 1 });
    expect(marks.replaceAndArchiveSupportMark).not.toHaveBeenCalled();
  });

  it('使用先がある共有マークは編集せず止める', async () => {
    marks.getSupportMarkById.mockResolvedValue({ ...MARK, id: 'm-shared', is_default: 0, is_inherited: 1 });
    marks.getSupportMarksWithUsage.mockResolvedValue([{
      ...MARK,
      id: 'm-shared',
      is_default: 0,
      is_inherited: 1,
      friend_count: 2,
      broadcasts: 1,
      scenarios: 0,
      auto_replies: 0,
      saved_searches: 0,
      automations: 0,
    }]);
    const res = await req('/api/support-marks/m-shared?lineAccountId=account-1', 'PATCH', {
      name: '店舗専用',
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'INHERITED_MARK_IN_USE' });
    expect(marks.updateSupportMark).not.toHaveBeenCalled();
  });

  it('無いマークは付けられない', async () => {
    marks.getSupportMarkById.mockResolvedValue(null);
    const res = await req('/api/friends/f-1/support-mark?lineAccountId=account-1', 'PATCH', { markId: 'ghost' });
    expect(res.status).toBe(400);
    expect(marks.setFriendSupportMark).not.toHaveBeenCalled();
  });

  it('null は未設定に戻す（存在確認をしない）', async () => {
    await req('/api/friends/f-1/support-mark?lineAccountId=account-1', 'PATCH', { markId: null });
    expect(marks.setFriendSupportMark).toHaveBeenCalledWith(
      env.DB,
      'f-1',
      null,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      'u-1',
    );
  });

  it('スタッフでもマークは変えられる', async () => {
    // 対応の状態は現場が付けるもの。管理者しか触れないと運用が回らない。
    const res = await req('/api/friends/f-1/support-mark?lineAccountId=account-1', 'PATCH', { markId: 'm-1' }, 'staff');
    expect(res.status).toBe(200);
  });

  it('一括は1000人まで', async () => {
    const res = await req('/api/friends/support-mark/bulk?lineAccountId=account-1', 'POST', {
      friendIds: Array.from({ length: 1001 }, (_, i) => `f-${i}`),
      markId: 'm-1',
    });
    expect(res.status).toBe(422);
  });

  it('自動変更ルールは選択中のアカウントとマークだけを一覧する', async () => {
    const res = await req('/api/support-marks/m-1/automation-rules?lineAccountId=account-1', 'GET');
    expect(res.status).toBe(200);
    expect(supportMarkAutomation.listSupportMarkAutomationRules).toHaveBeenCalledWith(
      env.DB,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      'm-1',
    );
  });

  it('自動変更ルールを選択中のマークへ作成する', async () => {
    const input = {
      name: '担当者が決まったら対応中へ', event: 'staff_assigned', condition: null,
      priority: 100, manualProtectionMinutes: 60, isActive: true,
    };
    const res = await req(
      '/api/support-marks/m-1/automation-rules?lineAccountId=account-1',
      'POST',
      input,
      'owner',
      { 'Idempotency-Key': 'test-key-1' },
    );
    expect(res.status).toBe(201);
    expect(supportMarkAutomation.createSupportMarkAutomationRuleIdempotent).toHaveBeenCalledWith(
      env.DB,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      'm-1',
      'u-1',
      input,
      'test-key-1',
    );
  });

  it('自動変更ルールの作成は要求キーが無いと作らない', async () => {
    const res = await req(
      '/api/support-marks/m-1/automation-rules?lineAccountId=account-1',
      'POST',
      {
        name: '受信で未対応へ', event: 'message_received', condition: null,
        priority: 10, manualProtectionMinutes: 0, isActive: true,
      },
    );
    expect(res.status).toBe(400);
    expect(supportMarkAutomation.createSupportMarkAutomationRuleIdempotent).not.toHaveBeenCalled();
  });

  it('版競合を成功扱いにせず409で読み直しを促す', async () => {
    supportMarkAutomation.updateSupportMarkAutomationRule.mockResolvedValue('conflict');
    const res = await req('/api/support-mark-rules/rule-1?lineAccountId=account-1', 'PATCH', {
      name: '担当者が決まったら対応中へ', event: 'staff_assigned', condition: null,
      priority: 100, manualProtectionMinutes: 60, isActive: true, expectedVersion: 1,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'SUPPORT_MARK_RULE_VERSION_CONFLICT' });
  });

  it('読み込んだ版を指定して自動変更ルールを更新する', async () => {
    const input = {
      name: '担当者が決まったら対応中へ', event: 'staff_assigned', condition: null,
      priority: 100, manualProtectionMinutes: 60, isActive: true,
    };

    const res = await req('/api/support-mark-rules/rule-1?lineAccountId=account-1', 'PATCH', {
      ...input,
      expectedVersion: 1,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, data: { id: 'rule-1', version: 2 } });
    expect(supportMarkAutomation.updateSupportMarkAutomationRule).toHaveBeenCalledWith(
      env.DB,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      'rule-1',
      'u-1',
      1,
      input,
    );
  });

  it('スタッフは自動変更ルールを作れない', async () => {
    const res = await req('/api/support-marks/m-1/automation-rules?lineAccountId=account-1', 'POST', {
      name: '受信で未対応へ', event: 'message_received', condition: null,
      priority: 10, manualProtectionMinutes: 0, isActive: true,
    }, 'staff');
    expect(res.status).toBe(403);
    expect(supportMarkAutomation.createSupportMarkAutomationRuleIdempotent).not.toHaveBeenCalled();
  });

  it('保管は読み込んだ版を必須にし、競合を409で返す', async () => {
    const missingVersion = await req(
      '/api/support-mark-rules/rule-1?lineAccountId=account-1',
      'DELETE',
    );
    expect(missingVersion.status).toBe(400);
    expect(supportMarkAutomation.archiveSupportMarkAutomationRule).not.toHaveBeenCalled();

    supportMarkAutomation.archiveSupportMarkAutomationRule.mockResolvedValueOnce('conflict');
    const conflict = await req(
      '/api/support-mark-rules/rule-1?lineAccountId=account-1',
      'DELETE',
      { expectedVersion: 2 },
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'SUPPORT_MARK_RULE_VERSION_CONFLICT' });
    expect(supportMarkAutomation.archiveSupportMarkAutomationRule).toHaveBeenCalledWith(
      env.DB,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      'rule-1',
      2,
    );
  });

  it('読み込んだ版を指定して自動変更ルールを停止する', async () => {
    const res = await req(
      '/api/support-mark-rules/rule-1?lineAccountId=account-1',
      'DELETE',
      { expectedVersion: 2 },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: null });
    expect(supportMarkAutomation.archiveSupportMarkAutomationRule).toHaveBeenCalledWith(
      env.DB,
      { tenantId: 'tenant-1', lineAccountId: 'account-1' },
      'rule-1',
      2,
    );
  });
});

describe('保存した検索', () => {
  it('50件を超えたら422', async () => {
    searches.countSavedSearches.mockResolvedValue(50);
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'POST', {
      name: 'x',
      conditions: { all: [{ kind: 'tag', op: 'has' }] },
    });
    expect(res.status).toBe(422);
    expect(searches.createSavedSearch).not.toHaveBeenCalled();
  });

  it('上限は条件の検証より先に見る', async () => {
    // 条件を通してから弾くと、書いた条件が無駄になる。
    searches.countSavedSearches.mockResolvedValue(50);
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'POST', { name: 'x', conditions: {} });
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('50');
  });

  it('条件が空なら422', async () => {
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'POST', { name: 'x', conditions: {} });
    expect(res.status).toBe(422);
  });

  it('配信対象条件は専用形式で保存し、同じ条件評価器を通す', async () => {
    const conditions = {
      version: 1,
      condition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-1' }] },
    };
    searches.createSavedSearch.mockResolvedValueOnce({
      ...SEARCH,
      condition_format: 'segment_v1',
      conditions_json: JSON.stringify(conditions),
    });
    const res = await req('/api/saved-searches?format=segment_v1&lineAccountId=account-1', 'POST', {
      name: 'VIP向け',
      conditions,
    });
    expect(res.status).toBe(201);
    expect(segmentQuery.buildSegmentWhere).toHaveBeenCalledWith(conditions.condition);
    expect(searches.countSavedSearches).toHaveBeenCalledWith(env.DB, expect.objectContaining({
      scope: 'friends',
      conditionFormat: 'segment_v1',
    }));
    expect(searches.createSavedSearch).toHaveBeenCalledWith(env.DB, expect.objectContaining({
      name: 'VIP向け',
      scope: 'friends',
      conditionFormat: 'segment_v1',
      conditions,
    }));
  });

  it('実送信の評価器が読めない配信対象条件は保存しない', async () => {
    segmentQuery.buildSegmentWhere.mockImplementationOnce(() => { throw new Error('bad rule'); });
    const res = await req('/api/saved-searches?format=segment_v1&lineAccountId=account-1', 'POST', {
      name: '壊れた条件',
      conditions: {
        version: 1,
        condition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-1' }] },
      },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: '保存した対象条件を確認してください' });
    expect(searches.createSavedSearch).not.toHaveBeenCalled();
  });

  it('配信対象条件の一覧では旧検索の集計器を使わない', async () => {
    searches.getSavedSearches.mockResolvedValueOnce([{ ...SEARCH, condition_format: 'segment_v1' }]);
    const res = await req('/api/saved-searches?format=segment_v1&lineAccountId=account-1', 'GET');
    expect(res.status).toBe(200);
    expect(searches.getSavedSearches).toHaveBeenCalledWith(
      env.DB,
      'friends',
      expect.objectContaining({ lineAccountId: 'account-1' }),
      'segment_v1',
    );
    expect(savedSearchInsights.getSavedSearchMatchInsights).not.toHaveBeenCalled();
  });

  it('旧検索の口から配信対象条件を更新できない', async () => {
    searches.getSavedSearchById.mockResolvedValueOnce({ ...SEARCH, condition_format: 'segment_v1' });
    const res = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'PATCH', {
      name: '別の名前',
    });
    expect(res.status).toBe(404);
    expect(searches.updateSavedSearchWithRevision).not.toHaveBeenCalled();
  });

  it('別機能の scope は汎用APIで扱わない', async () => {
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'POST', {
      name: 'x',
      scope: 'planets',
      conditions: { all: [{ kind: 'tag', op: 'has' }] },
    });
    expect(res.status).toBe(400);
    expect(searches.createSavedSearch).not.toHaveBeenCalled();
  });

  it('条件はJSONを解いて返す', async () => {
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'GET');
    const body = (await res.json()) as {
      data: Array<{
        conditions: { all: unknown[] };
        matchCount: number | null;
        usedIn: unknown[];
        canDelete: boolean;
      }>;
    };
    expect(body.data[0].conditions.all).toHaveLength(1);
    expect(body.data[0]).toMatchObject({
      matchCount: 7,
      usedIn: [],
      canDelete: true,
      revision: 1,
      callCountThisMonth: 4,
    });
  });

  it('一覧に集計・ページ位置・同じitemsを追加し、既存data配列も維持する', async () => {
    const res = await req(
      '/api/saved-searches?lineAccountId=account-1&owner=me&limit=10&cursor=0',
      'GET',
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      data: [{ id: 's-1', callCountThisMonth: 4 }],
      items: [{ id: 's-1', revision: 1 }],
      summary: {
        total: 1,
        usedInBroadcasts: 0,
        zeroMatches: 0,
        callsThisMonth: 4,
      },
      pagination: { total: 1, limit: 10, cursor: '0', nextCursor: null },
    });
  });

  it('owner=me の集計へ他人の共有検索を混ぜない', async () => {
    searches.getSavedSearches.mockResolvedValueOnce([
      SEARCH,
      { ...SEARCH, id: 's-2', created_by: 'u-2', is_shared: 1 },
    ]);
    savedSearchInsights.getSavedSearchMatchInsights.mockResolvedValueOnce(new Map([
      ['s-1', { matchCount: 7, matchCountError: null }],
      ['s-2', { matchCount: 0, matchCountError: null }],
    ]));
    searches.getSavedSearchUsageCounts.mockResolvedValueOnce(new Map([
      ['s-1', 4],
      ['s-2', 9],
    ]));
    const res = await req(
      '/api/saved-searches?lineAccountId=account-1&owner=me',
      'GET',
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: [{ id: 's-1' }],
      summary: { total: 1, zeroMatches: 0, callsThisMonth: 4 },
      pagination: { total: 1 },
    });
  });

  it('保存した検索が無い状態を0件の集計と空配列で返す', async () => {
    searches.getSavedSearches.mockResolvedValueOnce([]);
    savedSearchInsights.getSavedSearchMatchInsights.mockResolvedValueOnce(new Map());
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'GET');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: [],
      items: [],
      summary: { total: 0, usedInBroadcasts: 0, zeroMatches: 0, callsThisMonth: 0 },
      pagination: { total: 0, nextCursor: null },
    });
  });

  it('一覧の取得失敗を成功の空配列へ潰さない', async () => {
    searches.getSavedSearches.mockRejectedValueOnce(new Error('D1 unavailable'));
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'GET');
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ success: false });
  });

  it('詳細に条件・所有者・版・人数内訳・使用先を返す', async () => {
    searches.getSavedSearchReferences.mockResolvedValueOnce([{
      saved_search_id: 's-1',
      line_account_id: 'account-1',
      reference_kind: 'broadcast',
      reference_id: 'broadcast-1',
      reference_name: 'VIP未契約案内',
      reference_mode: 'live',
      revision: 1,
      last_used_at: '2026-09-07T01:00:00.000+09:00',
      created_at: '2026-09-01T01:00:00.000+09:00',
    }]);
    searches.getSavedSearchReferenceUsageCounts.mockResolvedValueOnce(new Map([
      ['s-1:broadcast:broadcast-1', 3],
    ]));
    const res = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'GET');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      data: {
        id: 's-1',
        revision: 1,
        owner: { id: 'u-1', isCurrentUser: true },
        accountScope: { type: 'line_account', id: 'account-1' },
        match: {
          total: 7,
          byChannel: { line: 6, mail: 1 },
          error: null,
        },
        usedIn: [{
          kind: 'broadcast',
          name: 'VIP未契約案内',
          mode: 'live',
          revision: 1,
          callCountThisMonth: 3,
        }],
      },
    });
  });

  it('スタッフへ他人の個人検索の詳細を漏らさない', async () => {
    searches.getSavedSearchById.mockResolvedValueOnce({
      ...SEARCH,
      created_by: 'u-2',
      is_shared: 0,
    });
    const res = await req(
      '/api/saved-searches/s-1?lineAccountId=account-1',
      'GET',
      undefined,
      'staff',
    );
    expect(res.status).toBe(404);
    expect(savedSearchInsights.getSavedSearchMatchPreview).not.toHaveBeenCalled();
  });

  it('未保存の条件も同じ評価器で事前確認する', async () => {
    const conditions = { all: [{ kind: 'tag', op: 'has', value: 'tag-vip' }] };
    const res = await req('/api/saved-searches/preview', 'POST', {
      lineAccountId: 'account-1',
      conditions,
    });
    expect(res.status).toBe(200);
    expect(savedSearchInsights.getSavedSearchMatchPreview).toHaveBeenCalledWith(
      env.DB,
      conditions,
      'account-1',
    );
    expect(await res.json()).toMatchObject({
      data: {
        savedSearchId: null,
        revision: 0,
        match: { total: 7, byChannel: { line: 6, mail: 1 } },
        usedIn: [],
      },
    });
  });

  it('古い版で詳細を事前確認したら409と現在版を返す', async () => {
    searches.getSavedSearchById.mockResolvedValueOnce({ ...SEARCH, revision: 3 });
    const res = await req('/api/saved-searches/preview', 'POST', {
      lineAccountId: 'account-1',
      savedSearchId: 's-1',
      revision: 2,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'SAVED_SEARCH_REVISION_CONFLICT',
      data: { currentRevision: 3 },
    });
  });

  it('別担当が先に更新した場合は後勝ちにせず409にする', async () => {
    searches.updateSavedSearchWithRevision.mockResolvedValueOnce({
      status: 'conflict',
      current: { ...SEARCH, revision: 2 },
    });
    const res = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'PATCH', {
      name: '古い画面からの変更',
      expectedRevision: 1,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'SAVED_SEARCH_REVISION_CONFLICT',
      data: { currentRevision: 2, usedIn: [] },
    });
  });

  it('使用先と該当人数を同じ一覧APIで返す', async () => {
    searches.getSavedSearchReferences.mockResolvedValue([{
      saved_search_id: 's-1',
      line_account_id: 'account-1',
      reference_kind: 'broadcast',
      reference_id: 'broadcast-1',
      reference_name: '月末のご案内',
      reference_mode: 'live',
      last_used_at: '2026-08-28T10:00:00.000',
      created_at: '2026-08-28T09:00:00.000',
    }]);
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'GET');
    const body = (await res.json()) as {
      data: Array<{ usedIn: Array<{ name: string; mode: string }>; canDelete: boolean }>;
    };
    expect(body.data[0]).toMatchObject({
      usedIn: [{ name: '月末のご案内', mode: 'live' }],
      canDelete: false,
    });
    expect(searches.getSavedSearchReferences).toHaveBeenCalledWith(env.DB, ['s-1'], 'account-1');
  });

  it('スタッフ一覧は同じアカウントの共有・本人と本人の旧検索だけを返す', async () => {
    searches.getSavedSearches.mockResolvedValue([
      SEARCH,
      { ...SEARCH, id: 'own', created_by: 'u-1', is_shared: 0 },
      { ...SEARCH, id: 'private', created_by: 'u-2', is_shared: 0 },
      { ...SEARCH, id: 'other-account', line_account_id: 'account-2' },
      { ...SEARCH, id: 'other-scope', scope: 'chats' },
      { ...SEARCH, id: 'legacy-own', line_account_id: null, created_by: 'u-1', is_shared: 0 },
      { ...SEARCH, id: 'legacy-other', line_account_id: null, created_by: 'u-2', is_shared: 1 },
    ]);
    const res = await req('/api/saved-searches?lineAccountId=account-1', 'GET', undefined, 'staff');
    const body = (await res.json()) as { data: Array<{ id: string }> };
    expect(body.data.map((item) => item.id)).toEqual(['s-1', 'own', 'legacy-own']);
  });

  it('選択中のLINEアカウントが無ければ一覧を返さない', async () => {
    const res = await req('/api/saved-searches', 'GET');
    expect(res.status).toBe(400);
    expect(searches.getSavedSearches).not.toHaveBeenCalled();
  });

  it('他人の個人検索をスタッフが更新・削除できない', async () => {
    searches.getSavedSearchById.mockResolvedValue({ ...SEARCH, created_by: 'u-2', is_shared: 0 });
    const patchRes = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'PATCH', { name: '盗用' }, 'staff');
    const deleteRes = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'DELETE', undefined, 'staff');
    expect(patchRes.status).toBe(404);
    expect(deleteRes.status).toBe(404);
    expect(searches.updateSavedSearchWithRevision).not.toHaveBeenCalled();
    expect(searches.deleteSavedSearch).not.toHaveBeenCalled();
  });

  it('管理者は同じアカウントの個人検索を更新できる', async () => {
    searches.getSavedSearchById.mockResolvedValue({ ...SEARCH, created_by: 'u-2', is_shared: 0 });
    const res = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'PATCH', { name: '管理名' }, 'admin');
    expect(res.status).toBe(200);
    expect(searches.updateSavedSearchWithRevision).toHaveBeenCalledWith(
      env.DB,
      's-1',
      expect.objectContaining({ lineAccountId: 'account-1', canManageAll: true }),
      1,
      expect.objectContaining({ name: '管理名' }),
    );
  });

  it('担当外アカウントは存在を漏らさず404にする', async () => {
    const res = await req('/api/saved-searches?lineAccountId=account-2', 'GET', undefined, 'staff');
    expect(res.status).toBe(404);
    expect(searches.getSavedSearches).not.toHaveBeenCalled();
  });

  it('別scopeや別アカウントのIDは管理者でも更新できない', async () => {
    searches.getSavedSearchById.mockResolvedValue({ ...SEARCH, scope: 'chats' });
    const wrongScope = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'PATCH', { name: 'x' }, 'admin');
    searches.getSavedSearchById.mockResolvedValue({ ...SEARCH, line_account_id: 'account-2' });
    const wrongAccount = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'DELETE', undefined, 'admin');
    expect(wrongScope.status).toBe(404);
    expect(wrongAccount.status).toBe(404);
    expect(searches.updateSavedSearchWithRevision).not.toHaveBeenCalled();
    expect(searches.deleteSavedSearch).not.toHaveBeenCalled();
  });

  it('使用中の検索はAPIを直接呼んでも削除できない', async () => {
    searches.getSavedSearchReferences.mockResolvedValue([{
      saved_search_id: 's-1',
      line_account_id: 'account-1',
      reference_kind: 'automation',
      reference_id: 'automation-1',
      reference_name: '休眠顧客フォロー',
      reference_mode: 'live',
      last_used_at: null,
      created_at: '2026-08-28T09:00:00.000',
    }]);
    const res = await req('/api/saved-searches/s-1?lineAccountId=account-1', 'DELETE');
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      success: false,
      data: { usedIn: [{ name: '休眠顧客フォロー', mode: 'live' }] },
    });
    expect(searches.deleteSavedSearch).not.toHaveBeenCalled();
  });
});

describe('フォルダ', () => {
  it('知らない種類は弾く', async () => {
    const res = await req('/api/folders', 'POST', { kind: 'planets', name: 'x' });
    expect(res.status).toBe(400);
  });

  it('2段までしか作れない', async () => {
    // 深くすると画面が組み立てられなくなる。
    folders.getFolderById.mockResolvedValue({ ...FOLDER, account_id: 'account-1', parent_id: 'fo-0' });
    const res = await req('/api/folders', 'POST', {
      kind: 'template',
      name: '孫',
      parentId: 'fo-1',
      accountId: 'account-1',
    });
    expect(res.status).toBe(422);
  });

  it('別の種類のフォルダには入れられない', async () => {
    folders.getFolderById.mockResolvedValue({ ...FOLDER, kind: 'media' });
    const res = await req('/api/folders', 'POST', {
      kind: 'template',
      name: 'x',
      parentId: 'fo-1',
      accountId: 'account-1',
    });
    expect(res.status).toBe(422);
  });

  it('自分を自分の親にはできない', async () => {
    folders.getFolderById.mockResolvedValue({ ...FOLDER, account_id: 'account-1' });
    const res = await req('/api/folders/fo-1', 'PATCH', { parentId: 'fo-1' });
    expect(res.status).toBe(422);
  });

  it('種類で絞れる', async () => {
    await req('/api/folders?kind=template', 'GET');
    expect(folders.getFolders).toHaveBeenCalledWith(env.DB, 'template', undefined, expect.objectContaining({ allowedAccountIds: ['account-1'] }));
  });

  it('F-13 の新しい種類でも絞れる（件数は数えていない）', async () => {
    // 中身の folder_id 列が無い3種別。箱の一覧は返り、件数は省かれる。
    for (const kind of ['automation', 'common_action', 'webhook', 'conversion']) {
      folders.getFolders.mockResolvedValue([]);
      const res = await req(`/api/folders?kind=${kind}`, 'GET');
      expect(res.status).toBe(200);
      expect(folders.getFolders).toHaveBeenCalledWith(env.DB, kind, undefined, expect.objectContaining({ allowedAccountIds: ['account-1'] }));
    }
  });

  it('ウェビナーフォルダは閲覧可能なアカウント内の件数を返す', async () => {
    folders.getFolders.mockResolvedValue([{
      ...FOLDER, id: 'fo-webinar', kind: 'webinar', account_id: 'account-1',
    }]);

    const res = await req('/api/folders?kind=webinar&account_id=account-1', 'GET');

    expect(res.status).toBe(200);
    expect(folders.getFolders).toHaveBeenCalledWith(env.DB, 'webinar', 'account-1');
    expect(folders.getWebinarFolderCounts).toHaveBeenCalledWith(env.DB, {
      allowedAccountIds: ['account-1'],
      canSeeUnassigned: false,
      accountId: 'account-1',
    });
    expect(await res.json()).toMatchObject({
      data: [{ id: 'fo-webinar', accountId: 'account-1', count: 2 }],
    });
  });

  it('ウェビナーフォルダの作成・改名・削除を選択中アカウントへ固定する', async () => {
    const webinarFolder = {
      ...FOLDER, id: 'fo-webinar', kind: 'webinar', account_id: 'account-1', name: 'セミナー',
    };
    folders.createFolder.mockResolvedValue(webinarFolder);
    folders.getFolderById.mockResolvedValue(webinarFolder);
    folders.updateFolder.mockResolvedValue({ ...webinarFolder, name: '商品説明' });

    const created = await req('/api/folders', 'POST', {
      kind: 'webinar', accountId: 'account-1', name: 'セミナー',
    });
    const renamed = await req('/api/folders/fo-webinar', 'PATCH', {
      accountId: 'account-1', name: '商品説明',
    });
    folders.deleteFolder.mockResolvedValue(true);
    const deleted = await req('/api/folders/fo-webinar?account_id=account-1', 'DELETE');

    expect(created.status).toBe(201);
    expect(renamed.status).toBe(200);
    expect(deleted.status).toBe(200);
    expect(folders.createFolder).toHaveBeenCalledWith(env.DB, expect.objectContaining({
      kind: 'webinar', accountId: 'account-1', name: 'セミナー',
    }));
    expect(folders.updateFolder).toHaveBeenCalledWith(env.DB, 'fo-webinar', { name: '商品説明' });
    expect(folders.deleteFolder).toHaveBeenCalledWith(env.DB, 'fo-webinar', undefined);
  });

  it('別アカウントのウェビナーフォルダを更新・削除できない', async () => {
    folders.getFolderById.mockResolvedValue({
      ...FOLDER, id: 'fo-webinar', kind: 'webinar', account_id: 'account-other',
    });
    const renamed = await req('/api/folders/fo-webinar', 'PATCH', {
      accountId: 'account-1', name: '変更',
    });
    folders.deleteFolder.mockResolvedValue(true);
    const deleted = await req('/api/folders/fo-webinar?account_id=account-1', 'DELETE');

    expect(renamed.status).toBe(404);
    expect(deleted.status).toBe(404);
    expect(folders.updateFolder).not.toHaveBeenCalled();
    expect(folders.deleteFolder).not.toHaveBeenCalled();
  });

  it('ウェビナーフォルダ件数は見えないアカウントを404にする', async () => {
    const res = await req('/api/folders?kind=webinar&account_id=account-other', 'GET');
    expect(res.status).toBe(404);
    expect(folders.getWebinarFolderCounts).not.toHaveBeenCalled();
  });

  it('知らない種類での絞り込みは弾く', async () => {
    const res = await req('/api/folders?kind=planets', 'GET');
    expect(res.status).toBe(400);
  });
});

describe('並び替え（#1014 ATTR-02/03/04）', () => {
  it('対応マークの並び替えは1回の呼び出しで保存される', async () => {
    const res = await req('/api/support-marks/reorder?lineAccountId=account-1', 'PATCH', { ids: ['m-2', 'm-1'] });
    expect(res.status).toBe(200);
    expect(marks.reorderSupportMarks).toHaveBeenCalledTimes(1);
    expect(marks.reorderSupportMarks).toHaveBeenCalledWith(env.DB,
      expect.objectContaining({ tenantId: 'tenant-1', lineAccountId: 'account-1' }),
      ['m-2', 'm-1']);
  });

  it('対応マークの並び替えはidsが配列でなければ400', async () => {
    const res = await req('/api/support-marks/reorder?lineAccountId=account-1', 'PATCH', { ids: 'm-1' });
    expect(res.status).toBe(400);
    expect(marks.reorderSupportMarks).not.toHaveBeenCalled();
  });

  it('見えないアカウントの対応マークは並び替えられない', async () => {
    const res = await req('/api/support-marks/reorder?lineAccountId=account-other', 'PATCH', { ids: ['m-1', 'm-2'] });
    expect(res.status).toBe(404);
    expect(marks.reorderSupportMarks).not.toHaveBeenCalled();
  });

  it('staffは対応マークを並び替えられない', async () => {
    const res = await req('/api/support-marks/reorder?lineAccountId=account-1', 'PATCH', { ids: ['m-1', 'm-2'] }, 'staff');
    expect(res.status).toBe(403);
    expect(marks.reorderSupportMarks).not.toHaveBeenCalled();
  });

  it('保存した検索の並び替えは1回の呼び出しで保存される', async () => {
    const res = await req('/api/saved-searches/reorder?lineAccountId=account-1', 'PATCH', { ids: ['s-2', 's-1'] });
    expect(res.status).toBe(200);
    expect(searches.reorderSavedSearches).toHaveBeenCalledTimes(1);
    expect(searches.reorderSavedSearches).toHaveBeenCalledWith(env.DB,
      expect.objectContaining({ lineAccountId: 'account-1', staffId: 'u-1', canManageAll: true }),
      ['s-2', 's-1']);
  });

  it('staffが並び替えても自分が作った検索だけに限るのはdb側の責務', async () => {
    const res = await req('/api/saved-searches/reorder?lineAccountId=account-1', 'PATCH', { ids: ['s-2', 's-1'] }, 'staff');
    expect(res.status).toBe(200);
    expect(searches.reorderSavedSearches).toHaveBeenCalledWith(env.DB,
      expect.objectContaining({ canManageAll: false }),
      ['s-2', 's-1']);
  });

  it('保存した検索の並び替えはidsが配列でなければ400', async () => {
    const res = await req('/api/saved-searches/reorder?lineAccountId=account-1', 'PATCH', {});
    expect(res.status).toBe(400);
    expect(searches.reorderSavedSearches).not.toHaveBeenCalled();
  });
});
