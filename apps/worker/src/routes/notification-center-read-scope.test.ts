import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { Hono } from 'hono';
import type { BulkSnapshotScope } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { _resetVisibleLineAccountScopeCacheForTest } from '../services/account-access.js';
import { notificationCenter } from './notification-center.js';

let db: SqliteD1;

beforeEach(() => {
  _resetVisibleLineAccountScopeCacheForTest();
  db = createTestD1();
  db.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
    VALUES ('account-a', 'channel-a', '本店', 'token', 'secret', NULL),
           ('account-b', 'channel-b', '支店', 'token', 'secret', NULL)`).run();
  db.raw.prepare(`INSERT INTO staff_members (id, name, role, api_key, account_scope)
    VALUES ('staff-a', 'staff-a', 'owner', 'key-a', 'all'),
           ('staff-b', 'staff-b', 'owner', 'key-b', 'all')`).run();
});

afterEach(() => {
  db.raw.close();
});

function createApp(actor = 'staff-a', role: 'owner' | 'staff' = 'owner') {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', { id: actor, name: actor, role, readOnly: false });
    await next();
  });
  instance.route('/', notificationCenter);
  return instance;
}

function insertNotification(
  id: string,
  createdAt: string,
  category: 'error' | 'update' | 'info' = 'error',
  accountId = 'account-a',
) {
  db.raw.prepare(`INSERT INTO notifications
    (id, event_type, title, body, channel, status, line_account_id, category, created_at)
    VALUES (?, 'broadcast.failed', ?, '', 'dashboard', 'sent', ?, ?, ?)`)
    .run(id, `通知 ${id}`, accountId, category, createdAt);
}

function insertRead(staffId: string, notificationId: string, readAt: string) {
  db.raw.prepare(`INSERT INTO staff_notification_reads (notification_id, staff_id, read_at)
    VALUES (?, ?, ?)`).run(notificationId, staffId, readAt);
}

function readRow(staffId: string, notificationId: string) {
  return db.raw.prepare(`SELECT read_at FROM staff_notification_reads WHERE staff_id = ? AND notification_id = ?`)
    .get(staffId, notificationId) as { read_at: string } | undefined;
}

describe('通知一覧とベルのまとめて既読の範囲と件数照合', () => {
  test('一覧取得で分類ごとの readScopes を返し、その範囲内の未読だけを既読にする', async () => {
    const fixedReadAt = '2026-10-01T09:30:00.000+09:00';
    insertNotification('err-unread', '2026-10-01T10:00:00.000+09:00', 'error');
    insertNotification('err-read', '2026-10-01T09:00:00.000+09:00', 'error');
    insertRead('staff-a', 'err-read', fixedReadAt);
    insertNotification('upd-unread', '2026-10-01T08:00:00.000+09:00', 'update');

    const listRes = await createApp().request('/api/notifications/center?lineAccountId=account-a', {}, { DB: db.db } as Env['Bindings']);
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json() as {
      data: {
        unreadCount: number;
        readScopes: Record<'all' | 'error' | 'update', BulkSnapshotScope>;
      };
    };
    expect(listBody.data.unreadCount).toBe(2);
    expect(listBody.data.readScopes.all.expectedCount).toBe(2);
    expect(listBody.data.readScopes.error.expectedCount).toBe(1);
    expect(listBody.data.readScopes.update.expectedCount).toBe(1);

    insertNotification('after-load-err', '2026-10-01T10:05:00.000+09:00', 'error');
    insertNotification('after-load-upd', '2026-10-01T10:06:00.000+09:00', 'update');

    const markRes = await createApp().request('/api/notifications/center/read-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lineAccountId: 'account-a',
        category: 'all',
        scope: listBody.data.readScopes.all,
      }),
    }, { DB: db.db } as Env['Bindings']);

    expect(markRes.status).toBe(200);
    expect(await markRes.json()).toMatchObject({
      success: true,
      data: { updated: 2 },
    });
    expect(readRow('staff-a', 'err-read')?.read_at).toBe(fixedReadAt);
    expect(readRow('staff-a', 'err-unread')).toBeDefined();
    expect(readRow('staff-a', 'upd-unread')).toBeDefined();
    expect(readRow('staff-a', 'after-load-err')).toBeUndefined();
    expect(readRow('staff-a', 'after-load-upd')).toBeUndefined();
  });

  test('読み込み範囲の未読が変わり新しい未読も増えている時は、1件も既読にせず今の未読総数を返して断る', async () => {
    insertNotification('n1', '2026-10-01T10:00:00.000+09:00', 'error');
    insertNotification('n2', '2026-10-01T10:01:00.000+09:00', 'error');

    const listRes = await createApp().request('/api/notifications/center?lineAccountId=account-a&category=error', {}, { DB: db.db } as Env['Bindings']);
    const listBody = await listRes.json() as { data: { readScopes: { error: BulkSnapshotScope } } };
    expect(listBody.data.readScopes.error.expectedCount).toBe(2);

    insertRead('staff-a', 'n1', '2026-10-01T10:02:00.000+09:00');
    insertNotification('n3', '2026-10-01T10:03:00.000+09:00', 'error');
    insertNotification('n4', '2026-10-01T10:04:00.000+09:00', 'error');

    const res = await createApp().request('/api/notifications/center/read-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lineAccountId: 'account-a',
        category: 'error',
        scope: listBody.data.readScopes.error,
      }),
    }, { DB: db.db } as Env['Bindings']);

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      success: false,
      code: 'BULK_SCOPE_CHANGED',
      data: { currentCount: 3 },
    });
    expect(readRow('staff-a', 'n2')).toBeUndefined();
    expect(readRow('staff-a', 'n3')).toBeUndefined();
    expect(readRow('staff-a', 'n4')).toBeUndefined();
  });

  test('単体既読と範囲指定なしの従来要求でも、既に既読の行の時刻を上書きしない', async () => {
    const fixedReadAt = '2026-10-01T08:00:00.000+09:00';
    insertNotification('already-read', '2026-10-01T07:50:00.000+09:00', 'error');
    insertRead('staff-a', 'already-read', fixedReadAt);
    insertNotification('unread-1', '2026-10-01T09:00:00.000+09:00', 'error');

    const singleRes = await createApp().request('/api/notifications/center/already-read/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lineAccountId: 'account-a' }),
    }, { DB: db.db } as Env['Bindings']);
    expect(singleRes.status).toBe(200);
    expect(readRow('staff-a', 'already-read')?.read_at).toBe(fixedReadAt);

    const missingRes = await createApp().request('/api/notifications/center/not-found/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lineAccountId: 'account-a' }),
    }, { DB: db.db } as Env['Bindings']);
    expect(missingRes.status).toBe(404);

    const bulkRes = await createApp().request('/api/notifications/center/read-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lineAccountId: 'account-a', category: 'all' }),
    }, { DB: db.db } as Env['Bindings']);
    expect(bulkRes.status).toBe(200);
    expect(await bulkRes.json()).toMatchObject({ success: true, data: { updated: 1 } });
    expect(readRow('staff-a', 'already-read')?.read_at).toBe(fixedReadAt);
    expect(readRow('staff-a', 'unread-1')).toBeDefined();
  });

  test('不正な scope は 400 INVALID_BULK_SCOPE で断る', async () => {
    const badScope = await createApp().request('/api/notifications/center/read-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lineAccountId: 'account-a',
        scope: { before: 'not-a-timestamp', maxRowId: 1, expectedCount: 1, token: 'a'.repeat(64) },
      }),
    }, { DB: db.db } as Env['Bindings']);
    expect(badScope.status).toBe(400);
    expect(await badScope.json()).toMatchObject({
      success: false,
      code: 'INVALID_BULK_SCOPE',
    });
  });

  test('件数とmaxRowIdが一致していても対象の中身やtokenが異なれば 409 BULK_SCOPE_CHANGED で断る', async () => {
    insertNotification('n1', '2026-10-01T10:00:00.000+09:00', 'error');
    insertNotification('n2', '2026-10-01T10:01:00.000+09:00', 'error');
    insertNotification('n3', '2026-10-01T10:02:00.000+09:00', 'error');
    insertRead('staff-a', 'n1', '2026-10-01T10:03:00.000+09:00');

    const listRes = await createApp().request('/api/notifications/center?lineAccountId=account-a&category=error', {}, { DB: db.db } as Env['Bindings']);
    const listBody = await listRes.json() as { data: { readScopes: { error: BulkSnapshotScope } } };
    const scope = listBody.data.readScopes.error;
    expect(scope.expectedCount).toBe(2);

    // token だけが違う場合
    const wrongTokenRes = await createApp().request('/api/notifications/center/read-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lineAccountId: 'account-a',
        category: 'error',
        scope: { ...scope, token: '0'.repeat(64) },
      }),
    }, { DB: db.db } as Env['Bindings']);
    expect(wrongTokenRes.status).toBe(409);
    expect(await wrongTokenRes.json()).toMatchObject({
      success: false,
      code: 'BULK_SCOPE_CHANGED',
      data: { currentCount: 2 },
    });
    expect(readRow('staff-a', 'n2')).toBeUndefined();
    expect(readRow('staff-a', 'n3')).toBeUndefined();

    // maxRowId と未読件数(2件)は同じまま、未読の対象が [n2, n3] から [n1, n3] へ入れ替わった場合
    db.raw.prepare(`DELETE FROM staff_notification_reads WHERE staff_id = 'staff-a' AND notification_id = 'n1'`).run();
    insertRead('staff-a', 'n2', '2026-10-01T10:04:00.000+09:00');

    const swappedRes = await createApp().request('/api/notifications/center/read-all', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lineAccountId: 'account-a',
        category: 'error',
        scope,
      }),
    }, { DB: db.db } as Env['Bindings']);
    expect(swappedRes.status).toBe(409);
    expect(await swappedRes.json()).toMatchObject({
      success: false,
      code: 'BULK_SCOPE_CHANGED',
      data: { currentCount: 2 },
    });
    expect(readRow('staff-a', 'n1')).toBeUndefined();
    expect(readRow('staff-a', 'n3')).toBeUndefined();
  });
});
