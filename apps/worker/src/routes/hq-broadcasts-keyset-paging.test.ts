import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import { hqBroadcasts } from './hq-broadcasts.js';

const tenant = '00000000-0000-4000-8000-000000000001';

describe('GET /api/hq/broadcasts 境界キー続き取得', () => {
  let f: SqliteD1;
  let app: Hono<Env>;

  beforeEach(() => {
    f = createTestD1();
    f.raw
      .prepare(
        "INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験','channel','unused','token',?)"
      )
      .run(tenant);
    f.raw
      .prepare(
        "INSERT INTO staff_members(id,name,role,api_key,tenant_id) VALUES('owner','統括','owner','unused',?)"
      )
      .run(tenant);
    app = new Hono<Env>();
    app.use('/api/*', async (c, next) => {
      c.set('staff', {
        id: 'owner',
        name: '統括',
        role: 'owner',
        tenantId: tenant,
        readOnly: false,
      });
      await next();
    });
    app.route('/', hqBroadcasts);
  });

  afterEach(() => {
    f.raw.close();
  });

  const get = (path: string) =>
    app.request(path, { method: 'GET' }, { DB: f.db } as Env['Bindings']);

  function insertRun(id: string, title: string, createdAt: string) {
    const input = JSON.stringify({
      requestId: `req-${id}`,
      title,
      messageType: 'text',
      messageContent: `${title}-本文`,
      accountIds: ['shop'],
      accountTagIds: [],
      excludedAccountIds: [],
      audience: { kind: 'all' },
      scheduledAt: null,
    });
    f.raw
      .prepare(
        "INSERT INTO hq_broadcast_runs(id,tenant_id,request_id,actor_id,input_json,scheduled_at,created_at,updated_at) VALUES(?,?,?,'owner',?,NULL,?,?)"
      )
      .run(id, tenant, `req-${id}`, input, createdAt, createdAt);
  }

  it('ページ取得の途中で先頭追加や既読行削除が起きても抜け・重複なく全件たどれる', async () => {
    insertRun('run-1', '配信1', '2026-09-13 10:00:00');
    insertRun('run-2', '配信2', '2026-09-13 11:00:00');
    insertRun('run-3', '配信3', '2026-09-13 11:00:00');
    insertRun('run-4', '配信4', '2026-09-13 12:00:00');
    insertRun('run-5', '配信5', '2026-09-13 13:00:00');

    // 新しい順: run-5 (13:00), run-4 (12:00), run-3 (11:00, id DESC), run-2 (11:00), run-1 (10:00)
    const p1Res = await get('/api/hq/broadcasts?limit=2');
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as {
      data: Array<{ id: string }>;
      pagination: { hasMore: boolean; nextKey: { at: string; id: string } | null };
    };
    expect(p1.data.map((r) => r.id)).toEqual(['run-5', 'run-4']);
    expect(p1.pagination.hasMore).toBe(true);
    expect(p1.pagination.nextKey).toEqual({
      at: '2026-09-13T12:00:00.000Z',
      id: 'run-4',
    });

    // 途中で先頭より新しい行を追加し、既読の run-5 を削除しても次のページがずれない
    insertRun('run-6', '配信6', '2026-09-13 14:00:00');
    f.raw.prepare('DELETE FROM hq_broadcast_runs WHERE id = ?').run('run-5');

    const p2Res = await get(
      `/api/hq/broadcasts?limit=2&afterAt=${encodeURIComponent(p1.pagination.nextKey!.at)}&afterId=${encodeURIComponent(p1.pagination.nextKey!.id)}`
    );
    expect(p2Res.status).toBe(200);
    const p2 = (await p2Res.json()) as {
      data: Array<{ id: string }>;
      pagination: { hasMore: boolean; nextKey: { at: string; id: string } | null };
    };
    expect(p2.data.map((r) => r.id)).toEqual(['run-3', 'run-2']);
    expect(p2.pagination.hasMore).toBe(true);

    const p3Res = await get(
      `/api/hq/broadcasts?limit=2&afterAt=${encodeURIComponent(p2.pagination.nextKey!.at)}&afterId=${encodeURIComponent(p2.pagination.nextKey!.id)}`
    );
    expect(p3Res.status).toBe(200);
    const p3 = (await p3Res.json()) as {
      data: Array<{ id: string }>;
      pagination: { hasMore: boolean; nextKey: { at: string; id: string } | null };
    };
    expect(p3.data.map((r) => r.id)).toEqual(['run-1']);
    expect(p3.pagination.hasMore).toBe(false);
    expect(p3.pagination.nextKey).toBeNull();
  });

  it('sort=oldest でも境界キーで同時削除の影響を受けずに昇順走査できる', async () => {
    insertRun('run-a', '古いA', '2026-09-13 09:00:00');
    insertRun('run-b', '古いB', '2026-09-13 09:00:00');
    insertRun('run-c', '古いC', '2026-09-13 10:00:00');

    const p1 = (await (await get('/api/hq/broadcasts?limit=1&sort=oldest')).json()) as {
      data: Array<{ id: string }>;
      pagination: { hasMore: boolean; nextKey: { at: string; id: string } | null };
    };
    expect(p1.data.map((r) => r.id)).toEqual(['run-a']);
    f.raw.prepare('DELETE FROM hq_broadcast_runs WHERE id = ?').run('run-a');

    const p2 = (await (
      await get(
        `/api/hq/broadcasts?limit=2&sort=oldest&afterAt=${encodeURIComponent(p1.pagination.nextKey!.at)}&afterId=${encodeURIComponent(p1.pagination.nextKey!.id)}`
      )
    ).json()) as {
      data: Array<{ id: string }>;
      pagination: { hasMore: boolean; nextKey: { at: string; id: string } | null };
    };
    expect(p2.data.map((r) => r.id)).toEqual(['run-b', 'run-c']);
    expect(p2.pagination.hasMore).toBe(false);
    expect(p2.pagination.nextKey).toBeNull();
  });

  it('片方だけの境界キーや不正な日時形式は400で拒否する', async () => {
    expect((await get('/api/hq/broadcasts?afterAt=2026-09-13T10:00:00.000Z')).status).toBe(400);
    expect((await get('/api/hq/broadcasts?afterId=run-1')).status).toBe(400);
    expect((await get('/api/hq/broadcasts?afterAt=not-a-date&afterId=run-1')).status).toBe(400);
  });
});
