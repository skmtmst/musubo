import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { authMiddleware, sha256Hex } from '../middleware/auth.js';
import { tenantScopeMiddleware } from '../middleware/tenant-scope.js';
import { businessAuditMiddleware } from '../middleware/business-audit.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';
import { broadcasts } from '../routes/broadcasts.js';
import { broadcastApprovals } from '../routes/broadcast-approvals.js';
import { scenarios } from '../routes/scenarios.js';
import { reminders } from '../routes/reminders.js';
import { richMenuGroups } from '../routes/rich-menu-groups.js';
import { friendAttributes } from '../routes/friend-attributes.js';
import { hqTemplates } from '../routes/hq-templates.js';
import { buildPublicSegmentQuery, matchesCondition } from './segment-query.js';
import { validateConditionReferences } from './segment-condition-owner.js';
import { processScheduledBroadcasts } from '../features/broadcasts/broadcast.js';
import { eligibleLimitedAudience } from '../features/broadcasts/broadcast-delivery-limit.js';
import { processStepDeliveries } from './step-delivery.js';
import type { LineClient } from '@line-crm/line-sdk';
import { enrollFriendInScenario, publishScenarioVersion, type Broadcast } from '@line-crm/db';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';

const linePushMock = vi.hoisted(() => vi.fn(async () => ({})));
const lineMulticastMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@line-crm/line-sdk', () => ({
  LineClient: vi.fn().mockImplementation(function () {
    return {
      pushMessage: linePushMock,
      multicast: lineMulticastMock,
    };
  }),
}));

const OWNER_KEY = 'cond-owner-key';

let testDb: SqliteD1;

function run(sql: string, ...args: unknown[]): void {
  testDb.raw.prepare(sql).run(...args);
}

function app() {
  const instance = new Hono<Env>();
  instance.use('*', authMiddleware);
  instance.use('*', tenantScopeMiddleware);
  instance.use('/api/*', businessAuditMiddleware);
  instance.use('/api/*', featureEnforcementMiddleware);
  instance.route('/', broadcasts);
  instance.route('/', broadcastApprovals);
  instance.route('/', scenarios);
  instance.route('/', reminders);
  instance.route('/', richMenuGroups);
  instance.route('/', friendAttributes);
  instance.route('/', hqTemplates);
  return instance;
}

function env(): Env['Bindings'] {
  return {
    DB: testDb.db,
    LINE_CHANNEL_ACCESS_TOKEN: 'tok-default',
    WORKER_URL: 'https://worker.example.com',
    API_KEY: 'unused',
  } as unknown as Env['Bindings'];
}

