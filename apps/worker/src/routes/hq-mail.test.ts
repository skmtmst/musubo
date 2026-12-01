import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authMiddleware } from '../middleware/auth.js';
import { _resetVisibleLineAccountScopeCacheForTest } from '../services/account-access.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { chats } from './chats.js';
import { hqMail } from './hq-mail.js';
import { supportInbox } from './support-inbox.js';

const NOW = Date.parse('2026-09-13T12:00:00.000Z');
const SECRET_BODY_A = '統括だけが見られる共有問い合わせの本文A';
const SECRET_BODY_B = '別の共有スレッド専用の本文B';

let db: SqliteD1;

function createApp() {
  const app = new Hono<Env>();
  app.use('/api/*', authMiddleware);
  app.route('/', hqMail);
  app.route('/', supportInbox);
  app.route('/', chats);
  return app;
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
  _resetVisibleLineAccountScopeCacheForTest();
  db = createTestD1();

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
