import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';

const getNotificationCenterSnapshot = vi.fn();
const markScopedNotificationsRead = vi.fn();
const markAllNotificationsRead = vi.fn();
const markNotificationRead = vi.fn();
const getVisibleLineAccountScope = vi.fn();

vi.mock('@line-crm/db', () => ({
  getNotificationCenterSnapshot: (...args: unknown[]) => getNotificationCenterSnapshot(...args),
  markScopedNotificationsRead: (...args: unknown[]) => markScopedNotificationsRead(...args),
  markAllNotificationsRead: (...args: unknown[]) => markAllNotificationsRead(...args),
  markNotificationRead: (...args: unknown[]) => markNotificationRead(...args),
}));

vi.mock('../services/account-access.js', () => ({
  getVisibleLineAccountScope: (...args: unknown[]) => getVisibleLineAccountScope(...args),
}));

async function createApp() {
  const { notificationCenter } = await import('./notification-center.js');
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', {
      id: 'staff-a', name: '担当者A', role: 'staff', readOnly: false, tenantId: 'tenant-a',
    });
    await next();
  });
  app.route('/', notificationCenter);
  return app;
}

const env = { DB: {} as D1Database } as Env['Bindings'];
const sampleScope = { before: '2026-08-27T10:00:00.000+09:00', maxRowId: 1, expectedCount: 1, token: 'a'.repeat(64) };

beforeEach(() => {
  vi.clearAllMocks();
  getVisibleLineAccountScope.mockResolvedValue({ allowedAccountIds: ['account-a'] });
  getNotificationCenterSnapshot.mockResolvedValue({
    items: [{
      id: 'notice-1', rule_id: null, event_type: 'release', category: 'update',
      title: '更新があります', body: '内容', channel: 'dashboard', status: 'pending',
      metadata: '{"version":"1.0"}', line_account_id: 'account-a', read_at: null,
      created_at: '2026-08-27T10:00:00',
    }],
    counts: { all: 1, error: 0, update: 1, unread: 1 },
    readScopes: {
      all: sampleScope,
      error: { ...sampleScope, expectedCount: 0 },
      update: sampleScope,
    },
  });
  markScopedNotificationsRead.mockResolvedValue({ matched: true, updated: 1, currentCount: 1 });
  markNotificationRead.mockResolvedValue(true);
  markAllNotificationsRead.mockResolvedValue(1);
});

describe('dashboard notification center routes', () => {
  it('requires a selected LINE account', async () => {
    const response = await (await createApp()).request('/api/notifications/center', {}, env);
    expect(response.status).toBe(400);
    expect(getNotificationCenterSnapshot).not.toHaveBeenCalled();
  });

  it('does not expose another account notifications', async () => {
    const response = await (await createApp()).request(
      '/api/notifications/center?lineAccountId=account-b', {}, env,
    );
    expect(response.status).toBe(403);
    expect(getNotificationCenterSnapshot).not.toHaveBeenCalled();
  });

  it('returns account-scoped items, counts, and staff read state', async () => {
    const response = await (await createApp()).request(
      '/api/notifications/center?lineAccountId=account-a&category=update&limit=10', {}, env,
    );
    expect(response.status).toBe(200);
    expect(getNotificationCenterSnapshot).toHaveBeenCalledWith(env.DB, {
      lineAccountId: 'account-a', staffId: 'staff-a', category: 'update', limit: 10, offset: 0,
    });
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        unreadCount: 1,
        readScopes: { update: sampleScope },
        items: [{ id: 'notice-1', isRead: false, metadata: { version: '1.0' } }],
      },
    });
  });

  it('marks one visible account notification as read', async () => {
    const response = await (await createApp()).request('/api/notifications/center/notice-1/read', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lineAccountId: 'account-a' }),
    }, env);
    expect(response.status).toBe(200);
    expect(markNotificationRead).toHaveBeenCalledWith(env.DB, {
      notificationId: 'notice-1', lineAccountId: 'account-a', staffId: 'staff-a',
    });
  });

  it('returns 404 instead of creating a read for a missing notification', async () => {
    markNotificationRead.mockResolvedValue(false);
    const response = await (await createApp()).request('/api/notifications/center/missing/read', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lineAccountId: 'account-a' }),
    }, env);
    expect(response.status).toBe(404);
  });

  it('marks only the selected category as read for the current staff member', async () => {
    const response = await (await createApp()).request('/api/notifications/center/read-all', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lineAccountId: 'account-a', category: 'error' }),
    }, env);
    expect(response.status).toBe(200);
    expect(markAllNotificationsRead).toHaveBeenCalledWith(env.DB, {
      lineAccountId: 'account-a', staffId: 'staff-a', category: 'error',
    });
  });
});
