import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import booking from './booking.js';
import { friendAttributes } from './friend-attributes.js';

let testDb: SqliteD1;
const owner: AuthenticatedStaff = { id: 'env-owner', name: '見本の担当者', role: 'owner', readOnly: false, tenantId: 'tenant-a' };
function appFor(staff: AuthenticatedStaff = owner) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.env = { DB: testDb.db } as Env['Bindings']; c.set('staff', { ...staff }); await next(); });
  app.route('/', booking); app.route('/', friendAttributes);
  return app;
}
function request(method: string, suffix: string, body?: unknown, staff = owner, account = 'a') {
  return appFor(staff).request(`/api/booking/admin/menus${suffix}?account_id=${account}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const content = { name: '見本メニュー', category_label: '既存カテゴリ', duration_minutes: 60, base_price: 1000, price_mode: 'fixed' };
beforeEach(() => {
  testDb = createTestD1({ foreignKeys: true });
  testDb.raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant-a','見本A'),('tenant-b','見本B');
    INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('a','見本A','a','s','t','tenant-a'),('b','見本B','b','s','t','tenant-b'),('c','同じ会社の別店','c','s','t','tenant-a');
    INSERT INTO folders(id,kind,name,account_id) VALUES('folder-a','booking_menu','予約','a'),('folder-a2','booking_menu','追加','a'),('folder-b','booking_menu','別店','b'),('folder-c','booking_menu','同社の別店','c'),('template','template','別種類','a');
    INSERT INTO menus(id,line_account_id,name,category_label,duration_minutes,base_price,folder_id) VALUES('menu-a','a','見本A','既存カテゴリ',60,1000,'folder-a'),('menu-b','b','見本B','既存カテゴリ',30,2000,'folder-b'),('menu-c','c','同社の別店メニュー','分類を保持',30,1500,'folder-c');`);
});
afterEach(() => testDb.raw.close());

