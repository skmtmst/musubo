import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';

const mocks = vi.hoisted(() => ({
  entries: vi.fn(), member: vi.fn(), scopeIds: vi.fn(), register: vi.fn(),
}));
vi.mock('@line-crm/db', async (importOriginal) => ({
  ...await importOriginal<typeof import('@line-crm/db')>(),
  getLineAccountScopeEntries: mocks.entries,
  getStaffById: mocks.member,
  getStaffAccountScopeIds: mocks.scopeIds,
}));
vi.mock('../services/meet-consultation-reminders.js', () => ({
  registerMeetConsultation: mocks.register,
  cancelMeetConsultation: vi.fn(),
}));
const { meetConsultations } = await import('./meet-consultations.js');
const booking = {
  externalEventId: 'event-a', friendId: 'friend-a', title: '個別相談',
  startsAt: '2026-12-20T01:00:00.000Z', endsAt: '2026-12-20T02:00:00.000Z',
  meetUrl: 'https://meet.google.com/abc-defg-hij',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.member.mockResolvedValue({ account_scope: 'accounts' });
  mocks.scopeIds.mockResolvedValue(['account-a']);
  mocks.entries.mockImplementation(async (_db, tenantId) => [{
    id: 'account-a', tenant_id: tenantId,
  }]);
  mocks.register.mockResolvedValue({ id: 'consultation-a', reminders: [] });
});

function harness(options: {
  tenantId?: string; friend?: { line_account_id: string | null } | null;
  existing?: { line_account_id: string | null } | null;
} = {}) {
  const db = {
    prepare(sql: string) {
      const statement = {
        bind() { return statement; },
        async first() {
          return sql.includes('FROM meet_consultations c')
            ? options.existing ?? null
            : options.friend === undefined ? { line_account_id: 'account-a' } : options.friend;
        },
      };
      return statement;
    },
  } as unknown as D1Database;
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'staff-a', name: '担当者', role: 'staff', readOnly: false,
      tenantId: options.tenantId ?? DEFAULT_TENANT_ID });
    await next();
  });
  app.route('/', meetConsultations);
  return { db, send: () => app.request('/api/meet-consultations', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(booking),
  }, { DB: db }) };
}

describe('new consultation uses the real account scope guard', () => {
  test.each([DEFAULT_TENANT_ID, 'tenant-b'])(
    'creates a new consultation in the assigned account for %s', async (tenantId) => {
      const { db, send } = harness({ tenantId });
      expect((await send()).status).toBe(201);
      expect(mocks.register).toHaveBeenCalledWith(db, booking);
    },
  );
  test.each([
    { friend: { line_account_id: 'account-b' } },
    { friend: { line_account_id: null } },
    { friend: null },
    { existing: { line_account_id: 'account-b' } },
    { existing: { line_account_id: null } },
  ])('rejects an inaccessible friend or existing consultation: %j', async (options) => {
    expect((await harness(options).send()).status).toBe(404);
    expect(mocks.register).not.toHaveBeenCalled();
  });
  test('allows updates when both old and new accounts are visible', async () => {
    expect((await harness({ existing: { line_account_id: 'account-a' } }).send()).status).toBe(201);
    expect(mocks.register).toHaveBeenCalledOnce();
  });
  test('allows a new consultation for unrestricted non-default-tenant staff', async () => {
    mocks.member.mockResolvedValue({ account_scope: 'all' });
    expect((await harness({ tenantId: 'tenant-b' }).send()).status).toBe(201);
    expect(mocks.register).toHaveBeenCalledOnce();
  });
  test('still rejects a real unassigned consultation for unrestricted non-default-tenant staff', async () => {
    mocks.member.mockResolvedValue({ account_scope: 'all' });
    expect((await harness({ tenantId: 'tenant-b', existing: { line_account_id: null } }).send()).status).toBe(404);
    expect(mocks.register).not.toHaveBeenCalled();
  });
  test('retains access to actual unassigned rows for unrestricted default-tenant staff', async () => {
    mocks.member.mockResolvedValue({ account_scope: 'all' });
    expect((await harness({ existing: { line_account_id: null } }).send()).status).toBe(201);
  });
});
