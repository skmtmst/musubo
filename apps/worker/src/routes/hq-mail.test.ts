import http from 'node:http';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../index.js';
import { canReadHqSharedEmail } from '../lib/hq-mail-access.js';
import { authMiddleware } from '../middleware/auth.js';
import { _resetVisibleLineAccountScopeCacheForTest, getVisibleLineAccountScope } from '../services/account-access.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { chats } from './chats.js';
import { EMPTY_INBOX_SAVED_VIEW_CONDITIONS } from './chats-definition.js';
import { dashboard } from './dashboard.js';
import { hqMail } from './hq-mail.js';
import { countInboxSavedViewMatches } from './inbox-saved-view-matches.js';
import { supportInbox } from './support-inbox.js';

const NOW = Date.parse('2026-09-13T12:00:00.000Z');
const SECRET_BODY_A = '統括だけが見られる共有問い合わせの本文A';
const SECRET_BODY_B = '別の共有スレッド専用の本文B';

let db: SqliteD1;
let executedSql: string[] = [];

function createApp() {
  const app = new Hono<Env>();
  app.use('/api/*', authMiddleware);
  app.route('/', hqMail);
  app.route('/', supportInbox);
  app.route('/', chats);
  app.route('/', dashboard);
  return app;
}

function trackPreparedSql(database: D1Database) {
  const originalPrepare = database.prepare.bind(database);
  database.prepare = ((query: string) => {
    executedSql.push(query);
    return originalPrepare(query);
  }) as D1Database['prepare'];
}

type StaffSeed = {
  id: string;
  apiKey: string;
  role: 'owner' | 'admin' | 'staff';
  accountScope?: 'all' | 'accounts';
  assignedLineAccountId?: string | null;
  accessLevel?: 'full' | 'read_only';
  roleBundle?: string | null;
  permissionKeys?: string[];
  tenantId?: string;
  isActive?: number;
  scopedAccountIds?: string[];
};

