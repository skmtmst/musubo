import {deletedCustomerWriteBoundary} from '../middleware/deleted-customer-write.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { DEFAULT_TENANT_ID } from '../lib/tenant.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { hqMediaLibrary } from './hq-media-library.js';

let testDb: SqliteD1;

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    bucket: {
      put: vi.fn(async (key: string, value: Uint8Array | ArrayBuffer) => { store.set(key, value instanceof Uint8Array ? value : new Uint8Array(value)); }),
      get: vi.fn(async (key: string) => {
        const hit = store.get(key);
        return hit ? { arrayBuffer: async () => hit.buffer.slice(hit.byteOffset, hit.byteOffset + hit.byteLength) } : null;
      }),
      delete: vi.fn(async (key: string) => { store.delete(key); }),
    } as unknown as R2Bucket,
  };
}
let r2: ReturnType<typeof fakeBucket>;

const admin = (overrides: Partial<AuthenticatedStaff> = {}): AuthenticatedStaff => ({
  id: 'staff-1', name: '統括管理者', role: 'admin', readOnly: false, tenantId: DEFAULT_TENANT_ID, ...overrides,
});

async function call(method: string, path: string, body?: unknown, staff: AuthenticatedStaff = admin()) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', staff); return next(); });
  app.use('*',deletedCustomerWriteBoundary);
  app.route('/', hqMediaLibrary);
  return app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { DB: testDb.db, IMAGES: r2.bucket, WORKER_URL: 'https://api.example.com' } as Env['Bindings']);
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR1sAAAAASUVORK5CYII=';
type Item = { id: string; filename: string; folderId: string | null; source: string; deliveredAccountIds: string[]; url: string };

async function upload(filename = 'ロゴ.png', folderId?: string) {
  const res = await call('POST', '/api/hq/media', { filename, data: `data:image/png;base64,${PNG}`, folderId });
  expect(res.status).toBe(201);
  return (await res.json<{ data: Item }>()).data;
}

async function folder(name: string) {
  const res = await call('POST', '/api/hq/media/folders', { name });
  expect(res.status).toBe(201);
  return (await res.json<{ data: { id: string } }>()).data;
}

