import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import type { AutoReply, AutoReplyDraftSettings, AutoReplyVersionRow } from '@line-crm/db';


const mocks = vi.hoisted(() => ({
  getAutoReplies: vi.fn(),
  getAutoReplyById: vi.fn(),
  createAutoReply: vi.fn(),
  updateAutoReply: vi.fn(),
  deleteAutoReply: vi.fn(),
  getAutoReplyHitCounts: vi.fn(),
  getAutoReplyHitCountSince: vi.fn(),
  getFolderById: vi.fn(),
  getFriendById: vi.fn(),
  getTemplateById: vi.fn(),
  createAutoReplyWithDraftVersion: vi.fn(),
  getAutoReplyDraftVersion: vi.fn(),
  getAutoReplyPublishedVersion: vi.fn(),
  publishAutoReplyDraftVersion: vi.fn(),
  recordAutoReplyDraftTest: vi.fn(),
  saveAutoReplyDraftVersion: vi.fn(),
  canAccessAllLineAccounts: vi.fn(),
  evaluateAutoReplyCandidates: vi.fn(),
  previewAutoReplyContent: vi.fn(),
  isOperatorHandling: vi.fn(),
}));

function settings(overrides: Partial<AutoReplyDraftSettings> = {}): AutoReplyDraftSettings {
  return {
    keyword: '予約',
    matchType: 'contains',
    responseType: 'text',
    responseContent: 'ご予約を承ります',
    templateId: null,
    lineAccountId: 'account-a',
    activeFrom: null,
    activeUntil: null,
    cooldownMinutes: null,
    skipWhenOperatorActive: false,
    priority: 10,
    receiveSources: ['line'],
    messageKinds: null,
    friendConditions: null,
    actions: null,
    responseWeekdays: null,
    responseHolidayRule: null,
    oncePerFriend: false,
    keywords: null,
    respondToAll: false,
    name: '予約問い合わせ',
    keywordMatchMode: 'any',
    folderId: null,
    ...overrides,
  };
}

function rowFromSettings(
  id: string,
  value: AutoReplyDraftSettings,
  createdAt = '2026-08-01T00:00:00.000Z',
): AutoReply {
  return {
    id,
    keyword: value.keyword,
    match_type: value.matchType,
    response_type: value.responseType,
    response_content: value.responseContent,
    template_id: value.templateId,
    line_account_id: value.lineAccountId,
    is_active: 1,
    active_from: value.activeFrom,
    active_until: value.activeUntil,
    cooldown_minutes: value.cooldownMinutes,
    skip_when_operator_active: value.skipWhenOperatorActive ? 1 : 0,
    priority: value.priority,
    message_kinds_json: value.messageKinds,
    friend_conditions_json: value.friendConditions,
    folder_id: value.folderId,
    display_order: 0,
    actions_json: value.actions,
    response_weekdays_json: value.responseWeekdays,
    response_holiday_rule: value.responseHolidayRule,
    once_per_friend: value.oncePerFriend ? 1 : 0,
    keywords_json: value.keywords,
    respond_to_all: value.respondToAll ? 1 : 0,
    name: value.name,
    keyword_match_mode: value.keywordMatchMode,
    lifecycle_status: 'published',
    stopped_at: null,
    stopped_by_staff_id: null,
    stop_reason: null,
    stop_idempotency_key: null,
    deleted_at: null,
    deleted_by_staff_id: null,
    created_at: createdAt,
  };
}

function version(overrides: Partial<AutoReplyVersionRow> = {}): AutoReplyVersionRow {
  return {
    id: 'version-draft',
    auto_reply_id: 'rule-draft',
    version_number: 2,
    line_account_id: 'account-a',
    definition_snapshot: JSON.stringify(settings()),
    status: 'draft',
    published_at: null,
    published_by_staff_id: null,
    last_test_status: 'succeeded',
    last_tested_at: '2026-08-30T03:00:00.000Z',
    last_tested_by_staff_id: 'staff-a',
    publish_idempotency_key: null,
    created_at: '2026-08-30T02:00:00.000Z',
    updated_at: '2026-08-30T03:00:00.000Z',
    ...overrides,
  };
}

