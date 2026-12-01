import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';

const computeUnansweredInbox = vi.hoisted(() => vi.fn(async () => ({
  total: 1, page: 1, pageSize: 5,
  rows: [{
    friendId: 'friend-1', displayName: '担当顧客', pictureUrl: null,
    accountId: 'account-1', accountName: '担当アカウント',
    lastIncomingAt: '2026-08-21T01:00:00.000Z', lastManualAt: null,
    lastMachineAt: null, lastIncomingType: 'text', lastIncomingContent: '相談です',
  }],
})));
const countUnanswered = vi.hoisted(() => vi.fn(async () => ({
  total: 0, byAccount: [], oldestWaitMinutes: null,
})));
const getVisibleLineAccountScope = vi.hoisted(() => vi.fn());

vi.mock('../services/unanswered-inbox.js', () => ({
  computeUnansweredInbox,
  countUnanswered,
}));

vi.mock('../services/account-access.js', () => ({
  getVisibleLineAccountScope,
}));

import { supportInbox } from './support-inbox.js';

function app(overrides: {
  role?: 'owner' | 'admin' | 'staff';
  hqRole?: 'operator' | 'viewer' | null;
  assignedLineAccountId?: string | null;
} = {}) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', {
      id: 'staff-1', name: '担当者', role: overrides.role ?? 'staff', readOnly: false,
      hqRole: overrides.hqRole ?? null,
      permissionKeys: ['/chats'],
      assignedLineAccountId: overrides.assignedLineAccountId !== undefined ? overrides.assignedLineAccountId : 'account-1',
      canAccessDescendantAccounts: false,
    });
    return next();
  });
  app.route('/', supportInbox);
  return app;
}

function db() {
  const statement = {
    bind() { return statement; },
    all: async () => ({ results: [] }),
    first: async () => ({ open_count: 0, unread_count: 0, oldest_at: null }),
  };
  return { prepare: () => statement } as unknown as D1Database;
}

test('default tenant always filters LINE accounts and can read unassigned email threads', async () => {
  getVisibleLineAccountScope.mockResolvedValue({
    accounts: [{ id: 'account-1' }, { id: 'account-2' }],
    ids: ['account-1', 'account-2'],
    allowedAccountIds: ['account-1', 'account-2'],
    canSeeUnassigned: true,
  });
  const response = await app().request('/api/support/inbox?status=open&limit=5', {}, {
    DB: db(),
  } as Env['Bindings']);
  expect(response.status).toBe(200);
  expect(computeUnansweredInbox).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      allowedAccountIds: ['account-1', 'account-2'], canSeeUnassigned: true,
    }),
  );
  const body = await response.json() as { data: { items: Array<{ channel: string }>; summary: { email: number } } };
  expect(body.data.items.map((item) => item.channel)).toEqual(['line']);
  expect(body.data.summary.email).toBe(0);
});

test('non-default tenant cannot read unassigned email threads', async () => {
  getVisibleLineAccountScope.mockResolvedValue({
    accounts: [{ id: 'account-2' }], ids: ['account-2'],
    allowedAccountIds: ['account-2'], canSeeUnassigned: false,
  });
  const response = await app().request('/api/support/inbox?status=open&limit=5', {}, {
    DB: db(),
  } as Env['Bindings']);
  expect(response.status).toBe(200);
  expect(computeUnansweredInbox).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ allowedAccountIds: ['account-2'], canSeeUnassigned: false }),
  );
  const body = await response.json() as { data: { items: Array<{ channel: string }> } };
  expect(body.data.items.every((item) => item.channel === 'line')).toBe(true);

  // アカウント選択中も、見られない人にメールは出ない。
  const selected = await app().request(
    '/api/support/inbox?channel=email&status=all&lineAccountId=account-2', {}, {
      DB: db(),
    } as Env['Bindings']);
  expect(selected.status).toBe(200);
  const selectedBody = await selected.json() as { data: { items: unknown[] } };
  expect(selectedBody.data.items).toEqual([]);
});

test('共有メールは統括一覧に残し、選択した店舗の一覧には混ぜない', async () => {
  getVisibleLineAccountScope.mockResolvedValue({
    accounts: [{ id: 'account-1' }], ids: ['account-1'],
    allowedAccountIds: ['account-1'], canSeeUnassigned: true,
  });
  // メールはLINEアカウントに所属しないため、店舗指定時だけ除く。
  const at = '2026-08-21T01:00:00.000Z';
  const statement = {
    bind() { return statement; },
    all: async () => ({
      results: [{
        id: 'thread-1',
        customer_email: 'customer@example.com',
        customer_name: '顧客',
        subject: '件名',
        status: 'unread',
        revision: 1,
        assigned_staff_id: null,
        assigned_staff_name: null,
        last_message_at: at,
        last_incoming_at: at,
        last_outgoing_at: null,
        preview: '本文',
        total_count: 1,
        unread_count: 1,
        is_unread_for_staff: 1,
      }],
    }),
    first: async () => null,
  };
  const emailDb = { prepare: () => statement } as unknown as D1Database;
  const hqApp = app({ role: 'owner', assignedLineAccountId: null });
  const response = await hqApp.request(
    '/api/support/inbox?channel=email&status=all&lineAccountId=account-1',
    {},
    { DB: emailDb } as Env['Bindings'],
  );
  expect(response.status).toBe(200);
  const body = await response.json() as {
    data: { items: Array<{ channel: string }>; summary: { email: number; total: number } };
  };
  expect(body.data.items).toEqual([]);
  expect(body.data.summary.email).toBe(0);
  expect(body.data.summary.total).toBe(0);
  const combined = await hqApp.request('/api/support/inbox?channel=email&status=all', {}, { DB: emailDb } as Env['Bindings']);
  expect(await combined.json()).toMatchObject({ data: { items: [{ channel: 'email' }], summary: { total: 1, email: 1 } } });
  // 統括ロールを持たない店舗スタッフは、店舗未指定でも共有メールを取得できない。
  const storeStaffCombined = await app().request('/api/support/inbox?channel=email&status=all', {}, { DB: emailDb } as Env['Bindings']);
  expect(await storeStaffCombined.json()).toMatchObject({ data: { items: [], summary: { total: 0, email: 0 } } });
});

test('tenant with no accounts gets an empty LINE filter without errors', async () => {
  getVisibleLineAccountScope.mockResolvedValue({
    accounts: [], ids: [], allowedAccountIds: [], canSeeUnassigned: false,
  });
  computeUnansweredInbox.mockResolvedValueOnce({ total: 0, page: 1, pageSize: 5, rows: [] });
  const response = await app().request('/api/support/inbox?status=open&limit=5', {}, {
    DB: db(),
  } as Env['Bindings']);
  expect(response.status).toBe(200);
  expect(computeUnansweredInbox).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ allowedAccountIds: [], canSeeUnassigned: false }),
  );
});