describe('予約メニューのフォルダAPI', () => {
  it('同じテナントの別店舗でも一覧・割当・削除の店舗境界を守る', async () => {
    for (const [account, ownFolder, otherFolder] of [['a', 'folder-a', 'folder-c'], ['c', 'folder-c', 'folder-a']]) {
      const response = await appFor().request(`/api/folders?kind=booking_menu&account_id=${account}`);
      expect(response.status).toBe(200);
      const body = await response.json<{data:Array<{id:string}>}>();
      expect(body.data.some(folder => folder.id === ownFolder)).toBe(true);
      expect(body.data.some(folder => folder.id === otherFolder)).toBe(false);
    }
    const before = testDb.raw.prepare("SELECT * FROM menus WHERE id='menu-a'").get();
    expect((await request('PATCH', '/menu-a', { folder_id: 'folder-c', expectedVersion: 1 })).status).toBe(400);
    expect(testDb.raw.prepare("SELECT * FROM menus WHERE id='menu-a'").get()).toEqual(before);
    expect((await request('PATCH', '/menu-c', { folder_id: 'folder-a', expectedVersion: 1 })).status).toBe(404);
    expect((await appFor().request('/api/folders/folder-c?account_id=a', { method: 'DELETE' })).status).toBe(404);
    expect(testDb.raw.prepare("SELECT folder_id FROM menus WHERE id='menu-c'").get()).toEqual({ folder_id: 'folder-c' });
    expect(testDb.raw.prepare("SELECT id FROM folders WHERE id='folder-c'").get()).toEqual({ id: 'folder-c' });
  });
  it('ソフト削除したメニューをフォルダ・未分類の件数から除き、別店舗も数えない', async () => {
    testDb.raw.exec(`UPDATE menus SET deleted_at='2026-12-15T00:00:00Z' WHERE id='menu-a';
      INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price,deleted_at) VALUES('live-unfiled','a','未分類',30,1000,NULL),('dead-unfiled','a','削除済み',30,1000,'2026-12-15T00:00:00Z');`);
    const response = await appFor().request('/api/folders?kind=booking_menu&account_id=a');
    expect(response.status).toBe(200);
    const body = await response.json<{data:Array<{id:string;itemCount:number}>;unfiledCount:number}>();
    expect(body.data.find(folder => folder.id === 'folder-a')?.itemCount).toBe(0);
    expect(body.unfiledCount).toBe(1);
    expect(body.data.some(folder => folder.id === 'folder-c')).toBe(false);
    expect(testDb.raw.prepare("SELECT deleted_at FROM menus WHERE id='menu-a'").get()).toEqual({ deleted_at: '2026-12-15T00:00:00Z' });
  });
  it('フォルダ削除APIでメニューを消さず未分類へ戻し、既存カテゴリを保持する', async () => {
    const folder = testDb.raw.prepare("SELECT revision FROM folders WHERE id='folder-a'").get() as { revision: number };
    const response = await appFor().request(`/api/folders/folder-a?account_id=a&expectedRevision=${folder.revision}`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
    expect(testDb.raw.prepare("SELECT folder_id,category_label,deleted_at FROM menus WHERE id='menu-a'").get()).toEqual({ folder_id: null, category_label: '既存カテゴリ', deleted_at: null });
    expect(testDb.raw.prepare("SELECT id FROM folders WHERE id='folder-a'").get()).toBeUndefined();
    const list = await request('GET', '');
    expect((await list.json<{menus:Array<{id:string;folder_id:string|null}>}>()).menus).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'menu-a', folder_id: null })]));
  });
  it('作成・一覧・版に所属を返し、カテゴリを維持する', async () => {
    const response = await request('POST', '', { ...content, folder_id: 'folder-a' });
    expect(response.status).toBe(201);
    const created = await response.json<{id:string}>();
    const list = await request('GET', '');
    expect(list.status).toBe(200);
    const body = await list.json<{menus:Array<{id:string;folder_id:string;category_label:string}>}>();
    expect(body.menus.find(menu => menu.id === created.id)).toMatchObject({ folder_id: 'folder-a', category_label: '既存カテゴリ' });
    expect(body.menus.some(menu => menu.id === 'menu-b')).toBe(false);
    expect(testDb.raw.prepare('SELECT folder_id FROM menu_versions WHERE menu_id=?').get(created.id)).toEqual({ folder_id: 'folder-a' });
  });
  it('省略は所属を維持し、明示nullは未分類へ戻す', async () => {
    expect((await request('PUT', '/menu-a', { ...content, expectedVersion: 1 })).status).toBe(200);
    expect(testDb.raw.prepare("SELECT folder_id FROM menus WHERE id='menu-a'").get()).toEqual({ folder_id: 'folder-a' });
    expect((await request('PATCH', '/menu-a', { folder_id: null, expectedVersion: 2 })).status).toBe(200);
    expect(testDb.raw.prepare("SELECT folder_id,category_label FROM menus WHERE id='menu-a'").get()).toEqual({ folder_id: null, category_label: '既存カテゴリ' });
  });
  it.each(['folder-b', 'template', 'missing', 123, ''])('別店・別種類・存在しない所属や不正値 %s を拒否する', async folder_id => {
    const before = testDb.raw.prepare("SELECT * FROM menus WHERE id='menu-a'").get();
    expect((await request('PATCH', '/menu-a', { folder_id, expectedVersion: 1 })).status).toBe(400);
    expect(testDb.raw.prepare("SELECT * FROM menus WHERE id='menu-a'").get()).toEqual(before);
  });
  it('別テナントの店と、同じ要求の店に属さないメニューへ書き込めない', async () => {
    expect((await request('GET', '', undefined, owner, 'b')).status).toBe(403);
    expect((await request('PATCH', '/menu-b', { folder_id: 'folder-a', expectedVersion: 1 })).status).toBe(404);
    expect(testDb.raw.prepare("SELECT folder_id,version FROM menus WHERE id='menu-b'").get()).toEqual({ folder_id: 'folder-b', version: 1 });
  });
  it('権限のない担当者の所属変更とフォルダ作成を拒む', async () => {
    const staff: AuthenticatedStaff = { ...owner, id: 'staff', role: 'staff', permissionKeys: [] };
    expect((await request('PATCH', '/menu-a', { folder_id: null, expectedVersion: 1 }, staff)).status).toBe(403);
    const response = await appFor(staff).request('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'booking_menu', name: '拒否', accountId: 'a' }) });
    expect(response.status).toBe(403);
  });
  it('共通フォルダの作成には店が必要で、他店の分類・件数を返さない', async () => {
    const app = appFor();
    const missing = await app.request('/api/folders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'booking_menu', name: '予約' }) });
    expect(missing.status).toBe(400);
    const response = await app.request('/api/folders?kind=booking_menu&account_id=a');
    expect(response.status).toBe(200);
    const body = await response.json<{data:Array<{id:string;itemCount:number}>}>();
    expect(body.data.map(folder => folder.id)).toEqual(expect.arrayContaining(['folder-a', 'folder-a2']));
    expect(body.data.some(folder => folder.id === 'folder-b')).toBe(false);
    expect(body.data.find(folder => folder.id === 'folder-a')?.itemCount).toBe(1);
  });
  it.each([false, true])('版を戻すと当時の所属へ戻り、削除済みなら未分類になる（削除=%s）', async deleted => {
    const createdResponse = await request('POST', '', { ...content, folder_id: 'folder-a' });
    const created = await createdResponse.json<{id:string}>();
    expect((await request('PATCH', `/${created.id}`, { folder_id: 'folder-a2', expectedVersion: 1 })).status).toBe(200);
    if (deleted) testDb.raw.exec("DELETE FROM folders WHERE id='folder-a'");
    const reverted = await request('POST', `/${created.id}/versions/1/revert`, { expectedVersion: 2 });
    expect(reverted.status).toBe(200);
    expect(testDb.raw.prepare('SELECT folder_id,category_label FROM menus WHERE id=?').get(created.id)).toEqual({ folder_id: deleted ? null : 'folder-a', category_label: '既存カテゴリ' });
  });
  it('同じ版からの同時保存は片方だけ成功し、所属と履歴が一致する', async () => {
    const responses = await Promise.all([
      request('PATCH', '/menu-a', { folder_id: 'folder-a2', expectedVersion: 1 }),
      request('PATCH', '/menu-a', { folder_id: null, expectedVersion: 1 }),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    const row = testDb.raw.prepare("SELECT folder_id,version FROM menus WHERE id='menu-a'").get() as {folder_id:string|null;version:number};
    expect(row.version).toBe(2);
    expect(testDb.raw.prepare("SELECT folder_id FROM menu_versions WHERE menu_id='menu-a' AND version_number=2").get()).toEqual({ folder_id: row.folder_id });
  });
});