vi.mock('@line-crm/db', () => ({
  getAutoReplies: mocks.getAutoReplies,
  getAutoReplyById: mocks.getAutoReplyById,
  createAutoReply: mocks.createAutoReply,
  updateAutoReply: mocks.updateAutoReply,
  deleteAutoReply: mocks.deleteAutoReply,
  getAutoReplyHitCounts: mocks.getAutoReplyHitCounts,
  getAutoReplyHitCountSince: mocks.getAutoReplyHitCountSince,
  getFolderById: mocks.getFolderById,
  getFriendById: mocks.getFriendById,
  getTemplateById: mocks.getTemplateById,
  autoReplyRowFromDraftSettings: rowFromSettings,
  createAutoReplyWithDraftVersion: mocks.createAutoReplyWithDraftVersion,
  getAutoReplyDraftVersion: mocks.getAutoReplyDraftVersion,
  getAutoReplyPublishedVersion: mocks.getAutoReplyPublishedVersion,
  parseAutoReplyVersionSettings: (item: AutoReplyVersionRow) => JSON.parse(item.definition_snapshot),
  publishAutoReplyDraftVersion: mocks.publishAutoReplyDraftVersion,
  recordAutoReplyDraftTest: mocks.recordAutoReplyDraftTest,
  saveAutoReplyDraftVersion: mocks.saveAutoReplyDraftVersion,
  jstNow: () => '2026-08-30T10:00:00.000',
}));
vi.mock('../services/account-access.js', () => ({
  canAccessAllLineAccounts: mocks.canAccessAllLineAccounts,
}));
vi.mock('../features/auto-replies/auto-reply.js', () => ({
  compareAutoReplyCandidates: (a: AutoReply, b: AutoReply) => Number(a.line_account_id === null)
    - Number(b.line_account_id === null)
    || a.priority - b.priority
    || a.respond_to_all - b.respond_to_all
    || a.created_at.localeCompare(b.created_at),
  evaluateAutoReplyCandidates: mocks.evaluateAutoReplyCandidates,
  keywordMatches: (item: AutoReply, text: string) => item.respond_to_all === 1 || text.includes(item.keyword),
  parseAutoReplyActions: () => [],
  previewAutoReplyContent: mocks.previewAutoReplyContent,
  resolveKeywordRules: (item: AutoReply) => [{ keyword: item.keyword, matchType: item.match_type }],
}));
vi.mock('../features/auto-replies/auto-reply-conditions.js', () => ({
  isOperatorHandling: mocks.isOperatorHandling,
}));

import { autoReplies } from './auto-replies.js';

const activeRules: AutoReply[] = [];
const db = {
  prepare: vi.fn(() => {
    const statement = {
      bind: vi.fn(() => statement),
      all: vi.fn(async () => ({ results: activeRules })),
    };
    return statement;
  }),
} as unknown as D1Database;

const staff = {
  id: 'staff-a',
  name: '担当者',
  role: 'admin' as const,
  readOnly: false,
  tenantId: 'tenant-a',
};

function app() {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', staff);
    return next();
  });
  instance.route('/', autoReplies);
  return instance;
}

const bindings = { DB: db, WORKER_URL: 'https://worker.test' } as Env['Bindings'];

beforeEach(() => {
  vi.clearAllMocks();
  activeRules.splice(0);
  const current = rowFromSettings('rule-draft', settings());
  mocks.getAutoReplyById.mockResolvedValue(current);
  mocks.getAutoReplyDraftVersion.mockResolvedValue(version());
  mocks.createAutoReplyWithDraftVersion.mockResolvedValue({ rule: current, version: version() });
  mocks.saveAutoReplyDraftVersion.mockResolvedValue(version());
  mocks.recordAutoReplyDraftTest.mockResolvedValue({ applied: true });
  mocks.getTemplateById.mockResolvedValue(null);
  mocks.getAutoReplyHitCountSince.mockResolvedValue(214);
  mocks.canAccessAllLineAccounts.mockResolvedValue(true);
  mocks.getFriendById.mockResolvedValue({
    id: 'friend-a',
    line_account_id: 'account-a',
    display_name: '山田さん',
  });
  mocks.previewAutoReplyContent.mockResolvedValue({
    messageType: 'text',
    content: '山田さん、ご予約を承ります',
  });
  mocks.isOperatorHandling.mockResolvedValue(false);
  mocks.publishAutoReplyDraftVersion.mockResolvedValue(version({
    id: 'version-published',
    status: 'published',
    published_at: '2026-08-30T04:00:00.000Z',
  }));
});

