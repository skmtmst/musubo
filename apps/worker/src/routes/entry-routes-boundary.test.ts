import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { DEFAULT_TENANT_ID } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';

// 流入経路一覧が選択中LINEアカウントと無関係に統括全体を返す。
// 実 route＋実SQLiteで確かめる。選択accountをAPIへ渡し、DBの行と共通境界で照合する。

const { entryRoutes } = await import('./entry-routes.js');

const TENANT_B = 'tenant-B';

function app(testDb: SqliteD1, staff: AuthenticatedStaff) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: testDb.db } as never;
    c.set('staff', staff);
    await next();
  });
  instance.route('/', entryRoutes);
  return instance;
}

const owner = (tenantId: string): AuthenticatedStaff => ({
  id: 'owner-1', name: 'Owner', role: 'owner', readOnly: false, tenantId,
} as AuthenticatedStaff);

function seed(testDb: SqliteD1): void {
  testDb.raw.prepare(`INSERT OR IGNORE INTO tenants (id, name) VALUES (?, '既定統括'), (?, '支社')`)
    .run(DEFAULT_TENANT_ID, TENANT_B);
  for (const [id, tenant] of [['acc-1', DEFAULT_TENANT_ID], ['acc-2', DEFAULT_TENANT_ID], ['acc-b', TENANT_B]] as const) {
    testDb.raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
       VALUES (?, ?, ?, 'token', 'secret', 1, ?)`,
    ).run(id, `channel-${id}`, id, tenant);
  }
  const route = (id: string, account: string | null) => testDb.raw.prepare(
    `INSERT INTO entry_routes (id, ref_code, name, line_account_id, tenant_id) VALUES (?, ?, ?, ?, ?)`,
  ).run(id, `ref-${id}`, id, account, DEFAULT_TENANT_ID);
  route('route-1', 'acc-1');
  route('route-2', 'acc-2');
  route('route-free', null);
}

describe('N-011 流入経路一覧のアカウント境界', () => {
  it('選択accountを指定すると他accountの経路を返さない', async () => {
    const testDb = createTestD1();
    seed(testDb);
    const res = await app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes?account_id=acc-1');
    expect(res.status).toBe(200);
    const body = await res.json() as { success: boolean; data: Array<{ id: string }> };
    expect(body.success).toBe(true);
    expect(body.data.map((item) => item.id)).toEqual(['route-1']);
  });

  it('範囲外のaccount指定は404にする', async () => {
    const testDb = createTestD1();
    seed(testDb);
    const res = await app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes?account_id=acc-b');
    expect(res.status).toBe(404);
  });

  it('指定なしは可視範囲だけを返す', async () => {
    const testDb = createTestD1();
    seed(testDb);
    const res = await app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes');
    const body = await res.json() as { success: boolean; data: Array<{ id: string }> };
    expect(body.data.map((item) => item.id).sort()).toEqual(['route-1', 'route-2', 'route-free']);
  });
});

it('友だち追加URLは古い更新日時を409にし、同じ時刻の連続保存でも版を進める',async()=>{
  const testDb=createTestD1();seed(testDb);
  try {
    const client=app(testDb,owner(DEFAULT_TENANT_ID));
    const read=async()=>((await (await client.request('/api/entry-routes/route-1')).json()) as {data:{updatedAt:string;name:string}}).data;
    const save=(name:string,expectedUpdatedAt:unknown)=>client.request('/api/entry-routes/route-1',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,expectedUpdatedAt})});
    const before=await read();
    expect((await save('保存A',before.updatedAt)).status).toBe(200);
    expect((await save('上書きB',before.updatedAt)).status).toBe(409);
    const after=await read();expect(after.name).toBe('保存A');expect(after.updatedAt).not.toBe(before.updatedAt);
    expect((await save('保存C',after.updatedAt)).status).toBe(200);
    expect((await save('不正',4)).status).toBe(400);
    expect((await read()).name).toBe('保存C');
  }finally{testDb.raw.close();}
});

describe('R39 選択中アカウントでの友だち追加URL作成', () => {
  function post(testDb: SqliteD1, body: unknown) {
    return app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('選んだアカウントで作る→保存→一覧に出る', async () => {
    const testDb = createTestD1();
    seed(testDb);
    const created = await post(testDb, { name: '夏の投稿', refCode: 'r39-summer', lineAccountId: 'acc-1' });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as {
      success: boolean; data: { id: string; lineAccountId: string | null };
    };
    expect(createdBody.data.lineAccountId).toBe('acc-1');

    const listed = await app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes?account_id=acc-1');
    const listedBody = await listed.json() as { success: boolean; data: Array<{ id: string }> };
    expect(listedBody.data.map((item) => item.id)).toContain(createdBody.data.id);

    const other = await app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes?account_id=acc-2');
    const otherBody = await other.json() as { success: boolean; data: Array<{ id: string }> };
    expect(otherBody.data.map((item) => item.id)).not.toContain(createdBody.data.id);
  });

  it('アカウントなしの作成は400で保存しない', async () => {
    const testDb = createTestD1();
    seed(testDb);
    const res = await post(testDb, { name: '所属なし', refCode: 'r39-no-account' });
    expect(res.status).toBe(400);
    const body = await res.json() as { success: boolean; code?: string };
    expect(body.code).toBe('LINE_ACCOUNT_REQUIRED');
    const listed = await app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes');
    const listedBody = await listed.json() as { success: boolean; data: Array<{ refCode: string }> };
    expect(listedBody.data.map((item) => item.refCode)).not.toContain('r39-no-account');
  });

  it('範囲外アカウントでの作成は404で保存しない', async () => {
    const testDb = createTestD1();
    seed(testDb);
    const res = await post(testDb, { name: '他統括', refCode: 'r39-foreign', lineAccountId: 'acc-b' });
    expect(res.status).toBe(404);
    const listed = await app(testDb, owner(DEFAULT_TENANT_ID)).request('/api/entry-routes');
    const listedBody = await listed.json() as { success: boolean; data: Array<{ refCode: string }> };
    expect(listedBody.data.map((item) => item.refCode)).not.toContain('r39-foreign');
  });
});

it('URL末尾を他の項目と一括で保存し、前の末尾と元のrefを保持する', async () => {
  const fixture = createTestD1({ foreignKeys: true });
  try {
    seed(fixture);
    const client = app(fixture, owner(DEFAULT_TENANT_ID));
    const read = async () => (await (await client.request('/api/entry-routes/route-1')).json() as { data: { refCode: string; urlSlug: string; name: string; updatedAt: string } }).data;
    const save = (body: unknown, id = 'route-1') => client.request(`/api/entry-routes/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const before = await read();
    expect(before.urlSlug).toBe('ref-route-1');
    expect((await save({ urlSlug: 'former', name: 'first', expectedUpdatedAt: before.updatedAt })).status).toBe(200);
    const first = await read();
    expect(first).toMatchObject({ refCode: 'ref-route-1', urlSlug: 'former', name: 'first' });
    expect((await save({ urlSlug: 'current', name: 'second', expectedUpdatedAt: first.updatedAt })).status).toBe(200);
    const second = await read();
    expect(second).toMatchObject({ refCode: 'ref-route-1', urlSlug: 'current', name: 'second' });
    expect((await save({ urlSlug: 'stale', name: 'stale', expectedUpdatedAt: first.updatedAt })).status).toBe(409);
    const conflict = await save({ urlSlug: 'former', name: 'bad', genre: 'uncommitted' }, 'route-2');
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'slug_taken' });
    expect(fixture.raw.prepare("SELECT name FROM entry_routes WHERE id='route-2'").get()).toEqual({ name: 'route-2' });
    expect(fixture.raw.prepare("SELECT id FROM entry_route_genres WHERE name='uncommitted'").get()).toBeUndefined();
    expect((await client.request('/api/entry-routes/slug-availability?slug=former&routeId=route-1')).status).toBe(200);
    expect(await (await client.request('/api/entry-routes/slug-availability?slug=former&routeId=route-2')).json()).toMatchObject({ data: { available: false, reason: 'taken' } });
    expect(await (await client.request('/api/entry-routes/slug-availability?slug=abc%20def&routeId=route-1')).json()).toMatchObject({ data: { available: false, reason: 'format' } });
    expect((await app(fixture, owner(TENANT_B)).request('/api/entry-routes/slug-availability?slug=former&routeId=route-1')).status).toBe(404);
    expect(await (await client.request('/api/entry-routes/slug-availability?slug=main&routeId=route-1')).json()).toMatchObject({ data: { available: false, reason: 'taken' } });
    expect((await save({ urlSlug: 'former' })).status).toBe(200);
    expect((await save({ urlSlug: 'ref-route-1' })).status).toBe(200);
    expect((await read()).urlSlug).toBe('ref-route-1');
    expect(fixture.raw.prepare('SELECT slug,is_current FROM entry_route_slugs WHERE entry_route_id=? ORDER BY slug').all('route-1')).toEqual([
      { slug: 'current', is_current: 0 }, { slug: 'former', is_current: 0 }, { slug: 'ref-route-1', is_current: 1 },
    ]);
    const created = await client.request('/api/entry-routes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refCode: 'current', name: 'taken', lineAccountId: 'acc-1' }) });
    expect(created.status).toBe(409);
    expect(await created.json()).toMatchObject({ code: 'slug_taken' });
  } finally { fixture.raw.close(); }
});


it('末尾確認は担当店だけに許可し、他の統括の未割当経路も拒む', async () => {
  const fixture = createTestD1({ foreignKeys: true });
  try {
    seed(fixture);
    fixture.raw.prepare(`INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope)
      VALUES('staff-a','担当者','staff','fixture-key',?,'accounts')`).run(DEFAULT_TENANT_ID);
    fixture.raw.exec("INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('staff-a','acc-1','now')");
    fixture.raw.prepare("INSERT INTO entry_routes(id,ref_code,name,tenant_id) VALUES('foreign-free','foreign-ref','別統括',?)").run(TENANT_B);
    const client = app(fixture, { id: 'staff-a', name: '担当者', role: 'staff', readOnly: false, tenantId: DEFAULT_TENANT_ID, permissionKeys: ['/inflow-links'] });
    const check = (routeId: string) => client.request(`/api/entry-routes/slug-availability?slug=available&routeId=${routeId}`);
    const allowed = await check('route-1');
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ data: { available: true } });
    for (const id of ['route-2', 'foreign-free']) {
      const denied = await check(id);
      expect(denied.status).toBe(404);
      expect(await denied.json()).toEqual({ success: false, error: 'Not found' });
    }
  } finally { fixture.raw.close(); }
});
