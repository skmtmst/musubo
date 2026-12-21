import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: vi.fn(async () => true) }));
const { default: events } = await import('./events.js');
let database: SqliteD1;
let app: Hono<Env>;
beforeEach(() => {
  database = createTestD1();
  database.raw.exec(`
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret)
      VALUES('a','channel','QA','token','secret');
    INSERT INTO events(id,line_account_id,name,target_type) VALUES('e','a','QA','single');
  `);
  app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'owner', name: 'QA', role: 'owner', readOnly: false }); await next(); });
  app.route('/', events);
});
afterEach(() => database.raw.close());

test.each([0, 2, null])('イベントの取消期限 %s を保存して読み直せる', async (deadline) => {
  const saved = await app.request('/api/events/admin/events/e?account_id=a', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedVersion: 1, cancel_deadline_hours_before: deadline }),
  }, { DB: database.db });
  expect(await saved.clone().text()).not.toContain('Internal Server Error');
  expect(saved.status).toBe(200);
  expect(database.raw.prepare('SELECT cancel_deadline_hours_before FROM events WHERE id=?').get('e'))
    .toEqual({ cancel_deadline_hours_before: deadline });
  const read = await app.request('/api/events/admin/events/e?account_id=a', {}, { DB: database.db });
  expect(read.status).toBe(200);
  expect(await read.json()).toMatchObject({ cancel_deadline_hours_before: deadline });
});

// JSONの本文がない要求は、予約を変更せず拒否する。
test('本文なしの管理側取消要求はINVALID_JSONになり、予約操作へ進まない', async () => {
  const response = await app.request('/api/events/admin/events/e/bookings/b/cancel?account_id=a', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '' }, { DB: database.db });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: 'INVALID_JSON' });
});