function seedStaff(staff: StaffSeed) {
  db.raw.prepare(`
    INSERT INTO staff_members
      (id, name, api_key, role, account_scope, assigned_line_account_id, access_level, role_bundle, permission_keys, tenant_id, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    staff.id,
    staff.id,
    staff.apiKey,
    staff.role,
    staff.accountScope ?? 'all',
    staff.assignedLineAccountId ?? null,
    staff.accessLevel ?? 'full',
    staff.roleBundle ?? null,
    JSON.stringify(staff.permissionKeys ?? []),
    staff.tenantId ?? DEFAULT_TENANT_ID,
    staff.isActive ?? 1,
  );
  for (const accountId of staff.scopedAccountIds ?? []) {
    db.raw.prepare(`
      INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at)
      VALUES (?, ?, ?)
    `).run(staff.id, accountId, new Date(NOW).toISOString());
  }
}

function seedThread(options: {
  id: string;
  subject: string;
  body: string;
  status: 'unread' | 'in_progress' | 'on_hold' | 'resolved';
  ageMinutes: number;
  hasOutgoingAfter?: boolean;
}) {
  const incomingAt = new Date(NOW - options.ageMinutes * 60_000).toISOString();
  const outgoingAt = options.hasOutgoingAfter
    ? new Date(NOW - Math.max(1, options.ageMinutes - 10) * 60_000).toISOString()
    : null;
  const lastAt = outgoingAt ?? incomingAt;

  db.raw.prepare(`
    INSERT INTO support_email_threads
      (id, customer_email, customer_name, subject, normalized_subject, status, revision,
       last_message_at, last_incoming_at, last_outgoing_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
  `).run(
    options.id,
    `${options.id}@example.test`,
    `顧客-${options.id}`,
    options.subject,
    options.subject,
    options.status,
    lastAt,
    incomingAt,
    outgoingAt,
    incomingAt,
    lastAt,
  );

  db.raw.prepare(`
    INSERT INTO support_email_messages
      (id, thread_id, direction, sender_email, recipient_email, subject, body_text, created_at)
    VALUES (?, ?, 'incoming', ?, 'support@example.test', ?, ?, ?)
  `).run(`msg-in-${options.id}`, options.id, `${options.id}@example.test`, options.subject, options.body, incomingAt);

  if (outgoingAt) {
    db.raw.prepare(`
      INSERT INTO support_email_messages
        (id, thread_id, direction, sender_email, recipient_email, subject, body_text, created_at)
      VALUES (?, ?, 'outgoing', 'support@example.test', ?, ?, '返信済みの本文', ?)
    `).run(`msg-out-${options.id}`, options.id, `${options.id}@example.test`, `Re: ${options.subject}`, outgoingAt);
  }
}

function requestWithKey(
  apiKey: string,
  path: string,
  init: { method?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
  };
  const method = init.method ?? 'GET';
  let body: string | undefined;
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  return createApp().request(
    path,
    { method, headers, body },
    { DB: db.db } as Env['Bindings'],
  );
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
    JSON.stringify({ type: 'limited', value: 1000, totalUsage: 10 }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  ));
  _resetVisibleLineAccountScopeCacheForTest();
  executedSql = [];
  db = createTestD1();
  trackPreparedSql(db.db);

  db.raw.exec(`
    INSERT INTO tenants (id, name) VALUES ('tenant-other', '別の統括');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
    VALUES
      ('account-a', 'ch-a', '本店', 'tok-a', 'sec-a', '${DEFAULT_TENANT_ID}'),
      ('account-other', 'ch-o', '他社店', 'tok-o', 'sec-o', 'tenant-other');
  `);

  // 統括権限ありのメンバー
  seedStaff({ id: 'hq-owner', apiKey: 'key-hq-owner', role: 'owner', accountScope: 'all' });
  seedStaff({ id: 'hq-admin', apiKey: 'key-hq-admin', role: 'admin', accountScope: 'all' });
  seedStaff({
    id: 'hq-operator',
    apiKey: 'key-hq-operator',
    role: 'staff',
    roleBundle: 'hq_operator',
    accountScope: 'all',
  });
  seedStaff({
    id: 'hq-viewer',
    apiKey: 'key-hq-viewer',
    role: 'staff',
    roleBundle: 'hq_viewer',
    accessLevel: 'read_only',
    accountScope: 'all',
  });

  // 統括権限のないメンバー
  seedStaff({
    id: 'store-owner',
    apiKey: 'key-store-owner',
    role: 'owner',
    accountScope: 'accounts',
    scopedAccountIds: ['account-a'],
  });
  seedStaff({
    id: 'store-admin',
    apiKey: 'key-store-admin',
    role: 'admin',
    accountScope: 'accounts',
    scopedAccountIds: ['account-a'],
  });
  seedStaff({
    id: 'store-staff',
    apiKey: 'key-store-staff',
    role: 'staff',
    accountScope: 'accounts',
    permissionKeys: ['/chats'],
    scopedAccountIds: ['account-a'],
  });
  seedStaff({
    id: 'store-readonly',
    apiKey: 'key-store-readonly',
    role: 'staff',
    accountScope: 'accounts',
    accessLevel: 'read_only',
    permissionKeys: ['/chats'],
    scopedAccountIds: ['account-a'],
  });
  seedStaff({
    id: 'plain-staff',
    apiKey: 'key-plain-staff',
    role: 'staff',
    accountScope: 'all',
    permissionKeys: ['/chats'],
  });
  seedStaff({
    id: 'assigned-owner',
    apiKey: 'key-assigned-owner',
    role: 'owner',
    accountScope: 'all',
    assignedLineAccountId: 'account-a',
  });
  seedStaff({
    id: 'other-tenant-owner',
    apiKey: 'key-other-tenant',
    role: 'owner',
    accountScope: 'all',
    tenantId: 'tenant-other',
  });

  // 共有メールを状態別に投入する（未対応1・対応中1・保留1・完了1）
  seedThread({
    id: 'thread-unread',
    subject: '未対応の共有相談',
    body: SECRET_BODY_A,
    status: 'unread',
    ageMinutes: 90,
  });
  seedThread({
    id: 'thread-progress',
    subject: '対応中の共有相談',
    body: SECRET_BODY_B,
    status: 'in_progress',
    ageMinutes: 30,
  });
  seedThread({
    id: 'thread-hold',
    subject: '保留の共有相談',
    body: '保留中の本文',
    status: 'on_hold',
    ageMinutes: 120,
    hasOutgoingAfter: true,
  });
  seedThread({
    id: 'thread-resolved',
    subject: '完了済みの共有相談',
    body: '完了済みの本文',
    status: 'resolved',
    ageMinutes: 200,
    hasOutgoingAfter: true,
  });
});

afterEach(() => {
  db.raw.close();
  vi.restoreAllMocks();
});

describe('統括専用の共有メール API のサーバー認可', () => {
  it.each([
    ['店舗限定オーナー', 'key-store-owner'],
    ['店舗限定管理者', 'key-store-admin'],
    ['店舗スタッフ（/chats権限あり）', 'key-store-staff'],
    ['通常スタッフ（/chats権限あり・非統括）', 'key-plain-staff'],
    ['店舗割り当て済みオーナー', 'key-assigned-owner'],
    ['別統括のオーナー', 'key-other-tenant'],
  ] as const)('%s が /api/hq/mail を直接呼ぶと全エンドポイントが 403 になり本文も件数も返らない', async (_label, apiKey) => {
    const calls: Array<[string, string, unknown?]> = [
      ['GET', '/api/hq/mail'],
      ['GET', '/api/hq/mail/counts'],
      ['GET', '/api/hq/mail/operators'],
      ['GET', '/api/hq/mail/threads/thread-unread'],
      ['GET', '/api/hq/mail/threads/thread-unread/events'],
      ['POST', '/api/hq/mail/threads/thread-unread/read', {}],
      ['POST', '/api/hq/mail/read-all', {}],
      ['PATCH', '/api/hq/mail/threads/thread-unread/status', { status: 'resolved', revision: 1 }],
      ['PATCH', '/api/hq/mail/threads/thread-unread/assignee', { staffId: 'hq-owner', revision: 1 }],
      ['PATCH', '/api/hq/mail/threads/thread-unread/notes', { notes: '不正メモ', revision: 1 }],
      ['POST', '/api/hq/mail/threads/thread-unread/reply', { bodyText: '不正返信', revision: 1 }],
    ];

    for (const [method, path, body] of calls) {
      const res = await requestWithKey(apiKey, path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(403);
      const raw = await res.text();
      expect(raw).not.toContain(SECRET_BODY_A);
      expect(raw).not.toContain(SECRET_BODY_B);
      expect(raw).not.toContain('未対応の共有相談');
    }
  });

  it('統括の閲覧専用メンバーは一覧・件数・本文を読めるが、更新操作はすべて 403 になる', async () => {
    const listRes = await requestWithKey('key-hq-viewer', '/api/hq/mail?status=all');
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json() as { data: { items: Array<{ threadId: string }> } };
    expect(listBody.data.items.map((item) => item.threadId)).toHaveLength(4);

    const countsRes = await requestWithKey('key-hq-viewer', '/api/hq/mail/counts');
    expect(countsRes.status).toBe(200);

    const detailRes = await requestWithKey('key-hq-viewer', '/api/hq/mail/threads/thread-unread');
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json() as { data: { messages: Array<{ body_text: string }> } };
    expect(detailBody.data.messages.map((m) => m.body_text)).toEqual([SECRET_BODY_A]);

    const writeCalls: Array<[string, string, unknown]> = [
      ['POST', '/api/hq/mail/threads/thread-unread/read', {}],
      ['POST', '/api/hq/mail/read-all', {}],
      ['PATCH', '/api/hq/mail/threads/thread-unread/status', { status: 'resolved', revision: 1 }],
      ['PATCH', '/api/hq/mail/threads/thread-unread/assignee', { staffId: 'hq-owner', revision: 1 }],
      ['PATCH', '/api/hq/mail/threads/thread-unread/notes', { notes: '閲覧者メモ', revision: 1 }],
      ['POST', '/api/hq/mail/threads/thread-unread/reply', { bodyText: '閲覧者返信', revision: 1 }],
    ];
    for (const [method, path, body] of writeCalls) {
      const res = await requestWithKey('key-hq-viewer', path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it.each([
    ['統括オーナー', 'key-hq-owner'],
    ['統括管理者', 'key-hq-admin'],
    ['統括担当者', 'key-hq-operator'],
  ] as const)('%s は一覧・件数・本文取得と状態・メモ更新ができる', async (_label, apiKey) => {
    const listRes = await requestWithKey(apiKey, '/api/hq/mail?status=all');
    expect(listRes.status).toBe(200);

    const detailRes = await requestWithKey(apiKey, '/api/hq/mail/threads/thread-unread');
    expect(detailRes.status).toBe(200);

    const notesRes = await requestWithKey(apiKey, '/api/hq/mail/threads/thread-unread/notes', {
      method: 'PATCH',
      body: { notes: '確認済み', revision: 1 },
    });
    expect(notesRes.status).toBe(200);
  });
});

describe('店舗受信箱（/chats 系 API）の権限を広げない', () => {
  it('統括オーナーでも店を指定した一覧・件数には共有メールを混ぜない', async () => {
    const inboxRes = await requestWithKey('key-hq-owner', '/api/support/inbox?channel=email&status=all&account_id=account-a');
    expect(inboxRes.status).toBe(200);
    const inboxBody = await inboxRes.json() as { data: { items: unknown[]; summary: { email: number } } };
    expect(inboxBody.data.items).toEqual([]);
    expect(inboxBody.data.summary.email).toBe(0);

    const quickRes = await requestWithKey('key-hq-owner', '/api/chats/quick-counts?channel=email&lineAccountId=account-a');
    expect(quickRes.status).toBe(200);
    const quickBody = await quickRes.json() as { data: { all: number; reply: number; overdue: number } };
    expect(quickBody.data).toMatchObject({ all: 0, reply: 0, overdue: 0 });
  });

  it.each([
    ['店舗スタッフ', 'key-store-staff'],
    ['通常スタッフ（非統括）', 'key-plain-staff'],
  ] as const)('%s は account_id を外して /api/support/* や /api/chats/quick-counts を呼んでも共有メールの件数と本文を得られない', async (_label, apiKey) => {
    const inboxRes = await requestWithKey(apiKey, '/api/support/inbox?channel=email&status=all');
    expect(inboxRes.status).toBe(200);
    const inboxText = await inboxRes.text();
    expect(inboxText).not.toContain(SECRET_BODY_A);
    expect(JSON.parse(inboxText).data.items).toEqual([]);

    const summaryRes = await requestWithKey(apiKey, '/api/support/summary');
    expect(summaryRes.status).toBe(200);
    expect((await summaryRes.json() as { data: { email: number; emailUnread: number } }).data)
      .toMatchObject({ email: 0, emailUnread: 0 });

    const quickRes = await requestWithKey(apiKey, '/api/chats/quick-counts?channel=email');
    expect(quickRes.status).toBe(200);
    expect((await quickRes.json() as { data: { all: number; reply: number; overdue: number } }).data)
      .toMatchObject({ all: 0, reply: 0, overdue: 0 });

    const threadRes = await requestWithKey(apiKey, '/api/support/email/threads/thread-unread');
    expect(threadRes.status).toBe(403);
    expect(await threadRes.text()).not.toContain(SECRET_BODY_A);
  });
});

describe('件数と本文の範囲', () => {
  it('/api/hq/mail/counts は状態別・要返信・1時間以上待ちの件数を正確に返し、状態更新に追随する', async () => {
    const beforeRes = await requestWithKey('key-hq-owner', '/api/hq/mail/counts');
    expect(beforeRes.status).toBe(200);
    const before = (await beforeRes.json() as { data: unknown }).data;
    expect(before).toEqual({
      all: 4,
      reply: 1,
      overdue: 1,
      byStatus: {
        unread: 1,
        in_progress: 1,
        on_hold: 1,
        resolved: 1,
      },
    });

    const filteredRes = await requestWithKey('key-hq-owner', '/api/hq/mail/counts?q=未対応の共有相談');
    expect(filteredRes.status).toBe(200);
    expect((await filteredRes.json() as { data: unknown }).data).toEqual({
      all: 1,
      reply: 1,
      overdue: 1,
      byStatus: {
        unread: 1,
        in_progress: 0,
        on_hold: 0,
        resolved: 0,
      },
    });

    const patchRes = await requestWithKey('key-hq-owner', '/api/hq/mail/threads/thread-unread/status', {
      method: 'PATCH',
      body: { status: 'resolved', revision: 1 },
    });
    expect(patchRes.status).toBe(200);

    const afterRes = await requestWithKey('key-hq-owner', '/api/hq/mail/counts');
    expect(afterRes.status).toBe(200);
    expect((await afterRes.json() as { data: unknown }).data).toEqual({
      all: 4,
      reply: 0,
      overdue: 0,
      byStatus: {
        unread: 0,
        in_progress: 1,
        on_hold: 1,
        resolved: 2,
      },
    });
  });

  it('スレッド詳細の本文は指定したスレッドの分だけを返し、他スレッドの本文を混ぜない', async () => {
    const resA = await requestWithKey('key-hq-owner', '/api/hq/mail/threads/thread-unread');
    expect(resA.status).toBe(200);
    const bodyA = await resA.text();
    expect(bodyA).toContain(SECRET_BODY_A);
    expect(bodyA).not.toContain(SECRET_BODY_B);

    const resB = await requestWithKey('key-hq-owner', '/api/hq/mail/threads/thread-progress');
    expect(resB.status).toBe(200);
    const bodyB = await resB.text();
    expect(bodyB).toContain(SECRET_BODY_B);
    expect(bodyB).not.toContain(SECRET_BODY_A);
  });
});

function seedLineConversation(friendId: string, accountId: string, displayName: string, content: string) {
  const at = new Date(NOW - 15 * 60_000).toISOString();
  db.raw.prepare('INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES (?, ?, ?, ?)')
    .run(friendId, `line-${friendId}`, displayName, accountId);
  db.raw.prepare(`INSERT INTO chats (id, friend_id, status, last_message_at, created_at, updated_at)
    VALUES (?, ?, 'unread', ?, ?, ?)`)
    .run(`chat-${friendId}`, friendId, at, at, at);
  db.raw.prepare(`INSERT INTO messages_log (id, friend_id, direction, message_type, content, created_at)
    VALUES (?, ?, 'incoming', 'text', ?, ?)`)
    .run(`m-${friendId}`, friendId, content, at);
}

describe('保存した検索（/api/inbox/saved-views）の共有メール件数境界', () => {
  it('権限の無い普通のスタッフで、保存した検索の件数に共有メールが入らない', async () => {
    seedLineConversation('friend-a', 'account-a', '店舗顧客A', '店舗のLINE相談');

    const createAll = await requestWithKey('key-plain-staff', '/api/inbox/saved-views?lineAccountId=account-a', {
      method: 'POST',
      body: {
        name: 'すべての会話',
        conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['line', 'email'] },
      },
    });
    expect(createAll.status).toBe(201);

    const createMailOnly = await requestWithKey('key-plain-staff', '/api/inbox/saved-views?lineAccountId=account-a', {
      method: 'POST',
      body: {
        name: 'メールのみ',
        conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'] },
      },
    });
    expect(createMailOnly.status).toBe(201);

    const listRes = await requestWithKey('key-plain-staff', '/api/inbox/saved-views?lineAccountId=account-a');
    expect(listRes.status).toBe(200);
    const items = (await listRes.json() as { data: Array<{ name: string; matchCount: number }> }).data;
    const byName = Object.fromEntries(items.map((item) => [item.name, item.matchCount]));
    expect(byName['すべての会話']).toBe(1);
    expect(byName['メールのみ']).toBe(0);

    // 店舗未選択で集計関数を呼んでも、統括権限が無いスタッフには共有メールを含めない。
    const plainStaff = {
      id: 'plain-staff',
      name: 'plain-staff',
      role: 'staff' as const,
      hqRole: null,
      readOnly: false,
      permissionKeys: ['/chats'],
      assignedLineAccountId: null,
      tenantId: DEFAULT_TENANT_ID,
    };
    const scope = await getVisibleLineAccountScope(db.db, plainStaff);
    const direct = await countInboxSavedViewMatches(db.db, {
      lineAccountId: null,
      staffId: plainStaff.id,
      canReadSharedEmail: canReadHqSharedEmail(plainStaff, scope),
      conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'] },
    });
    expect(direct.matchCount).toBe(0);
  });

  it('権限の無い普通のスタッフが本文の語で検索しても、共有メールの件数が変わらない', async () => {
    const createHit = await requestWithKey('key-plain-staff', '/api/inbox/saved-views?lineAccountId=account-a', {
      method: 'POST',
      body: {
        name: '本文一致語',
        conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'], query: SECRET_BODY_A },
      },
    });
    expect(createHit.status).toBe(201);

    const createMiss = await requestWithKey('key-plain-staff', '/api/inbox/saved-views?lineAccountId=account-a', {
      method: 'POST',
      body: {
        name: '本文不一致語',
        conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'], query: '該当しない検索語' },
      },
    });
    expect(createMiss.status).toBe(201);

    const listRes = await requestWithKey('key-plain-staff', '/api/inbox/saved-views?lineAccountId=account-a');
    expect(listRes.status).toBe(200);
    const items = (await listRes.json() as { data: Array<{ name: string; matchCount: number }> }).data;
    const byName = Object.fromEntries(items.map((item) => [item.name, item.matchCount]));
    expect(byName['本文一致語']).toBe(0);
    expect(byName['本文不一致語']).toBe(0);
    expect(byName['本文一致語']).toBe(byName['本文不一致語']);

    const plainStaff = {
      id: 'plain-staff',
      name: 'plain-staff',
      role: 'staff' as const,
      hqRole: null,
      readOnly: false,
      permissionKeys: ['/chats'],
      assignedLineAccountId: null,
      tenantId: DEFAULT_TENANT_ID,
    };
    const scope = await getVisibleLineAccountScope(db.db, plainStaff);
    const directHit = await countInboxSavedViewMatches(db.db, {
      lineAccountId: null,
      staffId: plainStaff.id,
      canReadSharedEmail: canReadHqSharedEmail(plainStaff, scope),
      conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'], query: SECRET_BODY_A },
    });
    const directMiss = await countInboxSavedViewMatches(db.db, {
      lineAccountId: null,
      staffId: plainStaff.id,
      canReadSharedEmail: canReadHqSharedEmail(plainStaff, scope),
      conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'], query: '該当しない検索語' },
    });
    expect(directHit.matchCount).toBe(0);
    expect(directMiss.matchCount).toBe(0);
  });

  it('店を選んでいる統括で、保存した検索の件数に共有メールが混ざらない', async () => {
    seedLineConversation('friend-a', 'account-a', '店舗顧客A', '店舗のLINE相談');

    const createAll = await requestWithKey('key-hq-owner', '/api/inbox/saved-views?lineAccountId=account-a', {
      method: 'POST',
      body: {
        name: '店舗のすべて',
        conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['line', 'email'] },
      },
    });
    expect(createAll.status).toBe(201);

    const createMailOnly = await requestWithKey('key-hq-owner', '/api/inbox/saved-views?lineAccountId=account-a', {
      method: 'POST',
      body: {
        name: '店舗のメールのみ',
        conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'] },
      },
    });
    expect(createMailOnly.status).toBe(201);

    const listRes = await requestWithKey('key-hq-owner', '/api/inbox/saved-views?lineAccountId=account-a');
    expect(listRes.status).toBe(200);
    const items = (await listRes.json() as { data: Array<{ name: string; matchCount: number }> }).data;
    const byName = Object.fromEntries(items.map((item) => [item.name, item.matchCount]));
    expect(byName['店舗のすべて']).toBe(1);
    expect(byName['店舗のメールのみ']).toBe(0);
  });

  it('保存した検索の API は店の指定（lineAccountId）が無い要求を 400 で拒否する', async () => {
    for (const apiKey of ['key-hq-owner', 'key-plain-staff'] as const) {
      executedSql = [];
      const getRes = await requestWithKey(apiKey, '/api/inbox/saved-views');
      expect(getRes.status).toBe(400);
      expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

      const postRes = await requestWithKey(apiKey, '/api/inbox/saved-views', {
        method: 'POST',
        body: {
          name: '店舗未指定の検索',
          conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'] },
        },
      });
      expect(postRes.status).toBe(400);
    }
  });

  // 現行の /api/inbox/saved-views API は lineAccountId を必須としているため、
  // 店舗未選択の集計は関数単体の境界テストとして守る。
  it('集計関数の守り（現行 API は店舗指定が必須）：統括の権限があり店舗未選択のときだけ共有メールの件数と本文検索を数える', async () => {
    const hqOwner = {
      id: 'hq-owner',
      name: 'hq-owner',
      role: 'owner' as const,
      hqRole: null,
      readOnly: false,
      permissionKeys: [],
      assignedLineAccountId: null,
      tenantId: DEFAULT_TENANT_ID,
    };
    const scope = await getVisibleLineAccountScope(db.db, hqOwner);
    expect(canReadHqSharedEmail(hqOwner, scope)).toBe(true);

    const allMail = await countInboxSavedViewMatches(db.db, {
      lineAccountId: null,
      staffId: hqOwner.id,
      canReadSharedEmail: canReadHqSharedEmail(hqOwner, scope),
      conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'] },
    });
    expect(allMail.matchCount).toBe(4);

    const bodyHit = await countInboxSavedViewMatches(db.db, {
      lineAccountId: null,
      staffId: hqOwner.id,
      canReadSharedEmail: canReadHqSharedEmail(hqOwner, scope),
      conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'], query: SECRET_BODY_A },
    });
    expect(bodyHit.matchCount).toBe(1);

    const bodyMiss = await countInboxSavedViewMatches(db.db, {
      lineAccountId: null,
      staffId: hqOwner.id,
      canReadSharedEmail: canReadHqSharedEmail(hqOwner, scope),
      conditions: { ...EMPTY_INBOX_SAVED_VIEW_CONDITIONS, channels: ['email'], query: '該当しない検索語' },
    });
    expect(bodyMiss.matchCount).toBe(0);
  });
});

describe('統計・ダッシュボード API の共有メール境界（実応答と SQL 参照）', () => {
  it('/api/dashboard/organization-overview と /api/dashboard/overview で権限と店舗選択に応じた共有メール件数だけを返す', async () => {
    seedLineConversation('friend-a', 'account-a', '店舗顧客A', '店舗のLINE相談');

    // 権限の無い普通のスタッフは 403 で拒否され、共有メールを参照しない。
    executedSql = [];
    const staffRes = await requestWithKey('key-plain-staff', '/api/dashboard/organization-overview');
    expect(staffRes.status).toBe(403);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店舗割り当て済みオーナーは canSeeUnassigned が立っていても共有メール権限が無いため 0 件。
    executedSql = [];
    const assignedOwnerRes = await requestWithKey('key-assigned-owner', '/api/dashboard/organization-overview');
    expect(assignedOwnerRes.status).toBe(200);
    const assignedBody = await assignedOwnerRes.json() as {
      data: { inbox: { unanswered: number; email: { unanswered: number; inProgress: number; onHold: number; resolved: number } } };
    };
    expect(assignedBody.data.inbox.email).toEqual({ unanswered: 0, inProgress: 0, onHold: 0, resolved: 0 });
    expect(assignedBody.data.inbox.unanswered).toBe(1);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店を選んでいる統括（店舗別概要）には共有メールを混ぜない。
    executedSql = [];
    const scopedHqRes = await requestWithKey('key-hq-owner', '/api/dashboard/overview?account_id=account-a');
    expect(scopedHqRes.status).toBe(200);
    const scopedBody = await scopedHqRes.json() as {
      data: { inbox: { unanswered: number; email: { unanswered: number; inProgress: number; onHold: number; resolved: number } } };
    };
    expect(scopedBody.data.inbox.email).toEqual({ unanswered: 0, inProgress: 0, onHold: 0, resolved: 0 });
    expect(scopedBody.data.inbox.unanswered).toBe(1);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店を選んでいない統括では共有メールが件数に入る。
    executedSql = [];
    const hqRes = await requestWithKey('key-hq-owner', '/api/dashboard/organization-overview');
    expect(hqRes.status).toBe(200);
    const hqBody = await hqRes.json() as {
      data: { inbox: { unanswered: number; email: { unanswered: number; inProgress: number; onHold: number; resolved: number } } };
    };
    expect(hqBody.data.inbox.email).toEqual({ unanswered: 1, inProgress: 1, onHold: 1, resolved: 1 });
    expect(hqBody.data.inbox.unanswered).toBe(2);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(true);
  });

  it('/api/chats/stats は非統括と店舗選択中の統括で共有メールを参照せず、店舗未選択の統括だけ共有メール範囲を許可する', async () => {
    seedLineConversation('friend-a', 'account-a', '店舗顧客A', '店舗のLINE相談');

    // 権限の無い普通のスタッフ（店指定なし）では共有メールを参照しない。
    executedSql = [];
    const staffRes = await requestWithKey('key-plain-staff', '/api/chats/stats');
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.json() as { data: { waiting: number; todayByChannel: { line: number; email: number } } };
    expect(staffBody.data.waiting).toBe(1);
    expect(staffBody.data.todayByChannel.email).toBe(0);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店を選んでいる統括でも共有メールを参照しない。
    executedSql = [];
    const scopedHqRes = await requestWithKey('key-hq-owner', '/api/chats/stats?lineAccountId=account-a');
    expect(scopedHqRes.status).toBe(200);
    const scopedBody = await scopedHqRes.json() as { data: { waiting: number; todayByChannel: { line: number; email: number } } };
    expect(scopedBody.data.waiting).toBe(1);
    expect(scopedBody.data.todayByChannel.email).toBe(0);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店を選んでいない統括では共有メール範囲を許可した集計が通る。
    executedSql = [];
    const hqRes = await requestWithKey('key-hq-owner', '/api/chats/stats');
    expect(hqRes.status).toBe(200);
    const hqBody = await hqRes.json() as { data: { waiting: number } };
    expect(hqBody.data.waiting).toBe(1);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(true);
  });

  it('/api/list-stats は非統括と店舗選択中の統括で共有メールを参照せず、店舗未選択の統括だけ共有メール範囲を許可する', async () => {
    seedLineConversation('friend-a', 'account-a', '店舗顧客A', '店舗のLINE相談');

    // 権限の無い普通のスタッフは 403 で拒否される。
    executedSql = [];
    const staffRes = await requestWithKey('key-plain-staff', '/api/list-stats');
    expect(staffRes.status).toBe(403);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店舗割り当て済みオーナー（非統括）では共有メールを参照しない。
    executedSql = [];
    const assignedRes = await requestWithKey('key-assigned-owner', '/api/list-stats');
    expect(assignedRes.status).toBe(200);
    const assignedBody = await assignedRes.json() as { data: { marks: { unanswered: number } } };
    expect(assignedBody.data.marks.unanswered).toBe(1);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店を選んでいる統括でも共有メールを参照しない。
    executedSql = [];
    const scopedHqRes = await requestWithKey('key-hq-owner', '/api/list-stats?account_id=account-a');
    expect(scopedHqRes.status).toBe(200);
    const scopedBody = await scopedHqRes.json() as { data: { marks: { unanswered: number } } };
    expect(scopedBody.data.marks.unanswered).toBe(1);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(false);

    // 店を選んでいない統括では共有メール範囲を許可した集計が通る（返却値は仕様どおり LINE 側のみ）。
    executedSql = [];
    const hqRes = await requestWithKey('key-hq-owner', '/api/list-stats');
    expect(hqRes.status).toBe(200);
    const hqBody = await hqRes.json() as { data: { marks: { unanswered: number } } };
    expect(hqBody.data.marks.unanswered).toBe(1);
    expect(executedSql.some((sql) => sql.includes('support_email_threads'))).toBe(true);
  });
});

describe('本番 Worker 入口経由の /api/hq/mail 実経路認可', () => {
  let server: http.Server;
  let port = 0;

  beforeEach(async () => {
    server = http.createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (Array.isArray(v)) headers.set(k, v.join(', '));
          else if (typeof v === 'string') headers.set(k, v);
        }
        const request = new Request(`http://127.0.0.1:${port}${req.url ?? '/'}`, {
          method: req.method,
          headers,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
        });
        const response = await worker.fetch(
          request,
          { DB: db.db } as Env['Bindings'],
          { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
        );
        res.statusCode = response.status;
        response.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err));
      }
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        port = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function requestProductionHttp(
    apiKey: string,
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const payload = init.body !== undefined ? JSON.stringify(init.body) : undefined;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
        ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) } : {}),
        ...(init.headers ?? {}),
      };
      const req = http.request(
        { host: '127.0.0.1', port, path, method: init.method ?? 'GET', headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          res.on('end', () => {
            resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') });
          });
        },
      );
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  it.each([
    ['店舗オーナー', 'key-store-owner', 404],
    ['店だけの担当者', 'key-store-staff', 403],
    ['閲覧のみの担当者', 'key-store-readonly', 403],
    ['店の管理者', 'key-store-admin', 404],
    ['全店舗参照だが非統括の担当者', 'key-plain-staff', 403],
  ])('%s は本番 Worker 入口の HTTP 経由でも /api/hq/mail* が 403、旧 /api/support/email/* も拒否され中身を受け取らない', async (_label, apiKey, legacyStatus) => {
    const hqReadPaths = [
      '/api/hq/mail/counts',
      '/api/hq/mail',
      '/api/hq/mail/operators',
      '/api/hq/mail/threads/thread-unread',
      '/api/hq/mail/threads/thread-unread/events',
    ];
    for (const path of hqReadPaths) {
      const res = await requestProductionHttp(apiKey, path);
      expect(res.status, path).toBe(403);
      expect(res.text, path).not.toContain(SECRET_BODY_A);
      expect(res.text, path).not.toContain('未対応の共有相談');
      expect(res.text, path).not.toContain('"byStatus"');
      expect(res.text, path).not.toContain('"items"');
      expect(res.text, path).not.toContain('hq-owner');
    }

    const legacyReadPaths = [
      '/api/support/email/threads/thread-unread',
      '/api/support/email/threads/thread-unread/events',
    ];
    for (const path of legacyReadPaths) {
      const res = await requestProductionHttp(apiKey, path);
      expect(res.status, path).toBe(legacyStatus);
      expect(res.text, path).not.toContain(SECRET_BODY_A);
      expect(res.text, path).not.toContain('未対応の共有相談');
      expect(res.text, path).not.toContain('"items"');
    }

    const writeChecks: Array<{ method: string; path: string; body?: unknown; headers?: Record<string, string> }> = [
      { method: 'POST', path: '/api/support/email/threads/thread-unread/read', body: {} },
      { method: 'POST', path: '/api/support/email/read-all', body: {} },
      { method: 'PATCH', path: '/api/support/email/threads/thread-unread/status', body: { status: 'resolved', expectedRevision: 1 } },
      { method: 'PATCH', path: '/api/support/email/threads/thread-unread/assignee', body: { assignedStaffId: null, expectedRevision: 1 } },
      { method: 'PATCH', path: '/api/support/email/threads/thread-unread/notes', body: { notes: 'ng', expectedRevision: 1 } },
      {
        method: 'POST',
        path: '/api/support/email/threads/thread-unread/reply',
        headers: { 'Idempotency-Key': `legacy-block-${apiKey}` },
        body: { body: 'ng' },
      },
    ];
    for (const req of writeChecks) {
      const res = await requestProductionHttp(apiKey, req.path, { method: req.method, body: req.body, headers: req.headers });
      expect(res.status, `${req.method} ${req.path}`).toBe(legacyStatus);
      expect(res.text, `${req.method} ${req.path}`).not.toContain(SECRET_BODY_A);
    }
  });

  it('統括メンバーは本番 Worker 入口の HTTP 経由で件数・一覧・本文を取得でき、閲覧のみは返信が 403 になる', async () => {
    for (const apiKey of ['key-hq-owner', 'key-hq-operator', 'key-hq-viewer']) {
      const countsRes = await requestProductionHttp(apiKey, '/api/hq/mail/counts');
      expect(countsRes.status, `${apiKey} counts`).toBe(200);
      const countsJson = JSON.parse(countsRes.text) as { data: { all: number; byStatus: { unread: number } } };
      expect(countsJson.data.all).toBe(4);
      expect(countsJson.data.byStatus.unread).toBe(1);

      const listRes = await requestProductionHttp(apiKey, '/api/hq/mail');
      expect(listRes.status, `${apiKey} list`).toBe(200);
      const listJson = JSON.parse(listRes.text) as { data: { items: Array<{ threadId: string }> } };
      expect(listJson.data.items.map((item) => item.threadId)).toContain('thread-unread');

      const detailRes = await requestProductionHttp(apiKey, '/api/hq/mail/threads/thread-unread');
      expect(detailRes.status, `${apiKey} detail`).toBe(200);
      expect(detailRes.text).toContain(SECRET_BODY_A);
      expect(detailRes.text).not.toContain(SECRET_BODY_B);
    }

    const viewerReply = await requestProductionHttp('key-hq-viewer', '/api/hq/mail/threads/thread-unread/reply', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'hq-viewer-blocked-1' },
      body: { body: '閲覧のみは送れない' },
    });
    expect(viewerReply.status).toBe(403);
  });
});
