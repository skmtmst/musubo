import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { contents } from './contents.js';

function routeApp(current: AuthenticatedStaff) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.set('staff', current);
    await next();
  });
  instance.route('/', contents);
  return instance;
}

describe('共通情報一覧の offset ページ取得', () => {
  let testDb: SqliteD1;

  beforeEach(() => {
    testDb = createTestD1();
    testDb.raw.prepare(`
      INSERT INTO line_accounts
        (id, channel_id, name, channel_access_token, channel_secret, tenant_id)
      VALUES ('account-1', 'channel-1', '見本 テスト店', 'fixture', 'fixture', ?)
    `).run(DEFAULT_TENANT_ID);
    const insert = testDb.raw.prepare(`
      INSERT INTO common_vars (id, line_account_id, name, var_key, type, value, version)
      VALUES (?, 'account-1', ?, ?, 'text', 'v', 1)
    `);
    testDb.raw.transaction(() => {
      for (let index = 0; index < 205; index += 1) {
        insert.run(`cv-${index}`, `項目${String(index).padStart(3, '0')}`, `key_${index}`);
      }
    })();
  });

  afterEach(() => testDb.raw.close());

  it('200件を超える共通情報を afterName＋afterId で取得し、途中で先頭行が消えても未取得行を飛ばさない', async () => {
    const app = routeApp({
      id: 'env-owner',
      name: 'env-owner',
      role: 'owner',
      readOnly: false,
      tenantId: DEFAULT_TENANT_ID,
    });
    const env = { DB: testDb.db } as Env['Bindings'];

    const first = await app.request('/api/common-vars?accountId=account-1', {}, env);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      data: Array<{ id: string; name: string }>;
      meta: { total: number; limited: boolean; limit: number };
      nextCursor: { name: string; id: string } | null;
    };
    expect(firstBody.data).toHaveLength(200);
    expect(firstBody.meta).toEqual({ total: 205, limited: true, limit: 200 });
    expect(firstBody.nextCursor).toEqual({ name: '項目199', id: 'cv-199' });

    // 1ページ目と2ページ目の間に先頭の1件が削除されても、境界キー指定なら項目200を飛ばさず5件すべて返る
    testDb.raw.prepare(`DELETE FROM common_vars WHERE id = 'cv-0'`).run();

    const cursorParams = new URLSearchParams({
      accountId: 'account-1',
      limit: '200',
      afterName: firstBody.nextCursor!.name,
      afterId: firstBody.nextCursor!.id,
    });
    const second = await app.request(`/api/common-vars?${cursorParams.toString()}`, {}, env);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      data: Array<{ id: string; name: string }>;
      meta: { total: number; limited: boolean; limit: number };
      nextCursor: { name: string; id: string } | null;
    };
    expect(secondBody.data).toHaveLength(5);
    expect(secondBody.meta).toEqual({ total: 204, limited: false, limit: 200 });
    expect(secondBody.nextCursor).toBeNull();
    expect(secondBody.data.map((item) => item.name)).toEqual([
      '項目200',
      '項目201',
      '項目202',
      '項目203',
      '項目204',
    ]);

    const invalidCursor = await app.request('/api/common-vars?accountId=account-1&afterName=x', {}, env);
    expect(invalidCursor.status).toBe(400);
  });
});