describe('自動応答の試験と公開', () => {
  it('公開前の下書きに過去28日の実測一致数を添える', async () => {
    const response = await app().request('/api/auto-replies/rule-draft/draft', {}, bindings);
    const json = await response.json() as { data: { matchedLast28Days: number | null } };

    expect(response.status).toBe(200);
    expect(json.data.matchedLast28Days).toBe(214);
    expect(mocks.getAutoReplyHitCountSince).toHaveBeenCalledWith(
      db,
      'rule-draft',
      expect.any(String),
    );
  });

  it('一致数を集計できないときは0件とせず未取得で返す', async () => {
    mocks.getAutoReplyHitCountSince.mockRejectedValue(new Error('count failed'));

    const response = await app().request('/api/auto-replies/rule-draft/draft', {}, bindings);
    const json = await response.json() as { data: { matchedLast28Days: number | null } };

    expect(response.status).toBe(200);
    expect(json.data.matchedLast28Days).toBeNull();
  });

  it('新規保存は公開中ルールを作らず、下書き作成だけを呼ぶ', async () => {
    const response = await app().request('/api/auto-replies/drafts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(settings()),
    }, bindings);

    expect(response.status).toBe(201);
    expect(mocks.createAutoReplyWithDraftVersion).toHaveBeenCalledOnce();
    expect(mocks.createAutoReply).not.toHaveBeenCalled();
  });

  it('編集保存は公開中ルールを変えず、下書き版だけを更新する', async () => {
    const response = await app().request('/api/auto-replies/rule-draft/draft', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...settings({ responseContent: '下書きの新しい返事' }),
        expectedVersion: 2,
      }),
    }, bindings);

    expect(response.status).toBe(200);
    expect(mocks.saveAutoReplyDraftVersion).toHaveBeenCalledOnce();
    expect(mocks.updateAutoReply).not.toHaveBeenCalled();
  });

  it('試験は本番評価器の結果を返し、送信や状態変更を行わない', async () => {
    const winner = rowFromSettings('rule-draft', settings());
    mocks.evaluateAutoReplyCandidates.mockResolvedValue([
      { rule: winner, order: 1, result: 'won', reasonCodes: [] },
    ]);

    const response = await app().request('/api/auto-replies/rule-draft/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        friendId: 'friend-a',
        incomingText: '予約したいです',
        occurredAt: '2026-08-30T03:00:00.000Z',
      }),
    }, bindings);
    const json = await response.json() as {
      data: {
        draftWon: boolean;
        operatorActive: boolean;
        stateChanged: boolean;
        candidates: Array<{ suppressWhenOperatorActive: boolean }>;
      };
    };

    expect(response.status).toBe(200);
    expect(json.data).toMatchObject({ draftWon: true, operatorActive: false, stateChanged: false });
    expect(json.data.candidates[0]?.suppressWhenOperatorActive).toBe(false);
    // 試験は勝者の後ろも評価する。「当たるのに動かない」ルールを説明するため。
    expect(mocks.evaluateAutoReplyCandidates).toHaveBeenCalledWith(
      db,
      expect.any(Array),
      expect.objectContaining({ friendId: 'friend-a', incomingText: '予約したいです' }),
      { continueAfterWinner: true },
    );
    expect(mocks.recordAutoReplyDraftTest).toHaveBeenCalledWith(db, 'version-draft', {
      succeeded: true,
      staffId: 'staff-a',
    }, JSON.stringify(settings()));
    expect(mocks.publishAutoReplyDraftVersion).not.toHaveBeenCalled();
  });

  it('試験は勝者の後ろの候補と対応中の抑止状態も返す', async () => {
    const winner = rowFromSettings('rule-draft', settings());
    const suppressed = rowFromSettings('rule-lower', settings({
      name: '下の予約応答',
      priority: 20,
      skipWhenOperatorActive: true,
    }));
    mocks.isOperatorHandling.mockResolvedValue(true);
    mocks.evaluateAutoReplyCandidates.mockResolvedValue([
      { rule: winner, order: 1, result: 'won', reasonCodes: [] },
      { rule: suppressed, order: 2, result: 'skipped', reasonCodes: ['higher_priority_won'] },
    ]);

    const response = await app().request('/api/auto-replies/rule-draft/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        friendId: 'friend-a',
        incomingText: '予約したいです',
      }),
    }, bindings);
    const json = await response.json() as {
      data: {
        operatorActive: boolean;
        candidates: Array<{
          autoReplyId: string;
          result: string;
          reasonCodes: string[];
          suppressWhenOperatorActive: boolean;
        }>;
      };
    };

    expect(response.status).toBe(200);
    expect(json.data.operatorActive).toBe(true);
    expect(json.data.candidates).toHaveLength(2);
    expect(json.data.candidates[1]).toMatchObject({
      autoReplyId: 'rule-lower',
      result: 'skipped',
      reasonCodes: ['higher_priority_won'],
      suppressWhenOperatorActive: true,
    });
  });

  it('試験に成功していない下書きは公開しない', async () => {
    mocks.getAutoReplyDraftVersion.mockResolvedValue(version({ last_test_status: 'failed' }));

    const response = await app().request('/api/auto-replies/rule-draft/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-test-0001' },
      body: '{}',
    }, bindings);

    expect(response.status).toBe(422);
    expect(mocks.publishAutoReplyDraftVersion).not.toHaveBeenCalled();
  });

  it('競合を確認するまで公開せず、確認後は同じキーをDBへ渡す', async () => {
    activeRules.push(rowFromSettings('rule-existing', settings({
      name: '既存の予約応答',
      priority: 1,
    })));

    const blocked = await app().request('/api/auto-replies/rule-draft/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-test-0002' },
      body: '{}',
    }, bindings);
    expect(blocked.status).toBe(409);
    expect(mocks.publishAutoReplyDraftVersion).not.toHaveBeenCalled();

    const accepted = await app().request('/api/auto-replies/rule-draft/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Idempotency-Key': 'publish-test-0002' },
      body: JSON.stringify({ acknowledgedConflictIds: ['rule-existing'] }),
    }, bindings);
    expect(accepted.status).toBe(200);
    expect(mocks.publishAutoReplyDraftVersion).toHaveBeenCalledWith(db, 'rule-draft', {
      staffId: 'staff-a',
      idempotencyKey: 'publish-test-0002',
      // m26c /: 公開前チェック時の内容と停止状態を渡す。
      expectedSnapshot: JSON.stringify(settings()),
      expectedStoppedAt: null,
      expectedIsActive: 1,
    });
  });

  it('別アカウントの下書きは存在を隠す', async () => {
    mocks.canAccessAllLineAccounts.mockResolvedValue(false);

    const response = await app().request('/api/auto-replies/rule-draft/validate', {
      method: 'POST',
    }, bindings);

    expect(response.status).toBe(404);
    expect(mocks.getAutoReplyDraftVersion).not.toHaveBeenCalled();
  });
});

it.each(['https://worker.test/api/hq/media/synthetic/content', 'https://worker.test/images/hq-media-published/synthetic.png'])(
  '保存済みの自動応答のボタンを公開前に確認する: %s', async uri => {
    mocks.getAutoReplyDraftVersion.mockResolvedValue(version({ definition_snapshot: JSON.stringify(settings({
      responseType: 'flex', responseContent: JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical',
        contents: [{ type: 'button', action: { type: 'uri', label: 'Open', uri } }] } }),
    })) }));
    const response = await app().request('/api/auto-replies/rule-draft/publish', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'synthetic-preview-publish' }, body: '{}',
    }, bindings);
    expect(response.status).toBe(uri.includes('/api/hq/media/') ? 422 : 200);
    if (uri.includes('/api/hq/media/')) {
      expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
      expect(mocks.publishAutoReplyDraftVersion).not.toHaveBeenCalled();
    }
  });
