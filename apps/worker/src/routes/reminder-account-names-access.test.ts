/** 所属名は閲覧できるリマインダだけに返す。認証・担当範囲・SQLを差し替えず、実routeで境界を確かめる。 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import { authMiddleware } from '../middleware/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { reminders } from './reminders.js';

const FOREIGN_TENANT = 'tenant-foreign';
const ACCOUNTS = [
  ['account-a', '閲覧できる店舗', DEFAULT_TENANT_ID],
  ['account-b', '担当外の店舗', DEFAULT_TENANT_ID],
  ['account-foreign', '別統括の店舗', FOREIGN_TENANT],
] as const;
const LIST_PATHS = ['/api/reminders', '/api/reminders?page=1&limit=20'] as const;

type ReminderItem = {
  id: string;
  lineAccountId: string | null;
  lineAccount: { id: string; name: string | null } | null;
};
type ListBody = { success: boolean; data: ReminderItem[] | { items: ReminderItem[]; total: number } };
let sqlite: SqliteD1;
let app: Hono<Env>;

function get(path: string, key?: string) {
  return app.request(path, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  }, { DB: sqlite.db } as Env['Bindings']);
}

beforeEach(() => {
  sqlite = createTestD1({ loginPolicy: 'off' });
  sqlite.raw.prepare('INSERT INTO tenants (id, name) VALUES (?, ?)')
    .run(FOREIGN_TENANT, '別統括');
  for (const [id, name, tenant] of ACCOUNTS) {
    sqlite.raw.prepare(`INSERT INTO line_accounts
      (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
      VALUES (?, ?, ?, 'test-token', 'test-secret', ?)`)
      .run(id, `channel-${id}`, name, tenant);
    sqlite.raw.prepare(`INSERT INTO reminders (id, name, line_account_id)
      VALUES (?, '予約の案内', ?)`)
      .run(`reminder-${id}`, id);
  }
  sqlite.raw.prepare(`INSERT INTO reminders (id, name, line_account_id)
    VALUES ('reminder-unassigned', '所属のない案内', NULL)`).run();

  const insertStaff = sqlite.raw.prepare(`INSERT INTO staff_members
    (id, name, role, api_key, tenant_id, account_scope, access_level, permission_keys, view_permission_keys)
    VALUES (?, '試験担当', ?, ?, ?, ?, ?, ?, ?)`);
  insertStaff.run('foreign-owner', 'owner', 'key-foreign-owner', FOREIGN_TENANT, 'all', 'full', '[]', '[]');
  insertStaff.run('viewer-noperm', 'staff', 'key-viewer-noperm', DEFAULT_TENANT_ID, 'accounts', 'read_only', '[]', '[]');
  insertStaff.run('owner', 'owner', 'key-owner', DEFAULT_TENANT_ID, 'all', 'full', '[]', '[]');
  insertStaff.run('staff-a', 'staff', 'key-a', DEFAULT_TENANT_ID, 'accounts', 'full', '["/reminders"]', '[]');
  insertStaff.run('viewer-a', 'staff', 'key-viewer', DEFAULT_TENANT_ID, 'accounts', 'read_only', '[]', '["/reminders"]');
  insertStaff.run('no-permission', 'staff', 'key-noperm', DEFAULT_TENANT_ID, 'all', 'full', '[]', '[]');
  insertStaff.run('empty-scope', 'staff', 'key-empty', DEFAULT_TENANT_ID, 'accounts', 'full', '["/reminders"]', '[]');
  for (const staffId of ['staff-a', 'viewer-a']) {
    sqlite.raw.prepare(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at)
      VALUES (?, 'account-a', '2026-12-01T00:00:00.000Z')`).run(staffId);
    // 別統括のアカウントを誤って割り当てても、統括の境界は広がらない。
    sqlite.raw.prepare(`INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at)
      VALUES (?, 'account-foreign', '2026-12-01T00:00:00.000Z')`).run(staffId);
  }
  app = new Hono<Env>();
  app.use('*', authMiddleware);
  app.route('/', reminders);
});

afterEach(() => sqlite.raw.close());

async function expectVisibleList(path: string, key: string, accountIds: string[], unassigned = false) {
  const response = await get(path, key);
  expect(response.status).toBe(200);
  const body = await response.json() as ListBody;
  expect(body.success).toBe(true);
  const items = Array.isArray(body.data) ? body.data : body.data.items;
  const expected: ReminderItem[] = accountIds.map(id => ({
    id: `reminder-${id}`,
    lineAccountId: id,
    lineAccount: { id, name: ACCOUNTS.find(account => account[0] === id)![1] },
  }));
  if (unassigned) expected.push({ id: 'reminder-unassigned', lineAccountId: null, lineAccount: null });
  expect(items.map(({ id, lineAccountId, lineAccount }) => ({ id, lineAccountId, lineAccount }))
    .sort((a, b) => a.id.localeCompare(b.id)))
    .toEqual(expected.sort((a, b) => a.id.localeCompare(b.id)));
  if (!Array.isArray(body.data)) expect(body.data.total).toBe(expected.length);
  const text = JSON.stringify(body);
  for (const [id, name] of ACCOUNTS) {
    if (!accountIds.includes(id)) {
      expect(text).not.toContain(id);
      expect(text).not.toContain(name);
    }
  }
}

async function expectDenied(path: string, key: string | undefined, status: number) {
  const response = await get(path, key);
  expect(response.status).toBe(status);
  const body = await response.json() as { success: boolean; data?: unknown };
  expect(body.success).toBe(false);
  expect(body.data).toBeUndefined();
  const text = JSON.stringify(body);
  for (const [id, name] of ACCOUNTS) {
    expect(text).not.toContain(id);
    expect(text).not.toContain(name);
  }
  expect(text).not.toContain('lineAccount');
}

describe.each(LIST_PATHS)('リマインダ所属名の一覧 %s', path => {
  test.each(['key-a', 'key-viewer'])('担当範囲の名前だけ返す（%s）', async key => {
    await expectVisibleList(path, key, ['account-a']);
    await expectVisibleList(`${path}${path.includes('?') ? '&' : '?'}lineAccountId=account-a`, key, ['account-a']);
  });

  test('ownerにも別統括の所属名を返さず、所属なしはnullになる', async () => {
    await expectVisibleList(path, 'key-owner', ['account-a', 'account-b'], true);
    await expectDenied(`${path}${path.includes('?') ? '&' : '?'}lineAccountId=account-foreign`, 'key-owner', 404);
  });

  test('別統括からも自統括の所属名だけ取得でき、既定統括と所属なしは見えない', async () => {
    await expectVisibleList(path, 'key-foreign-owner', ['account-foreign']);
    for (const id of ['account-a', 'account-b']) {
      await expectDenied(`${path}${path.includes('?') ? '&' : '?'}lineAccountId=${id}`, 'key-foreign-owner', 404);
    }
  });

  test('割当が空なら名前を1件も返さない', async () => {
    await expectVisibleList(path, 'key-empty', []);
  });

  test.each(['key-a', 'key-viewer'])('担当外・別統括を明示しても名前を返さない（%s）', async key => {
    for (const id of ['account-b', 'account-foreign']) {
      await expectDenied(`${path}${path.includes('?') ? '&' : '?'}lineAccountId=${id}`, key, 404);
    }
  });

  test('機能の権限なしは403、未認証は401で名前を返さない', async () => {
    await expectDenied(path, 'key-noperm', 403);
    await expectDenied(path, 'key-viewer-noperm', 403);
    await expectDenied(path, undefined, 401);
  });
});

describe('リマインダ所属名の詳細', () => {
  test.each(['key-owner', 'key-a', 'key-viewer'])('閲覧できる所属名を返す（%s）', async key => {
    const response = await get('/api/reminders/reminder-account-a', key);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ success: true, data: {
      id: 'reminder-account-a', lineAccountId: 'account-a',
      lineAccount: { id: 'account-a', name: '閲覧できる店舗' },
    } });
    for (const [id, name] of ACCOUNTS.slice(1)) {
      expect(JSON.stringify(body)).not.toContain(id);
      expect(JSON.stringify(body)).not.toContain(name);
    }
  });

  test.each(['key-a', 'key-viewer', 'key-empty'])('担当外・別統括・所属なし・不存在から名前を取得できない（%s）', async key => {
    const hiddenIds = key === 'key-empty'
      ? ['account-a', 'account-b', 'account-foreign', 'unassigned', 'missing']
      : ['account-b', 'account-foreign', 'unassigned', 'missing'];
    for (const id of hiddenIds) {
      await expectDenied(`/api/reminders/reminder-${id}`, key, 404);
    }
  });

  test('ownerも別統括を拒否され、所属なしには名前を付けない', async () => {
    await expectDenied('/api/reminders/reminder-account-foreign', 'key-owner', 404);
    const response = await get('/api/reminders/reminder-unassigned', 'key-owner');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { lineAccountId: null, lineAccount: null } });
  });

  test('別統括のownerは自統括を読めるが、既定統括と所属なしの詳細を取得できない', async () => {
    const response = await get('/api/reminders/reminder-account-foreign', 'key-foreign-owner');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ success: true, data: {
      lineAccountId: 'account-foreign', lineAccount: { id: 'account-foreign', name: '別統括の店舗' },
    } });
    for (const [id, name] of ACCOUNTS.slice(0, 2)) {
      expect(JSON.stringify(body)).not.toContain(id);
      expect(JSON.stringify(body)).not.toContain(name);
    }
    for (const id of ['account-a', 'account-b', 'unassigned']) {
      await expectDenied(`/api/reminders/reminder-${id}`, 'key-foreign-owner', 404);
    }
  });

  test('機能の権限なしは403、未認証は401で名前を返さない', async () => {
    await expectDenied('/api/reminders/reminder-account-a', 'key-noperm', 403);
    await expectDenied('/api/reminders/reminder-account-a', 'key-viewer-noperm', 403);
    await expectDenied('/api/reminders/reminder-account-a', undefined, 401);
  });
});