async function api(path: string, method: string, body?: unknown, headers?: Record<string, string>): Promise<Response> {
  return app().request(
    path,
    {
      method,
      headers: {
        Authorization: `Bearer ${OWNER_KEY}`,
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env(),
  );
}

beforeEach(() => {
  testDb = createTestD1({ loginPolicy: 'off' });
  vi.clearAllMocks();
  run(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '本社')`, DEFAULT_TENANT_ID);
  run(
    `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
     VALUES ('acc-1', 'ch-1', '店1', 'tok-1', 'sec-1', ?, 1),
            ('acc-2', 'ch-2', '店2', 'tok-2', 'sec-2', ?, 1),
            ('acc-3', 'ch-3', '店3', 'tok-3', 'sec-3', ?, 1)`,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
  );
  run(
    `INSERT INTO staff_members (id, name, role, api_key, is_active, invite_status, tenant_id, permission_keys, access_level)
     VALUES ('owner-1', 'owner', 'owner', ?, 1, 'active', ?, '[]', 'full'),
            ('admin-2', 'approver', 'admin', 'cond-admin-key', 1, 'active', ?, '[]', 'full')`,
    OWNER_KEY,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
  );
  run(
    `INSERT INTO tags (id, name, color, line_account_id, normalized_name)
     VALUES ('tag-1', '店1タグ', '#00aa00', 'acc-1', '店1タグ'),
            ('tag-2', '店2タグ', '#aa0000', 'acc-2', '店2タグ'),
            ('tag-shared', '共通タグ', '#0000aa', NULL, '共通タグ')`,
  );
  run(
    `INSERT INTO member_rank_tiers (id, account_id, sort, name, threshold, mile_multiplier, tag_id)
     VALUES ('tier-1', 'acc-1', 1, 'ゴールド1', 100, 1.5, 'tag-1'),
            ('tier-2', 'acc-2', 1, 'ゴールド2', 100, 1.5, 'tag-2')`,
  );
  run(
    `INSERT INTO friend_fields (id, name, field_key, type, status)
     VALUES ('ff-1', '店1項目', 'shop1_field', 'text', 'active'),
            ('ff-2', '店2項目', 'shop2_field', 'text', 'active'),
            ('ff-shared', '共通項目', 'shared_field', 'text', 'active'),
            ('ff-archived', '廃止項目', 'archived_field', 'text', 'archived')`,
  );
  run(
    `INSERT INTO friend_field_scopes (field_id, tenant_id, line_account_id, created_at)
     VALUES ('ff-1', ?, 'acc-1', '2026-09-01'),
            ('ff-2', ?, 'acc-2', '2026-09-01'),
            ('ff-shared', ?, NULL, '2026-09-01'),
            ('ff-archived', ?, 'acc-1', '2026-09-01')`,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
  );
  run(
    `INSERT INTO support_marks (id, name, color, archived_at)
     VALUES ('mark-1', '店1マーク', '#111111', NULL),
            ('mark-2', '店2マーク', '#222222', NULL),
            ('mark-shared', '共通マーク', '#333333', NULL),
            ('mark-archived', '廃止マーク', '#444444', '2026-09-10T00:00:00Z')`,
  );
  run(
    `INSERT INTO support_mark_scopes (mark_id, tenant_id, line_account_id, created_at)
     VALUES ('mark-1', ?, 'acc-1', '2026-09-01'),
            ('mark-2', ?, 'acc-2', '2026-09-01'),
            ('mark-shared', ?, NULL, '2026-09-01'),
            ('mark-archived', ?, 'acc-1', '2026-09-01')`,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
    DEFAULT_TENANT_ID,
  );
  run(
    `INSERT INTO scenarios (id, name, trigger_type, line_account_id, is_active)
     VALUES ('scn-1', '店1シナリオ', 'manual', 'acc-1', 1),
            ('scn-2', '店2シナリオ', 'manual', 'acc-2', 1),
            ('scn-shared', '共通シナリオ', 'manual', NULL, 1)`,
  );
  run(
    `INSERT INTO forms (id, name, status, archived_at)
     VALUES ('form-1', '店1フォーム', 'active', NULL),
            ('form-2', '店2フォーム', 'active', NULL),
            ('form-shared', '共通フォーム', 'active', NULL),
            ('form-archived', '廃止フォーム', 'archived', '2026-09-10T00:00:00Z')`,
  );
  run(
    `INSERT INTO form_accounts (form_id, line_account_id)
     VALUES ('form-1', 'acc-1'),
            ('form-2', 'acc-2'),
            ('form-archived', 'acc-1')`,
  );
  run(
    `INSERT INTO broadcasts (id, title, message_type, message_content, target_type, status, line_account_id, account_ids)
     VALUES ('bc-1', '店1配信', 'text', 'hi', 'all', 'sent', 'acc-1', NULL),
            ('bc-2', '店2配信', 'text', 'hi', 'all', 'sent', 'acc-2', NULL),
            ('bc-shared', '共通配信', 'text', 'hi', 'all', 'sent', NULL, NULL),
            ('bc-multi', '複数店舗配信', 'text', 'hi', 'multi-account-dedup', 'sent', 'acc-2', '["acc-1","acc-2"]')`,
  );
  insertFriend(testDb.raw, 'f-1', { line_account_id: 'acc-1', line_user_id: 'U-1', display_name: '客1' });
});

describe('条件木と分岐条件の参照所有者・空ID検査（保存・公開・予約・送信口）', () => {
  it('空の会員ランク ID は各保存口・集計口で日本語の 422 として拒否され、保存済み評価は変えない', async () => {
    const emptyTier = { operator: 'AND' as const, rules: [{ type: 'member_tier' as const, value: '' }] };
    const blankTier = { operator: 'AND' as const, rules: [{ type: 'member_tier' as const, value: '   ' }] };
    const nullTier = { operator: 'AND' as const, rules: [{ type: 'member_tier' as const, value: null as unknown as string }] };

    // すでに保存済みの行の評価（buildPublicSegmentQuery / matchesCondition）は例外を投げない
    expect(() => buildPublicSegmentQuery(emptyTier)).not.toThrow();
    await expect(matchesCondition(testDb.db, 'f-1', emptyTier)).resolves.toBe(false);

    const endpoints: Array<{ label: string; path: string; method: string; body: unknown; headers?: Record<string, string> }> = [
      {
        label: 'broadcast-create',
        path: '/api/broadcasts',
        method: 'POST',
        body: {
          title: 'テスト',
          messageType: 'text',
          messageContent: 'こんにちは',
          targetType: 'segment',
          lineAccountId: 'acc-1',
          segmentConditions: emptyTier,
          saveAsDraft: true,
        },
      },
      {
        label: 'broadcast-create-null-tier',
        path: '/api/broadcasts',
        method: 'POST',
        body: {
          title: 'テスト',
          messageType: 'text',
          messageContent: 'こんにちは',
          targetType: 'segment',
          lineAccountId: 'acc-1',
          segmentConditions: nullTier,
          saveAsDraft: true,
        },
      },
      {
        label: 'broadcast-preflight',
        path: '/api/broadcasts/preflight',
        method: 'POST',
        body: { targetType: 'segment', lineAccountId: 'acc-1', segmentConditions: blankTier },
      },
      {
        label: 'segments-count',
        path: '/api/segments/count',
        method: 'POST',
        body: { accountId: 'acc-1', conditions: emptyTier },
      },
      {
        label: 'scenario-audience',
        path: '/api/scenarios/scn-1',
        method: 'PUT',
        body: { audienceCondition: nullTier },
      },
      {
        label: 'scenario-step',
        path: '/api/scenarios/scn-1/steps',
        method: 'POST',
        body: { stepOrder: 0, delayMinutes: 0, messageType: 'text', messageContent: '1通目', targetCondition: emptyTier },
      },
      {
        label: 'reminder-draft',
        path: '/api/reminders/drafts',
        method: 'POST',
        body: {
          name: 'リマインダ',
          lineAccountId: 'acc-1',
          triggerType: 'manual',
          deliveryMode: 'time',
          targetCondition: nullTier,
          steps: [{ offsetDays: 1, sendAtTime: '10:00', messageType: 'text', messageContent: '明日です' }],
        },
      },
      {
        label: 'rich-menu-create',
        path: '/api/rich-menu-groups',
        method: 'POST',
        body: {
          accountId: 'acc-1',
          name: 'メニュー',
          chatBarText: 'メニュー',
          size: 'large',
          targetingEnabled: true,
          targetingCondition: JSON.stringify(nullTier),
          pages: [{ orderIndex: 0, name: '1', areas: [] }],
        },
      },
      {
        label: 'saved-search',
        path: '/api/saved-searches?format=segment_v1&lineAccountId=acc-1',
        method: 'POST',
        body: { name: '空ランク検索', conditions: { version: 1, condition: nullTier } },
      },
    ];

    for (const ep of endpoints) {
      const res = await api(ep.path, ep.method, ep.body, ep.headers);
      expect(res.status, ep.label).toBe(422);
      const payload = (await res.json()) as { error?: string };
      expect(payload.error, ep.label).toBe('条件の会員ランクを選んでください。');
      expect(payload.error, ep.label).not.toMatch(/[a-z]{4,}/i);
    }
  });

  it('一斉配信の作成・更新・確認・予約・送信・承認依頼（上限人数付き含む）で他店・削除済み参照を 422 で断る', async () => {
    const otherTagNot = { operator: 'AND', rules: [{ type: 'tag_not_exists', value: 'tag-2' }] };
    const nestedOtherTag = {
      operator: 'AND',
      rules: [],
      groups: [{ operator: 'OR', rules: [{ type: 'tag_not_exists', value: 'tag-2' }] }],
    };
    const otherTier = { operator: 'AND', rules: [{ type: 'member_tier', value: 'tier-2' }] };
    const ownTag = { operator: 'AND', rules: [{ type: 'tag_not_exists', value: 'tag-1' }] };

    const createOther = await api('/api/broadcasts', 'POST', {
      title: '他店タグ配信',
      messageType: 'text',
      messageContent: 'テスト',
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: otherTagNot,
      saveAsDraft: true,
    });
    expect(createOther.status).toBe(422);

    const createNestedOther = await api('/api/broadcasts', 'POST', {
      title: '入れ子他店タグ配信',
      messageType: 'text',
      messageContent: 'テスト',
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: nestedOtherTag,
      saveAsDraft: true,
    });
    expect(createNestedOther.status).toBe(422);

    const createOtherTier = await api('/api/broadcasts', 'POST', {
      title: '他店ランク配信',
      messageType: 'text',
      messageContent: 'テスト',
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: otherTier,
      saveAsDraft: true,
    });
    expect(createOtherTier.status).toBe(422);

    const preflight = await api('/api/broadcasts/preflight', 'POST', {
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: otherTagNot,
    });
    expect(preflight.status).toBe(422);

    const createOwn = await api('/api/broadcasts', 'POST', {
      title: '自店タグ配信',
      messageType: 'text',
      messageContent: 'テスト',
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: ownTag,
      saveAsDraft: true,
    });
    expect(createOwn.status).toBe(201);
    const created = (await createOwn.json()) as { data: { id: string } };

    const updateOther = await api(`/api/broadcasts/${created.data.id}`, 'PUT', {
      expectedVersion: 1,
      segmentConditions: otherTagNot,
    });
    expect(updateOther.status).toBe(422);

    const sendSeg = await api(
      `/api/broadcasts/${created.data.id}/send-segment`,
      'POST',
      { conditions: otherTagNot },
      { 'x-confirm-irreversible': 'broadcast-send' },
    );
    expect(sendSeg.status).toBe(422);

    // 保存後にタグが削除された下書きに対する送信・予約・承認依頼（上限人数付き含む）
    run(
      `INSERT INTO broadcasts (id, title, message_type, message_content, target_type, segment_conditions, status, line_account_id, message_options_json)
       VALUES ('bc-stale-limit', '上限付き古い配信', 'text', 'お知らせ', 'segment', ?, 'draft', 'acc-1', ?)`,
      JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_not_exists', value: 'tag-deleted-999' }] }),
      JSON.stringify({ deliveryLimit: { upToRemainingQuota: false, maxRecipients: 1 } }),
    );

    const approvalRes = await api('/api/broadcasts/bc-stale-limit/approval-request', 'POST', {
      approverStaffId: 'admin-2',
      expectedVersion: 1,
      confirmedRecipientCount: 1,
    });
    expect(approvalRes.status).toBe(422);
    const approvalBody = (await approvalRes.json()) as { error?: string };
    expect(approvalBody.error).toContain('タグ');

    const scheduleRes = await api('/api/broadcasts/bc-stale-limit', 'PUT', {
      expectedVersion: 1,
      scheduledAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      confirmedRecipientCount: 1,
    });
    expect(scheduleRes.status).toBe(422);

    const sendRes = await api(
      '/api/broadcasts/bc-stale-limit/send',
      'POST',
      { expectedVersion: 1, confirmedRecipientCount: 1 },
      { 'x-confirm-irreversible': 'broadcast-send' },
    );
    expect(sendRes.status).toBe(422);

    // 下書きのままタイトルだけ変える更新は閉じ込めず通す
    const editTitleOnly = await api('/api/broadcasts/bc-stale-limit', 'PUT', {
      expectedVersion: 1,
      title: 'タイトルだけ直す',
      saveAsDraft: true,
    });
    expect(editTitleOnly.status).toBe(200);
  });

  it('シナリオの本体・各通・アクションの保存と公開で他店・削除済み参照を 422 で断る', async () => {
    const otherTagNot = { operator: 'AND', rules: [{ type: 'tag_not_exists', value: 'tag-2' }] };
    const otherTier = { operator: 'AND', rules: [{ type: 'member_tier', value: 'tier-2' }] };

    expect((await api('/api/scenarios/scn-1', 'PUT', { audienceCondition: otherTagNot })).status).toBe(422);
    expect(
      (
        await api('/api/scenarios/scn-1/steps', 'POST', {
          stepOrder: 0,
          delayMinutes: 0,
          messageType: 'text',
          messageContent: '1通目',
          targetCondition: otherTier,
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await api('/api/scenarios/scn-1/steps', 'POST', {
          stepOrder: 0,
          delayMinutes: 0,
          messageType: 'text',
          messageContent: '1通目',
          conditionType: 'tag_not_exists',
          conditionValue: 'tag-2',
        })
      ).status,
    ).toBe(422);

    const postStepOwn = await api('/api/scenarios/scn-1/steps', 'POST', {
      stepOrder: 0,
      delayMinutes: 0,
      messageType: 'text',
      messageContent: '1通目',
      targetCondition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-1' }] },
    });
    expect(postStepOwn.status).toBe(201);
    const step = (await postStepOwn.json()) as { data: { id: string } };

    expect(
      (await api(`/api/scenarios/scn-1/steps/${step.data.id}`, 'PUT', { targetCondition: otherTagNot })).status,
    ).toBe(422);

    expect(
      (
        await api('/api/scenarios/scn-1/actions', 'POST', {
          hook: 'scenario_completed',
          actionType: 'tag',
          config: { op: 'add', tagIds: ['tag-1'] },
          condition: otherTagNot,
        })
      ).status,
    ).toBe(422);

    // 自店タグでのアクション作成と、その後の他店タグ更新拒否
    const ownAct = await api('/api/scenarios/scn-1/actions', 'POST', {
      hook: 'scenario_completed',
      actionType: 'tag',
      config: { op: 'add', tagIds: ['tag-1'] },
      condition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-1' }] },
    });
    expect(ownAct.status).toBe(200);
    const createdAct = (await ownAct.json()) as { data: { id: string } };
    expect(
      (await api(`/api/scenarios/scn-1/actions/${createdAct.data.id}`, 'PUT', { condition: otherTagNot })).status,
    ).toBe(422);

    // タグ削除後に公開しようとすると 422 で断る
    run(`UPDATE scenario_steps SET target_condition_json = ? WHERE id = ?`, JSON.stringify(otherTagNot), step.data.id);
    const pubRes = await api('/api/scenarios/scn-1/publish', 'POST', {}, { 'Idempotency-Key': 'pub-guard-check-1' });
    expect(pubRes.status).toBe(422);
  });

  it('他店およびアーカイブ済みの友だち情報欄・対応マーク・シナリオ・フォーム・配信を 422 で断り、共通項目と複数店舗配信の自店参照は通す', async () => {
    const rejectedRules = [
      { type: 'friend_field', value: { fieldId: 'ff-2', op: 'not_exists' } },
      { type: 'friend_field', value: { fieldId: 'ff-archived', op: 'exists' } },
      { type: 'support_mark', value: { markIds: ['mark-2'], exclude: true } },
      { type: 'support_mark', value: { markIds: ['mark-archived'], exclude: false } },
      { type: 'scenario_state', value: { scenarioId: 'scn-2', state: 'not_subscribed' } },
      { type: 'scenario_subscribed', value: 'scn-2' },
      { type: 'form_answered', value: 'form-2' },
      { type: 'form_answered', value: 'form-archived' },
      { type: 'broadcast_link_clicked', value: { broadcastId: 'bc-2', clicked: false } },
    ];
    for (const rule of rejectedRules) {
      const res = await api('/api/broadcasts', 'POST', {
        title: `reject-${rule.type}`,
        messageType: 'text',
        messageContent: 'テスト',
        targetType: 'segment',
        lineAccountId: 'acc-1',
        segmentConditions: { operator: 'AND', rules: [rule] },
        saveAsDraft: true,
      });
      expect(res.status, JSON.stringify(rule)).toBe(422);
    }

    // 共通項目（全店舗共有）は acc-1 からすべて使える
    const sharedCondition = {
      operator: 'AND' as const,
      rules: [
        { type: 'tag_exists' as const, value: 'tag-shared' },
        { type: 'friend_field' as const, value: { fieldId: 'ff-shared', op: 'exists' } },
        { type: 'support_mark' as const, value: { markIds: ['mark-shared'], exclude: false } },
        { type: 'scenario_subscribed' as const, value: 'scn-shared' },
        { type: 'form_answered' as const, value: 'form-shared' },
        { type: 'broadcast_link_clicked' as const, value: { broadcastId: 'bc-shared', clicked: true } },
      ],
    };
    const sharedRes = await api('/api/broadcasts', 'POST', {
      title: '共通項目の配信',
      messageType: 'text',
      messageContent: 'テスト',
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: sharedCondition,
      saveAsDraft: true,
    });
    expect(sharedRes.status).toBe(201);

    // 複数店舗一斉配信（line_account_id='acc-2', account_ids='["acc-1","acc-2"]'）のクリック条件は acc-1 で通って acc-3 で断られる
    const multiBroadcastCond = {
      operator: 'AND' as const,
      rules: [{ type: 'broadcast_link_clicked' as const, value: { broadcastId: 'bc-multi', clicked: true } }],
    };
    const allowedMulti = await api('/api/broadcasts', 'POST', {
      title: '複数店舗配信参照-対象店',
      messageType: 'text',
      messageContent: 'テスト',
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: multiBroadcastCond,
      saveAsDraft: true,
    });
    expect(allowedMulti.status).toBe(201);

    const rejectedMulti = await api('/api/broadcasts', 'POST', {
      title: '複数店舗配信参照-対象外店',
      messageType: 'text',
      messageContent: 'テスト',
      targetType: 'segment',
      lineAccountId: 'acc-3',
      segmentConditions: multiBroadcastCond,
      saveAsDraft: true,
    });
    expect(rejectedMulti.status).toBe(422);
  });

  it('アカウント未設定（line_account_id = NULL）では会員ランクだけを日本語の 422 で断り、共通タグなどの保存は壊さない', async () => {
    const tierCond = { operator: 'AND' as const, rules: [{ type: 'member_tier' as const, value: 'tier-1' }] };
    const sharedTagCond = { operator: 'AND' as const, rules: [{ type: 'tag_exists' as const, value: 'tag-shared' }] };

    // 画面のヘッダーで店を選んだ状態で共通シナリオ（line_account_id = NULL）を編集する経路
    const scnTierRes = await api('/api/scenarios/scn-shared?account_id=acc-1', 'PUT', { audienceCondition: tierCond });
    expect(scnTierRes.status).toBe(422);
    const scnTierBody = (await scnTierRes.json()) as { error?: string };
    expect(scnTierBody.error).toContain('会員ランク');
    expect(scnTierBody.error).toContain('アカウント未設定');
    expect(scnTierBody.error).not.toMatch(/[a-z]{5,}/i);

    // 直接検証関数に accountId=null を渡す経路（アカウント未指定の集計・下書き）
    const directNullTier = await validateConditionReferences(testDb.db, null, tierCond);
    expect(directNullTier.ok).toBe(false);
    if (!directNullTier.ok) {
      expect(directNullTier.kind).toBe('member_tier');
      expect(directNullTier.error).toContain('会員ランク');
    }
    await expect(validateConditionReferences(testDb.db, null, sharedTagCond)).resolves.toEqual({ ok: true });

    const scnSharedRes = await api('/api/scenarios/scn-shared?account_id=acc-1', 'PUT', {
      audienceCondition: sharedTagCond,
    });
    expect(scnSharedRes.status).toBe(200);
  });

  it('リマインダ・リッチメニュー（作成・更新・対象確認・予約・公開・複製）・保存検索・対応マーク自動ルールを検証する', async () => {
    const otherTagNot = { operator: 'AND', rules: [{ type: 'tag_not_exists', value: 'tag-2' }] };
    const ownTag = { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-1' }] };

    // リマインダ作成: 他店タグは 422、自店タグは 201
    expect(
      (
        await api('/api/reminders/drafts', 'POST', {
          name: '他店リマインダ',
          lineAccountId: 'acc-1',
          triggerType: 'manual',
          deliveryMode: 'time',
          targetCondition: otherTagNot,
          steps: [{ offsetDays: 1, sendAtTime: '10:00', messageType: 'text', messageContent: '明日です' }],
        })
      ).status,
    ).toBe(422);

    const remOwn = await api('/api/reminders/drafts', 'POST', {
      name: '自店リマインダ',
      lineAccountId: 'acc-1',
      triggerType: 'manual',
      deliveryMode: 'time',
      targetCondition: ownTag,
      steps: [{ offsetDays: 1, sendAtTime: '10:00', messageType: 'text', messageContent: '明日です' }],
    });
    expect(remOwn.status).toBe(201);
    const createdRem = (await remOwn.json()) as { data: { reminderId: string } };
    expect(
      (await api(`/api/reminders/${createdRem.data.reminderId}/audience`, 'POST', { condition: otherTagNot })).status,
    ).toBe(422);

    // リッチメニュー作成: 他店タグは 422、自店タグは 200、複製も成功する
    expect(
      (
        await api('/api/rich-menu-groups', 'POST', {
          accountId: 'acc-1',
          name: '他店メニュー',
          chatBarText: 'メニュー',
          size: 'large',
          targetingEnabled: true,
          targetingCondition: JSON.stringify(otherTagNot),
          pages: [{ orderIndex: 0, name: '1', areas: [] }],
        })
      ).status,
    ).toBe(422);

    const rmOwn = await api('/api/rich-menu-groups', 'POST', {
      accountId: 'acc-1',
      name: '自店メニュー',
      chatBarText: 'メニュー',
      size: 'large',
      targetingEnabled: true,
      targetingCondition: JSON.stringify(ownTag),
      pages: [
        {
          orderIndex: 0,
          name: '1',
          areas: [
            {
              boundsX: 0,
              boundsY: 0,
              boundsWidth: 100,
              boundsHeight: 100,
              actionType: 'uri',
              actionData: { uri: 'https://example.com' },
              label: 'リンク',
            },
          ],
        },
      ],
    });
    expect(rmOwn.status).toBe(200);
    const rmId = ((await rmOwn.json()) as { data: { id: string } }).data.id;

    // 複製は同じアカウントでそのまま通る
    const dupRes = await api(`/api/rich-menu-groups/${rmId}/duplicate`, 'POST', {}, { 'Idempotency-Key': 'rm-dup-1' });
    expect(dupRes.status).toBe(201);

    // 対象プレビューで他店タグを渡すと 422
    expect((await api(`/api/rich-menu-groups/${rmId}/preview-targets`, 'POST', { conditions: otherTagNot })).status).toBe(
      422,
    );

    // 保存後にタグが消えたリッチメニューを予約・公開しようとすると 422 で断る
    run(
      `UPDATE rich_menu_groups SET targeting_condition = ? WHERE id = ?`,
      JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-deleted-999' }] }),
      rmId,
    );
    expect(
      (
        await api(
          `/api/rich-menu-groups/${rmId}/schedule`,
          'POST',
          { mode: 'scheduled', startsAt: '2027-02-01T00:00:00.000Z' },
          { 'Idempotency-Key': 'rm-sched-1' },
        )
      ).status,
    ).toBe(422);
    expect(
      (await api(`/api/rich-menu-groups/${rmId}/publish`, 'POST', {}, { 'Idempotency-Key': 'rm-pub-1' })).status,
    ).toBe(422);

    // セグメント集計・保存済み検索・対応マーク自動ルール
    expect((await api('/api/segments/count', 'POST', { accountId: 'acc-1', conditions: otherTagNot })).status).toBe(422);
    expect(
      (
        await api('/api/saved-searches?format=segment_v1&lineAccountId=acc-1', 'POST', {
          name: '他店タグ検索',
          conditions: { version: 1, condition: otherTagNot },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await api(
          '/api/support-marks/mark-1/automation-rules?lineAccountId=acc-1',
          'POST',
          {
            name: '他店タグルール',
            event: 'message_received',
            priority: 1,
            manualProtectionMinutes: 0,
            condition: otherTagNot,
          },
          { 'Idempotency-Key': 'rule-key-1' },
        )
      ).status,
    ).toBe(422);
  });

  it('20個のルール（全7種別混在）を検査しても DB との往復は1回だけで済む', async () => {
    let queryCount = 0;
    let inBatch = false;
    const baseDb = testDb.db;
    const countingDb = {
      prepare: (sql: string) => {
        const statement = baseDb.prepare(sql);
        return { ...statement, bind: (...args: unknown[]) => {
          const bound = statement.bind(...args);
          return { ...bound, all: () => { if (!inBatch) queryCount += 1; return bound.all(); } };
        } };
      },
      batch: async (statements: D1PreparedStatement[]) => {
        queryCount += 1;
        inBatch = true;
        try { return await baseDb.batch(statements); } finally { inBatch = false; }
      },
    } as unknown as D1Database;

    const manyRules = {
      operator: 'AND' as const,
      rules: [
        { type: 'tag_exists' as const, value: 'tag-1' },
        { type: 'tag_not_exists' as const, value: 'tag-shared' },
        { type: 'tag_all' as const, value: ['tag-1', 'tag-shared'] },
        { type: 'tag_not_all' as const, value: ['tag-1'] },
        { type: 'member_tier' as const, value: 'tier-1' },
        { type: 'support_mark' as const, value: { markIds: ['mark-1'], exclude: false } },
        { type: 'support_mark' as const, value: { markIds: ['mark-1'], exclude: true } },
        { type: 'friend_field' as const, value: { fieldId: 'ff-1', op: 'exists' } },
        { type: 'friend_field' as const, value: { fieldId: 'ff-1', op: 'not_exists' } },
        { type: 'scenario_subscribed' as const, value: 'scn-1' },
        { type: 'scenario_state' as const, value: { scenarioId: 'scn-1', state: 'not_subscribed' } },
        { type: 'form_answered' as const, value: 'form-1' },
        { type: 'broadcast_link_clicked' as const, value: { broadcastId: 'bc-1', clicked: true } },
        { type: 'tag_exists' as const, value: 'tag-1' },
        { type: 'tag_not_exists' as const, value: 'tag-1' },
        { type: 'member_tier' as const, value: 'tier-1' },
        { type: 'scenario_subscribed' as const, value: 'scn-1' },
        { type: 'form_answered' as const, value: 'form-1' },
        { type: 'broadcast_link_clicked' as const, value: { broadcastId: 'bc-1', clicked: false } },
        { type: 'friend_field' as const, value: { fieldId: 'ff-1', op: 'equals', text: 'abc' } },
      ],
    };

    const result = await validateConditionReferences(countingDb, 'acc-1', manyRules);
    expect(result).toEqual({ ok: true });
    expect(queryCount).toBe(1);
  });

  it('すでに予約済み・購読済みの定期実行（cron）は既存の動きを変えず、予約のまま毎分滞留しない', async () => {
    // 1. 予約後にタグが削除された通常予約配信が cron で scheduled のまま滞留しない
    run(
      `INSERT INTO broadcasts (id, title, message_type, message_content, target_type, segment_conditions, status, scheduled_at, line_account_id)
       VALUES ('bc-cron-due', '予約済み配信', 'text', '予約本文', 'segment', ?, 'scheduled', '2026-01-01T00:00:00.000Z', 'acc-1')`,
      JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-deleted-after-schedule' }] }),
    );
    const fallbackClient = { pushMessage: linePushMock, multicast: lineMulticastMock } as unknown as LineClient;
    await processScheduledBroadcasts(testDb.db, fallbackClient, 'https://worker.example.com');
    const afterCron = testDb.raw.prepare(`SELECT status FROM broadcasts WHERE id = 'bc-cron-due'`).get() as {
      status: string;
    };
    expect(afterCron.status).not.toBe('scheduled');

    // 2. 上限人数付き配信の宛先抽出（cron 承認確認と共有される経路）も例外で滞留しない
    await expect(
      eligibleLimitedAudience(testDb.db, {
        id: 'bc-cron-limit',
        target_type: 'segment',
        target_tag_id: null,
        line_account_id: 'acc-1',
        segment_conditions: JSON.stringify({
          operator: 'AND',
          rules: [{ type: 'tag_exists', value: 'tag-deleted-after-schedule' }],
        }),
        message_options_json: null,
        lock_version: 1,
      }),
    ).resolves.toBeDefined();

    // 3. すでに公開・購読済みのシナリオ配信も定期実行時に例外で止まらない
    run(
      `INSERT INTO scenario_steps (id, scenario_id, step_order, delay_minutes, message_type, message_content, target_condition_json)
       VALUES ('st-cron-1', 'scn-1', 0, 0, 'text', '定期シナリオ本文', ?)`,
      JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-1' }] }),
    );
    await publishScenarioVersion(testDb.db, 'scn-1', { staffId: null, idempotencyKey: 'pub-cron-ok' });
    run(`DELETE FROM tags WHERE id = 'tag-1'`);
    const enrollment = await enrollFriendInScenario(testDb.db, 'f-1', 'scn-1');
    expect(enrollment).not.toBeNull();
    await expect(
      processStepDeliveries(testDb.db, fallbackClient, 'https://worker.example.com'),
    ).resolves.toBeUndefined();
  });

  it('判断B: 保管（アーカイブ）済みの対応マーク・フォーム・友だち情報欄は新規追加だけ 422 で断り、既存条件に残したまま別の箇所を直す保存は通す', async () => {
    const archivedMarkRule = { type: 'support_mark' as const, value: { markIds: ['mark-archived'], exclude: false } };
    const archivedFormRule = { type: 'form_answered' as const, value: 'form-archived' };
    const archivedFieldRule = { type: 'friend_field' as const, value: { fieldId: 'ff-archived', op: 'exists' as const } };
    const ownTagRule = { type: 'tag_exists' as const, value: 'tag-1' };

    // 1. 一斉配信: 既存下書きに mark-1 と form-1 を入れて保存したあと、mark-1 と form-1 が保管（アーカイブ）される
    const createBc = await api('/api/broadcasts', 'POST', {
      title: '保管前の配信',
      messageType: 'text',
      messageContent: '案内',
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: {
        operator: 'AND',
        rules: [{ type: 'support_mark', value: { markIds: ['mark-1'], exclude: false } }],
      },
      saveAsDraft: true,
    });
    expect(createBc.status).toBe(201);
    const bcId = ((await createBc.json()) as { data: { id: string } }).data.id;

    // 新しく mark-archived や form-archived を足す編集は 422 で断る
    const addArchivedToBc = await api(`/api/broadcasts/${bcId}`, 'PUT', {
      expectedVersion: 1,
      segmentConditions: {
        operator: 'AND',
        rules: [
          { type: 'support_mark', value: { markIds: ['mark-1'], exclude: false } },
          archivedFormRule,
        ],
      },
      saveAsDraft: true,
    });
    expect(addArchivedToBc.status).toBe(422);

    // その後 mark-1 が保管された状態でも、mark-1 を残したまま別ルール（tag-1）や本文を直す保存は 200 で通る
    run(`UPDATE support_marks SET archived_at = '2026-10-01T00:00:00Z' WHERE id = 'mark-1'`);
    const keepArchivedEditBc = await api(`/api/broadcasts/${bcId}`, 'PUT', {
      expectedVersion: 1,
      title: '保管後も別箇所を編集',
      segmentConditions: {
        operator: 'AND',
        rules: [{ type: 'support_mark', value: { markIds: ['mark-1'], exclude: false } }, ownTagRule],
      },
      saveAsDraft: true,
    });
    expect(keepArchivedEditBc.status).toBe(200);

    // 件数集計（読み取り）と既存配信の preflight（broadcastId 指定）も通る
    const countWithArchived = await api('/api/segments/count', 'POST', {
      accountId: 'acc-1',
      conditions: {
        operator: 'AND',
        rules: [{ type: 'support_mark', value: { markIds: ['mark-1'], exclude: false } }, ownTagRule],
      },
    });
    expect(countWithArchived.status).toBe(200);
    const preflightExisting = await api('/api/broadcasts/preflight', 'POST', {
      broadcastId: bcId,
      targetType: 'segment',
      lineAccountId: 'acc-1',
      segmentConditions: {
        operator: 'AND',
        rules: [{ type: 'support_mark', value: { markIds: ['mark-1'], exclude: false } }, ownTagRule],
      },
    });
    expect(preflightExisting.status).toBe(200);

    // ただし別アカウント（acc-2）へ切り替えようとすると、保管済み項目（共通マークの保管済みを含む）は別店への付け替えとして 422 で断る
    const directBcApp = new Hono<Env>();
    directBcApp.use('*', authMiddleware);
    directBcApp.route('/', broadcasts);
    const switchAccountWithArchived = await directBcApp.request(
      `/api/broadcasts/${bcId}`,
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${OWNER_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 2, lineAccountId: 'acc-2', saveAsDraft: true }),
      },
      env(),
    );
    expect(switchAccountWithArchived.status).toBe(422);

    run(
      `INSERT INTO broadcasts (id, title, message_type, message_content, target_type, segment_conditions, status, line_account_id)
       VALUES ('bc-shared-arch', '共通保管マーク配信', 'text', '案内', 'segment', ?, 'draft', 'acc-1')`,
      JSON.stringify({ operator: 'AND', rules: [{ type: 'support_mark', value: { markIds: ['mark-shared'], exclude: false } }] }),
    );
    run(`UPDATE support_marks SET archived_at = '2026-10-02T00:00:00Z' WHERE id = 'mark-shared'`);
    const switchSharedArchivedAccount = await directBcApp.request(
      '/api/broadcasts/bc-shared-arch',
      {
        method: 'PUT',
        headers: { Authorization: `Bearer ${OWNER_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, lineAccountId: 'acc-2', saveAsDraft: true }),
      },
      env(),
    );
    expect(switchSharedArchivedAccount.status).toBe(422);

    // 2. シナリオ・リッチメニュー・リマインダ・保存検索でも、既存に入った保管済み参照の維持は通り、新規追加は 422 で断る
    run(
      `UPDATE scenarios SET audience_condition_json = ? WHERE id = 'scn-1'`,
      JSON.stringify({ operator: 'AND', rules: [archivedFormRule] }),
    );
    // すでに入っていた form-archived を残したまま tag-1 を足す保存は 200
    expect(
      (
        await api('/api/scenarios/scn-1', 'PUT', {
          audienceCondition: { operator: 'AND', rules: [archivedFormRule, ownTagRule] },
        })
      ).status,
    ).toBe(200);
    // まだ入っていなかった ff-archived を新しく足す保存は 422
    expect(
      (
        await api('/api/scenarios/scn-1', 'PUT', {
          audienceCondition: { operator: 'AND', rules: [archivedFormRule, archivedFieldRule] },
        })
      ).status,
    ).toBe(422);

    // リッチメニュー: 既存に入っていた mark-archived を残して名前と tag-1 を編集すると 200、form-archived の新規追加は 422
    const rmRes = await api('/api/rich-menu-groups', 'POST', {
      accountId: 'acc-1',
      name: 'メニュー保管テスト',
      chatBarText: 'メニュー',
      size: 'large',
      targetingEnabled: true,
      targetingCondition: JSON.stringify({ operator: 'AND', rules: [ownTagRule] }),
      pages: [{ orderIndex: 0, name: '1', areas: [] }],
    });
    expect(rmRes.status).toBe(200);
    const rmData = ((await rmRes.json()) as { data: { id: string; version: number } }).data;
    run(
      `UPDATE rich_menu_groups SET targeting_condition = ? WHERE id = ?`,
      JSON.stringify({ operator: 'AND', rules: [archivedMarkRule] }),
      rmData.id,
    );
    expect(
      (
        await api(`/api/rich-menu-groups/${rmData.id}`, 'PATCH', {
          expectedVersion: rmData.version,
          name: '保管マーク維持編集',
          targetingCondition: JSON.stringify({ operator: 'AND', rules: [archivedMarkRule, ownTagRule] }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api(`/api/rich-menu-groups/${rmData.id}`, 'PATCH', {
          expectedVersion: rmData.version + 1,
          targetingCondition: JSON.stringify({ operator: 'AND', rules: [archivedMarkRule, archivedFormRule] }),
        })
      ).status,
    ).toBe(422);

    // 保存検索: 既存に入った form-archived を残して tag-1 を足す PATCH は 200、mark-archived の新規追加は 422
    const ssCreate = await api('/api/saved-searches?format=segment_v1&lineAccountId=acc-1', 'POST', {
      name: '検索保管テスト',
      conditions: { version: 1, condition: { operator: 'AND', rules: [ownTagRule] } },
    });
    expect(ssCreate.status).toBe(201);
    const ssId = ((await ssCreate.json()) as { data: { id: string } }).data.id;
    run(
      `UPDATE saved_searches SET conditions_json = ? WHERE id = ?`,
      JSON.stringify({ version: 1, condition: { operator: 'AND', rules: [archivedFormRule] } }),
      ssId,
    );
    expect(
      (
        await api(`/api/saved-searches/${ssId}?format=segment_v1&lineAccountId=acc-1`, 'PATCH', {
          expectedRevision: 1,
          conditions: { version: 1, condition: { operator: 'AND', rules: [archivedFormRule, ownTagRule] } },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api(`/api/saved-searches/${ssId}?format=segment_v1&lineAccountId=acc-1`, 'PATCH', {
          expectedRevision: 2,
          conditions: { version: 1, condition: { operator: 'AND', rules: [archivedFormRule, archivedMarkRule] } },
        })
      ).status,
    ).toBe(422);
  });

  it('シナリオ複製と、店どうしのひな型配布（店1→店2のリマインダ配布＋編集）で正当な条件が断られない', async () => {
    // 1. シナリオ複製の再現（duplicateScenario と同じ API 手順）
    const createdCopy = await api('/api/scenarios', 'POST', {
      name: '店1シナリオ（コピー）',
      triggerType: 'tag_added',
      triggerTagId: 'tag-1',
      lineAccountId: 'acc-1',
      isActive: false,
      deliveryMode: 'relative',
      allowConcurrent: true,
    });
    expect(createdCopy.status).toBe(201);
    const copyId = ((await createdCopy.json()) as { data: { id: string } }).data.id;

    expect(
      (
        await api(`/api/scenarios/${copyId}`, 'PUT', {
          audienceCondition: {
            operator: 'AND',
            rules: [
              { type: 'tag_exists', value: 'tag-1' },
              { type: 'member_tier', value: 'tier-1' },
            ],
          },
          onCompleteMode: 'pause',
        })
      ).status,
    ).toBe(200);

    const copiedStep = await api(`/api/scenarios/${copyId}/steps`, 'POST', {
      stepOrder: 0,
      delayMinutes: 5,
      messageType: 'text',
      messageContent: '複製1通目',
      conditionType: 'tag_not_exists',
      conditionValue: 'tag-shared',
      targetCondition: {
        operator: 'AND',
        rules: [{ type: 'form_answered', value: 'form-1' }],
      },
    });
    expect(copiedStep.status).toBe(201);

    const copiedAction = await api(`/api/scenarios/${copyId}/actions`, 'POST', {
      hook: 'scenario_completed',
      actionType: 'tag',
      config: { op: 'add', tagIds: ['tag-1'] },
      condition: {
        operator: 'AND',
        rules: [{ type: 'support_mark', value: { markIds: ['mark-1'], exclude: false } }],
      },
    });
    expect(copiedAction.status).toBe(200);

    const pubCopy = await api(`/api/scenarios/${copyId}/publish`, 'POST', {}, { 'Idempotency-Key': 'dup-scn-pub-1' });
    expect(pubCopy.status).toBe(200);

    // 2. 店どうしのひな型配布の再現（店1の項目名をもとにしたリマインダひな型を店2へ配布）
    run(
      `INSERT INTO tags (id, name, color, line_account_id, normalized_name)
       VALUES ('tag-vip-1', 'VIP会員', '#00aa00', 'acc-1', 'vip会員'),
              ('tag-vip-2', 'VIP会員', '#00aa00', 'acc-2', 'vip会員')`,
    );
    run(
      `INSERT INTO forms (id, name, status, archived_at)
       VALUES ('form-common-name-1', '来店アンケート', 'active', NULL),
              ('form-common-name-2', '来店アンケート', 'active', NULL)`,
    );
    run(
      `INSERT INTO form_accounts (form_id, line_account_id)
       VALUES ('form-common-name-1', 'acc-1'),
              ('form-common-name-2', 'acc-2')`,
    );

    const reminderTemplateDef = {
      schemaVersion: 1,
      settings: {
        name: 'VIPフォローリマインダ',
        description: '店間配布の検証',
        triggerType: 'manual',
        deliveryMode: 'time',
        triggerFieldId: null,
        triggerEventId: null,
        repeatYearly: false,
        leapYearPolicy: 'feb28',
        triggerOffsetMinutes: null,
        sendAtTime: null,
        targetTagId: null,
        targetCondition: {
          operator: 'AND',
          rules: [
            { type: 'tag_exists', value: 'tag-vip-1' },
            { type: 'form_answered', value: 'form-common-name-1' },
          ],
        },
        stopConditions: {
          bookingCancelled: true,
          supportMarkCompleted: false,
          daysAfterTarget: null,
          friendBlocked: true,
        },
        steps: [
          {
            stableStepId: 'step-vip-1',
            offsetMinutes: 1440,
            offsetDays: 1,
            sendAtTime: '10:00',
            messageType: 'text',
            messageContent: 'ご来店ありがとうございました',
            templateId: null,
            targetCondition: {},
            action: {},
          },
        ],
      },
      references: [
        { sourceId: 'tag-vip-1', kind: 'tag', name: 'VIP会員', accountId: 'acc-1' },
        { sourceId: 'form-common-name-1', kind: 'form', name: '来店アンケート', accountId: 'acc-1' },
      ],
    };

    const saveTplRes = await api('/api/hq/templates', 'POST', {
      type: 'reminder',
      name: 'VIPフォローひな型',
      definition: reminderTemplateDef,
      requestId: '11111111-1111-4111-8111-111111111111',
    });
    expect(saveTplRes.status).toBe(201);
    const tplId = ((await saveTplRes.json()) as { data: { template: { id: string } } }).data.template.id;

    // 店2（acc-2）への配布前確認と配布実行が両方成功する
    const preflightTpl = await api(`/api/hq/templates/${tplId}/preflight`, 'POST', { accountIds: ['acc-2'] });
    expect(preflightTpl.status).toBe(200);
    const pfData = (
      (await preflightTpl.json()) as {
        data: {
          preflightId: string;
          stores: Array<{ accountId: string; items: Array<{ sourceId: string; itemKind: string; duplicate: boolean }> }>;
        };
      }
    ).data;

    const distributeRes = await api(`/api/hq/templates/${tplId}/distribute`, 'POST', {
      preflightId: pfData.preflightId,
      resolutions: pfData.stores.flatMap((s) =>
        s.items.map((item) => ({
          accountId: s.accountId,
          sourceId: item.sourceId,
          itemKind: item.itemKind,
          mode: item.duplicate ? 'overwrite' : 'create',
        })),
      ),
    });
    expect(distributeRes.status).toBe(200);
    const distBody = (await distributeRes.json()) as { data: { stores: Array<{ status: string }> } };
    expect(distBody.data.stores.map((s) => s.status)).toEqual(['succeeded']);

    // 店2に作られたリマインダ下書きの条件が店2自身の ID（tag-vip-2 / form-common-name-2）に張り替わっており、店2での編集保存も通る
    const distReminder = testDb.raw
      .prepare(`SELECT id, current_draft_version_id FROM reminders WHERE line_account_id = 'acc-2'`)
      .get() as { id: string; current_draft_version_id: string };
    const distVersion = testDb.raw
      .prepare(`SELECT settings_snapshot, updated_at FROM reminder_versions WHERE id = ?`)
      .get(distReminder.current_draft_version_id) as { settings_snapshot: string; updated_at: string };
    const distSettings = JSON.parse(distVersion.settings_snapshot) as {
      targetCondition: { operator: 'AND'; rules: Array<{ type: string; value: string }> };
    };
    expect(distSettings.targetCondition.rules).toEqual([
      { type: 'tag_exists', value: 'tag-vip-2' },
      { type: 'form_answered', value: 'form-common-name-2' },
    ]);

    const audienceOnStore2 = await api(`/api/reminders/${distReminder.id}/audience?account_id=acc-2`, 'POST', {});
    expect(audienceOnStore2.status).toBe(200);

    const editOnStore2 = await api(`/api/reminders/${distReminder.id}/draft?account_id=acc-2`, 'PUT', {
      ...JSON.parse(distVersion.settings_snapshot),
      description: '店2で文面調整',
      expectedVersionId: distReminder.current_draft_version_id,
      expectedUpdatedAt: distVersion.updated_at,
    });
    expect(editOnStore2.status).toBe(200);
  });

  it('対応マーク自動変更ルールで参照タグが削除された後、同じ条件のまま無効化（停止）や名前変更は 200 で通り、停止後の再有効化や条件変更は 422 で断る', async () => {
    run(
      `INSERT INTO tags (id, name, color, line_account_id, normalized_name)
       VALUES ('tag-rule-temp', '一時タグ', '#00aa00', 'acc-1', '一時タグ')`,
    );
    const cond = { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-rule-temp' }] };
    const createRes = await api(
      '/api/support-marks/mark-1/automation-rules?lineAccountId=acc-1',
      'POST',
      {
        name: '一時タグルール',
        event: 'message_received',
        priority: 1,
        manualProtectionMinutes: 0,
        condition: cond,
        isActive: true,
      },
      { 'Idempotency-Key': 'rule-stop-test-1' },
    );
    expect(createRes.status).toBe(201);
    const createdRule = ((await createRes.json()) as { data: { id: string; version: number; isActive: boolean } }).data;
    expect(createdRule.isActive).toBe(true);

    // 参照していたタグが削除される
    run(`DELETE FROM tags WHERE id = 'tag-rule-temp'`);

    // 有効のまま条件を変えず名前・優先度だけ直す保存は通る
    const renameRes = await api(`/api/support-mark-rules/${createdRule.id}?lineAccountId=acc-1`, 'PATCH', {
      name: '一時タグルール（名称変更）',
      event: 'message_received',
      priority: 2,
      manualProtectionMinutes: 0,
      condition: cond,
      isActive: true,
      expectedVersion: createdRule.version,
    });
    expect(renameRes.status).toBe(200);

    // 有効中に他店のタグ（tag-2）へ条件を変更しようとすると 422 で断る
    const crossTagActiveRes = await api(`/api/support-mark-rules/${createdRule.id}?lineAccountId=acc-1`, 'PATCH', {
      name: '一時タグルール（名称変更）',
      event: 'message_received',
      priority: 2,
      manualProtectionMinutes: 0,
      condition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-2' }] },
      isActive: true,
      expectedVersion: createdRule.version + 1,
    });
    expect(crossTagActiveRes.status).toBe(422);

    // 画面の「有効」を外して止める保存（元の condition をそのまま送る）は 200 で通り、確実に止まる
    const stopRes = await api(`/api/support-mark-rules/${createdRule.id}?lineAccountId=acc-1`, 'PATCH', {
      name: '一時タグルール（名称変更）',
      event: 'message_received',
      priority: 2,
      manualProtectionMinutes: 0,
      condition: cond,
      isActive: false,
      expectedVersion: createdRule.version + 1,
    });
    expect(stopRes.status).toBe(200);
    const stoppedBody = (await stopRes.json()) as { data: { isActive: boolean; version: number } };
    expect(stoppedBody.data.isActive).toBe(false);

    // 止まったままでも他店のタグ（tag-2）へ条件を変更する保存は 422 で断る
    const crossTagStoppedRes = await api(`/api/support-mark-rules/${createdRule.id}?lineAccountId=acc-1`, 'PATCH', {
      name: '一時タグルール（名称変更）',
      event: 'message_received',
      priority: 2,
      manualProtectionMinutes: 0,
      condition: { operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-2' }] },
      isActive: false,
      expectedVersion: stoppedBody.data.version,
    });
    expect(crossTagStoppedRes.status).toBe(422);

    // 止まったルールを削除済みタグのまま再び有効（isActive: true）に戻そうとすると 422 で断る
    const reactivateRes = await api(`/api/support-mark-rules/${createdRule.id}?lineAccountId=acc-1`, 'PATCH', {
      name: '一時タグルール（名称変更）',
      event: 'message_received',
      priority: 2,
      manualProtectionMinutes: 0,
      condition: cond,
      isActive: true,
      expectedVersion: stoppedBody.data.version,
    });
    expect(reactivateRes.status).toBe(422);
  });

  it('予約中（scheduled）の配信で参照タグが消えた後、本人確認を通した題だけの修正は 200 で通り、予約日時の変更や条件変更は 422 で断る', async () => {
    const rawSessionToken = 'stepup-session-token-1';
    const tokenHash = await sha256Hex(rawSessionToken);
    const nowIso = new Date().toISOString();
    run(
      `INSERT INTO admin_sessions (token_hash, staff_id, expires_at, step_up_at)
       VALUES (?, 'owner-1', '2029-01-01T00:00:00.000Z', ?)`,
      tokenHash,
      nowIso,
    );

    run(
      `INSERT INTO broadcasts (id, title, message_type, message_content, target_type, segment_conditions, status, scheduled_at, line_account_id, lock_version)
       VALUES ('bc-sched-stale', '予約中の元題名', 'text', '予約本文', 'segment', ?, 'scheduled', '2027-05-01T10:00:00.000Z', 'acc-1', 1)`,
      JSON.stringify({ operator: 'AND', rules: [{ type: 'tag_exists', value: 'tag-deleted-999' }] }),
    );

    const sessionHeaders = {
      Authorization: `Bearer lh_session:${rawSessionToken}`,
      'Content-Type': 'application/json',
    };

    // 本人確認を通過した上で、題だけを直す保存は 200 で通る
    const titleOnlyRes = await app().request(
      '/api/broadcasts/bc-sched-stale?account_id=acc-1',
      {
        method: 'PUT',
        headers: sessionHeaders,
        body: JSON.stringify({ expectedVersion: 1, title: '予約中の新しい題名' }),
      },
      env(),
    );
    expect(titleOnlyRes.status).toBe(200);
    const updatedRow = testDb.raw.prepare(`SELECT title, status, lock_version FROM broadcasts WHERE id = 'bc-sched-stale'`).get() as {
      title: string;
      status: string;
      lock_version: number;
    };
    expect(updatedRow).toEqual({ title: '予約中の新しい題名', status: 'scheduled', lock_version: 2 });

    // 同じ予約配信で予約日時を変更しようとすると 422 で断る
    const rescheduleRes = await app().request(
      '/api/broadcasts/bc-sched-stale?account_id=acc-1',
      {
        method: 'PUT',
        headers: sessionHeaders,
        body: JSON.stringify({ expectedVersion: 2, scheduledAt: '2027-06-01T10:00:00.000Z' }),
      },
      env(),
    );
    expect(rescheduleRes.status).toBe(422);
  });
});