beforeEach(() => {
  testDb = createTestD1();
  r2 = fakeBucket();
  testDb.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,is_active,account_scope) VALUES('staff-1','統括管理者','admin','synthetic-admin-key',?,1,'all')").run(DEFAULT_TENANT_ID);
  testDb.raw.prepare("INSERT INTO tenants (id, name) VALUES ('tenant-2', '別の統括')").run();
  testDb.raw.prepare("INSERT INTO staff_members(id,name,role,api_key,tenant_id,is_active,account_scope) VALUES('staff-other','別統括管理者','admin','synthetic-other-key','tenant-2',1,'all')").run();
  for (const [id, tenant] of [['account-1', DEFAULT_TENANT_ID], ['account-2', DEFAULT_TENANT_ID], ['account-other', 'tenant-2']]) {
    testDb.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES (?, ?, ?, '', '', 1, ?)`).run(id, `channel-${id}`, id, tenant);
  }
});

describe('統括の登録メディア', () => {
  it('登録した画像は開いているフォルダに入り、一覧と数に出る', async () => {
    const campaign = await folder('キャンペーン');
    const item = await upload('年末.png', campaign.id);
    expect(item.folderId).toBe(campaign.id);
    expect(item.url).toBe(`https://api.example.com/api/hq/media/${item.id}/content`);
    await upload('ロゴ.png');

    const all = await (await call('GET', '/api/hq/media')).json<{ data: { items: Item[]; total: number } }>();
    expect(all.data.total).toBe(2);
    const inFolder = await (await call('GET', `/api/hq/media?folder=${campaign.id}`)).json<{ data: { items: Item[] } }>();
    expect(inFolder.data.items.map((x) => x.filename)).toEqual(['年末.png']);
    const ungrouped = await (await call('GET', '/api/hq/media?folder=none')).json<{ data: { items: Item[] } }>();
    expect(ungrouped.data.items.map((x) => x.filename)).toEqual(['ロゴ.png']);

    const summary = await (await call('GET', '/api/hq/media/summary')).json<{ data: { total: number; kindTotals: { image: number }; undeliveredTotal: number; ungroupedCount: number; folders: Array<{ name: string; count: number }> } }>();
    expect(summary.data).toMatchObject({ total: 2, kindTotals: { image: 2 }, undeliveredTotal: 2, ungroupedCount: 1 });
    expect(summary.data.folders).toEqual([expect.objectContaining({ name: 'キャンペーン', count: 1 })]);
  });

  it('形式の合わないファイルや別の統括のフォルダには入れない', async () => {
    const jpegAsPng = await call('POST', '/api/hq/media', { filename: 'x.png', data: 'data:image/png;base64,/9j/4AAQ' });
    expect(jpegAsPng.status).toBe(400);
    const pdf = await call('POST', '/api/hq/media', { filename: 'x.pdf', data: 'data:application/pdf;base64,JVBERi0=' });
    expect(pdf.status).toBe(400);
    const otherFolder = await (await call('POST', '/api/hq/media/folders', { name: 'よそ' }, admin({ id: 'staff-other', tenantId: 'tenant-2' }))).json<{ data: { id: string } }>();
    const res = await call('POST', '/api/hq/media', { filename: 'x.png', data: `data:image/png;base64,${PNG}`, folderId: otherFolder.data.id });
    expect(res.status).toBe(422);
    expect(r2.store.size).toBe(0);
  });

  it('名前とフォルダを変え、アーカイブして戻せる', async () => {
    const item = await upload();
    const f = await folder('ロゴ');
    const res = await call('PATCH', `/api/hq/media/${item.id}`, { filename: 'ロゴ_新.png', folderId: f.id });
    expect((await res.json<{ data: Item }>()).data).toMatchObject({ filename: 'ロゴ_新.png', folderId: f.id });
    expect((await call('POST', `/api/hq/media/${item.id}/archive`, {})).status).toBe(200);
    expect((await (await call('GET', '/api/hq/media')).json<{ data: { total: number } }>()).data.total).toBe(0);
    expect((await (await call('GET', '/api/hq/media?archived=1')).json<{ data: { total: number } }>()).data.total).toBe(1);
    expect((await call('POST', `/api/hq/media/${item.id}/restore`, {})).status).toBe(200);
    expect((await (await call('GET', '/api/hq/media')).json<{ data: { total: number } }>()).data.total).toBe(1);
  });

  it('同じ名前のフォルダは作れず、フォルダを消すと中身は未分類に入る', async () => {
    const f = await folder('キャンペーン');
    expect((await call('POST', '/api/hq/media/folders', { name: 'キャンペーン' })).status).toBe(409);
    const item = await upload('a.png', f.id);
    expect((await call('DELETE', `/api/hq/media/folders/${f.id}`)).status).toBe(200);
    const got = await (await call('GET', `/api/hq/media/${item.id}`)).json<{ data: Item }>();
    expect(got.data.folderId).toBeNull();
  });

  it('店へ配ると店の同じ名前のフォルダに入り、二度は配らない', async () => {
    const f = await folder('キャンペーン');
    const item = await upload('年末.png', f.id);
    const res = await call('POST', `/api/hq/media/${item.id}/deliver`, { lineAccountIds: ['account-1', 'account-2'] });
    expect(res.status).toBe(200);
    const body = (await res.json<{ data: { item: Item; deliveries: Array<{ alreadyDelivered: boolean }> } }>()).data;
    expect(body.deliveries.map((d) => d.alreadyDelivered)).toEqual([false, false]);
    expect(body.item.deliveredAccountIds.sort()).toEqual(['account-1', 'account-2']);

    const stored = testDb.raw.prepare(`SELECT m.line_account_id AS account, f.name AS folder, f.kind AS kind FROM media m
      JOIN folders f ON f.id = m.folder_id WHERE m.line_account_id IS NOT NULL ORDER BY m.line_account_id`).all();
    expect(stored).toEqual([
      { account: 'account-1', folder: 'キャンペーン', kind: 'media' },
      { account: 'account-2', folder: 'キャンペーン', kind: 'media' },
    ]);
    const again = await call('POST', `/api/hq/media/${item.id}/deliver`, { lineAccountIds: ['account-1'] });
    expect((await again.json<{ data: { deliveries: Array<{ alreadyDelivered: boolean }> } }>()).data.deliveries[0].alreadyDelivered).toBe(true);
    expect(r2.store.size).toBe(3);

    // 配ったものは消せない（アーカイブはできる）。
    expect((await call('DELETE', `/api/hq/media/${item.id}`)).status).toBe(200);
  });

  it('並びを変えられ、よく使う順は配ったアカウントの多い順になる', async () => {
    await upload('b.png');
    const most = await upload('a.png');
    const once = await upload('c.png');
    await call('POST', `/api/hq/media/${most.id}/deliver`, { lineAccountIds: ['account-1', 'account-2'] });
    await call('POST', `/api/hq/media/${once.id}/deliver`, { lineAccountIds: ['account-1'] });
    const names = async (sort: string) => (await (await call('GET', `/api/hq/media?sort=${sort}`)).json<{ data: { items: Item[] } }>()).data.items.map((x) => x.filename);
    expect(await names('name')).toEqual(['a.png', 'b.png', 'c.png']);
    expect((await names('usage')).slice(0, 2)).toEqual(['a.png', 'c.png']);
    expect(await names('unknown')).toHaveLength(3);
  });

  it('未分類のものは店の未分類に入る', async () => {
    const item = await upload();
    await call('POST', `/api/hq/media/${item.id}/deliver`, { lineAccountIds: ['account-1'] });
    const row = testDb.raw.prepare('SELECT folder_id FROM media WHERE line_account_id = ?').get('account-1') as { folder_id: string | null };
    expect(row.folder_id).toBeNull();
  });

  it('別の統括のアカウントへは配れず、別の統括のメディアは見えない', async () => {
    const item = await upload();
    expect((await call('POST', `/api/hq/media/${item.id}/deliver`, { lineAccountIds: ['account-other'] })).status).toBe(404);
    expect((await call('GET', `/api/hq/media/${item.id}`, undefined, admin({ id: 'staff-other', tenantId: 'tenant-2' }))).status).toBe(404);
    expect((await (await call('GET', '/api/hq/media', undefined, admin({ id: 'staff-other', tenantId: 'tenant-2' }))).json<{ data: { total: number } }>()).data.total).toBe(0);
  });

  it('登録したものはゴミ箱へ移し、保管中は実体を残す', async () => {
    const item = await upload();
    expect((await call('DELETE', `/api/hq/media/${item.id}`)).status).toBe(200);
    expect(r2.store.size).toBe(1);
    expect(testDb.raw.prepare('SELECT COUNT(*) AS n FROM hq_media_trash').get()).toEqual({ n: 1 });
  });

  it('バナー生成の画像は「バナー生成」フォルダに入り、配った記録も引き継ぐ', async () => {
    testDb.raw.prepare("INSERT INTO banner_projects (id, tenant_id, name) VALUES ('p1', ?, '春')").run(DEFAULT_TENANT_ID);
    testDb.raw.prepare("INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key) VALUES ('m1', NULL, 'image', 'banner-1.png', 'image/png', 10, 'banner/x.png')").run();
    testDb.raw.prepare("INSERT INTO banner_images (id, tenant_id, project_id, media_id, source) VALUES ('b1', ?, 'p1', 'm1', 'generated')").run(DEFAULT_TENANT_ID);
    testDb.raw.prepare("INSERT INTO media (id, line_account_id, kind, filename, mime_type, size_bytes, r2_key) VALUES ('m2', 'account-1', 'image', 'banner-1.png', 'image/png', 10, 'media/y.png')").run();
    testDb.raw.prepare("INSERT INTO banner_image_deliveries (id, banner_image_id, line_account_id, media_id) VALUES ('d1', 'b1', 'account-1', 'm2')").run();

    const list = await (await call('GET', '/api/hq/media')).json<{ data: { items: Item[] } }>();
    expect(list.data.items).toEqual([expect.objectContaining({ filename: 'banner-1.png', source: 'banner', deliveredAccountIds: ['account-1'] })]);
    const summary = await (await call('GET', '/api/hq/media/summary')).json<{ data: { folders: Array<{ name: string; count: number }> } }>();
    expect(summary.data.folders).toEqual([expect.objectContaining({ name: 'バナー生成', count: 1 })]);
    expect((await call('DELETE', `/api/hq/media/${list.data.items[0].id}`)).status).toBe(200);
    expect(testDb.raw.prepare("SELECT id FROM media WHERE id='m1'").get()).toBeDefined();

    testDb.raw.prepare("UPDATE banner_images SET deleted_at = '2026-12-16T00:00:00Z' WHERE id = 'b1'").run();
    expect((await (await call('GET', '/api/hq/media')).json<{ data: { total: number } }>()).data.total).toBe(0);
  });

  it('店のスタッフは使えない', async () => {
    expect((await call('GET', '/api/hq/media', undefined, admin({ role: 'staff' }))).status).toBe(403);
  });
});

it.each([0,1])('統括メディアの画像上限ちょうどと1byte超過 %s',async extra=>{
 const bytes=Buffer.alloc(10*1024*1024+extra);bytes.set(Buffer.from(PNG,'base64'));
 const response=await call('POST','/api/hq/media',{filename:'limit.png',mimeType:'image/png',data:bytes.toString('base64')});
 expect(response.status).toBe(extra?413:201);if(extra)expect(await response.text()).not.toContain('本文が大きすぎます');
});
