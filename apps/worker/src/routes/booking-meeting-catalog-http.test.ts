import { Hono } from 'hono';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
vi.mock('../services/account-access.js', () => ({ canAccessAllLineAccounts: vi.fn(async () => true) }));
const { default: booking } = await import('./booking.js');
const { styles } = await import('./styles.js');
let database: SqliteD1;
let app: Hono<Env>;
beforeEach(() => {
  database = createTestD1();
  database.raw.exec(`
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,liff_id)
      VALUES('a','channel','QA','token','secret','liff-a');
    INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price)
      VALUES('m','a','QA',30,0);
  `);
  app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'owner', name: 'QA', role: 'owner', readOnly: false }); await next(); });
  app.route('/', styles);
  app.route('/', booking);
});
afterEach(() => database.raw.close());

test.each(['customer_choice', 'online', 'in_person'])('保存した会い方 %s が管理画面の編集用一覧とLIFFメニューにも返る', async (mode) => {
  const saved = await app.request('/api/dashboard/style/menus/m?account_id=a', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedVersion: 1, meetingMode: mode }),
  }, { DB: database.db });
  expect(saved.status).toBe(200);
  expect(database.raw.prepare('SELECT meeting_mode FROM menus WHERE id=?').get('m')).toEqual({ meeting_mode: mode });
  const adminResponse = await app.request('/api/booking/admin/menus?account_id=a', {}, { DB: database.db });
  expect(adminResponse.status).toBe(200);
  const adminBody = await adminResponse.json() as { menus: Array<{ id: string; meeting_mode: string }> };
  expect(adminBody.menus).toContainEqual(expect.objectContaining({ id: 'm', meeting_mode: mode }));
  const response = await app.request('/api/liff/booking/menus?liffId=liff-a', {}, { DB: database.db });
  expect(response.status).toBe(200);
  const body = await response.json() as { menus: Array<{ id: string; meeting_mode: string }> };
  expect(body.menus).toContainEqual(expect.objectContaining({ id: 'm', meeting_mode: mode }));
});


const menuBody = { name: '面談', duration_minutes: 30, base_price: 0, price_mode: 'free' };
const writeMenu = (method: string, body: Record<string, unknown>, id = 'm') => app.request(
  `/api/booking/admin/menus${method === 'POST' ? '' : '/' + id}?account_id=a`,
  { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, { DB: database.db },
);
async function expectMeetingMode(id: string, mode: string) {
  expect(database.raw.prepare('SELECT meeting_mode FROM menus WHERE id=?').get(id)).toEqual({ meeting_mode: mode });
  for (const url of ['/api/booking/admin/menus?account_id=a', '/api/liff/booking/menus?liffId=liff-a']) {
    const response = await app.request(url, {}, { DB: database.db });
    expect(response.status).toBe(200);
    const body = await response.json() as { menus: Array<{ id: string; meeting_mode: string }> };
    expect(body.menus).toContainEqual(expect.objectContaining({ id, meeting_mode: mode }));
  }
}

test.each(['customer_choice', 'online', 'in_person'])('POSTとPUTの会い方 %s をSQLiteへ保存し、読み直しても同じ値を返す', async (mode) => {
  const created = await writeMenu('POST', { ...menuBody, meeting_mode: mode });
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  await expectMeetingMode(id, mode);
  // 初期値が同じでも偶然通らないよう、別の値から変更する。
  database.raw.prepare('UPDATE menus SET meeting_mode=? WHERE id=?').run(mode === 'online' ? 'in_person' : 'online', id);
  const updated = await writeMenu('PUT', { ...menuBody, expectedVersion: 1, meeting_mode: mode }, id);
  expect(updated.status).toBe(200);
  await expectMeetingMode(id, mode);
  database.raw.prepare('UPDATE menus SET meeting_mode=? WHERE id=?').run(mode === 'online' ? 'in_person' : 'online', id);
  const patched = await writeMenu('PATCH', { expectedVersion: 2, meeting_mode: mode }, id);
  expect(patched.status).toBe(200);
  await expectMeetingMode(id, mode);
  const stale = await writeMenu('PUT', { ...menuBody, expectedVersion: 1, meeting_mode: 'in_person' }, id);
  expect(stale.status).toBe(409);
  await expectMeetingMode(id, mode);
});

test.each(['invalid', '', null, 1, {}, []])('不正な会い方 %j は作成・編集とも400で拒否して既存値を保つ', async (mode) => {
  for (const method of ['POST', 'PUT', 'PATCH']) {
    const response = await writeMenu(method, { ...menuBody, expectedVersion: 1, meeting_mode: mode });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ fields: { meeting_mode: expect.any(String) } });
  }
  expect(database.raw.prepare('SELECT count(*) n FROM menus').get()).toEqual({ n: 1 });
  await expectMeetingMode('m', 'in_person');
});

test('会い方を送らない既存クライアントは作成時の既定値と編集前の値を保つ', async () => {
  const created = await writeMenu('POST', menuBody);
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: string };
  await expectMeetingMode(id, 'in_person');
  database.raw.prepare("UPDATE menus SET meeting_mode='online' WHERE id=?").run(id);
  expect((await writeMenu('PUT', { ...menuBody, expectedVersion: 1 }, id)).status).toBe(200);
  await expectMeetingMode(id, 'online');
});


test('会い方を指定しない公開停止PATCHでも保存済みの会い方を保つ', async () => {
  database.raw.prepare("UPDATE menus SET meeting_mode='customer_choice' WHERE id='m'").run();
  const response = await writeMenu('PATCH', { expectedVersion: 1, is_active: 0 });
  expect(response.status).toBe(200);
  expect(database.raw.prepare('SELECT meeting_mode, is_active, version FROM menus WHERE id=?').get('m'))
    .toEqual({ meeting_mode: 'customer_choice', is_active: 0, version: 2 });
  // 停止したメニューはLIFFに出ないので、管理画面の一覧で取得した値を確認する。
  const admin = await app.request('/api/booking/admin/menus?account_id=a', {}, { DB: database.db });
  expect(admin.status).toBe(200);
  expect(await admin.json()).toMatchObject({ menus: expect.arrayContaining([
    expect.objectContaining({ id: 'm', meeting_mode: 'customer_choice', is_active: 0 }),
  ]) });
});
