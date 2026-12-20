import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { hqMediaMessageBoundary } from '../middleware/hq-media-message-boundary.js';
import { richMenuGroups } from './rich-menu-groups.js';
import { templates } from './templates.js';
import { autoReplies } from './auto-replies.js';
import { messageTemplates } from './message-templates.js';
import { richMenus } from './rich-menus.js';

const preview = 'https://worker.test/api/hq/media/synthetic/content';
const published = 'https://worker.test/images/hq-media-published/synthetic.png';
let db: SqliteD1;
let app: Hono<Env>;
const json = (method: string, body?: unknown) => ({ method,
  headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'synthetic-preview-test' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const definition = (uri: string) => ({ accountId: 'account', name: 'Synthetic', chatBarText: 'Menu', size: 'large',
  pages: [{ name: 'Page', orderIndex: 0, areas: [{ boundsX: 0, boundsY: 0, boundsWidth: 2500, boundsHeight: 1686,
    actionType: 'uri', actionData: { uri } }] }] });
beforeEach(() => {
  db = createTestD1();
  db.raw.exec(`INSERT INTO tenants(id,name) VALUES('tenant','Synthetic');
    INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id)
    VALUES('account','Synthetic','synthetic','synthetic','synthetic','tenant');`);
  app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.env = { DB: db.db, IMAGES: { get: async () => null, put: async () => undefined } } as unknown as Env['Bindings'];
    c.set('staff', { id: 'env-owner', name: 'Synthetic', role: 'owner', tenantId: 'tenant', readOnly: false });
    await next();
  });
  app.use('/api/*', hqMediaMessageBoundary);
  app.route('/', richMenuGroups);
  app.route('/', richMenus);
  app.route('/', templates);
  app.route('/', autoReplies);
  app.route('/', messageTemplates);
});
afterEach(() => { db.raw.close(); vi.unstubAllGlobals(); });
async function seed(uri: string, image = false) {
  const response = await app.request('/api/rich-menu-groups', json('POST', definition(published)));
  expect(response.status).toBe(200);
  const { data } = await response.json() as { data: { id: string } };
  // 修正前から保存されていた定義を再現。本文には見本URLを送らない。
  if (image) db.raw.prepare('UPDATE rich_menu_pages SET image_r2_key=? WHERE group_id=?').run(uri, data.id);
  else db.raw.prepare('UPDATE rich_menu_areas SET action_data=? WHERE page_id IN (SELECT id FROM rich_menu_pages WHERE group_id=?)')
    .run(JSON.stringify({ uri }), data.id);
  return data.id;
}
it.each([preview, published])('作成・更新の本文を共通境界で検査する: %s', async uri => {
  const created = await app.request('/api/rich-menu-groups', json('POST', definition(uri)));
  expect(created.status).toBe(uri === preview ? 422 : 200);
  if (uri === preview) expect(await created.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
  const id = await seed(published);
  const updated = await app.request(`/api/rich-menu-groups/${id}`, json('PATCH', { ...definition(uri), expectedVersion: 1 }));
  expect(updated.status).toBe(uri === preview ? 422 : 200);
});
it.each(['duplicate', 'schedule', 'publish', 'test-apply'])(
  '保存済みの見本URLを %s で拒否し、副作用を残さない', async operation => {
    const id = await seed(preview);
    const response = await app.request(`/api/rich-menu-groups/${id}/${operation}`, json('POST',
      operation === 'schedule' ? { mode: 'scheduled', startsAt: '2099-01-01T00:00:00Z' } : {}));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM rich_menu_groups').get()).toEqual({ n: 1 });
    for (const table of ['rich_menu_schedules', 'rich_menu_manual_publish_requests', 'rich_menu_test_applies'])
      expect(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  });
it.each(['duplicate', 'schedule'])('正しい公開URLは %s できる', async operation => {
  const id = await seed(published);
  const response = await app.request(`/api/rich-menu-groups/${id}/${operation}`, json('POST',
    operation === 'schedule' ? { mode: 'scheduled', startsAt: '2099-01-01T00:00:00Z' } : {}));
  expect(response.status).toBe(201);
});
it.each(['duplicate', 'schedule', 'publish'])('保存済みの画像の見本URLも %s で拒否する', async operation => {
  const id = await seed(preview, true);
  const response = await app.request(`/api/rich-menu-groups/${id}/${operation}`, json('POST',
    operation === 'schedule' ? { mode: 'scheduled', startsAt: '2099-01-01T00:00:00Z' } : {}));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
});
it.each([preview, published])('LINE直接作成の areas[].action.uri: %s', async uri => {
  const fetchMock = vi.fn(async () => Response.json({ richMenuId: 'synthetic' }));
  vi.stubGlobal('fetch', fetchMock);
  const response = await app.request('/api/rich-menus?accountId=account', json('POST', {
    size: { width: 2500, height: 1686 }, selected: true, name: 'Synthetic', chatBarText: 'Menu',
    areas: [{ bounds: { x: 0, y: 0, width: 2500, height: 1686 }, action: { type: 'uri', uri } }],
  }));
  expect(response.status).toBe(uri === preview ? 422 : 201);
  expect(fetchMock).toHaveBeenCalledTimes(uri === preview ? 0 : 1);
});

const button = (uri: string) => JSON.stringify({ type: 'bubble', body: { type: 'box', layout: 'vertical',
  contents: [{ type: 'button', action: { type: 'uri', label: 'Open', uri } }] } });
it.each(['/api/templates', '/api/message-templates', '/api/auto-replies', '/api/auto-replies/drafts'])(
  'ボタンを含む保存入口 %s で見本URLを拒否し、公開URLを許す', async path => {
    for (const uri of [preview, published]) {
      const response = await app.request(path, json('POST', {
        accountId: 'account', lineAccountId: 'account', name: 'Synthetic', keyword: 'Synthetic', matchType: 'exact',
        responseType: 'flex', responseContent: button(uri), messageType: 'flex', messageContent: button(uri),
      }));
      expect(response.status).toBe(uri === preview ? 422 : 201);
      if (uri === preview) expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
    }
  });

it.each([preview, published])('外部LINEから取り込むボタンも検査する: %s', async uri => {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/richmenu/synthetic')) return Response.json({ name: 'Synthetic', chatBarText: 'Menu',
      size: { width: 2500, height: 1686 }, areas: [{ bounds: { x: 0, y: 0, width: 2500, height: 1686 },
        action: { type: 'uri', uri } }] });
    if (url.includes('api-data.line.me')) return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } });
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  const response = await app.request('/api/rich-menu-groups/import?accountId=account&richMenuId=synthetic', json('POST'));
  expect(response.status).toBe(uri === preview ? 422 : 200);
  expect(fetchMock).toHaveBeenCalledTimes(uri === preview ? 1 : 4);
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM rich_menu_groups').get()).toEqual({ n: uri === preview ? 0 : 1 });
});
it.each(['/api/auto-replies', '/api/auto-replies/drafts'])(
  '本文にURLを送らないテンプレート参照の保存 %s も検査する', async path => {
    const templateResponse = await app.request('/api/templates', json('POST', {
      accountId: 'account', name: 'Synthetic', messageType: 'flex', messageContent: button(published),
    }));
    const { data } = await templateResponse.json() as { data: { id: string } };
    db.raw.prepare('UPDATE templates SET message_content=? WHERE id=?').run(button(preview), data.id);
    const response = await app.request(path, json('POST', {
      lineAccountId: 'account', name: 'Synthetic', keyword: 'Synthetic', matchType: 'exact', templateId: data.id,
    }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
  });
it.each(['/api/templates', '/api/message-templates', '/api/auto-replies'])(
  'ボタンの更新 %s でも見本URLを拒否し、公開URLを許す', async path => {
    const created = await app.request(path, json('POST', {
      accountId: 'account', lineAccountId: 'account', name: 'Synthetic', keyword: 'Synthetic', matchType: 'exact',
      responseType: 'flex', responseContent: button(published), messageType: 'flex', messageContent: button(published),
    }));
    expect(created.status).toBe(201);
    const { data } = await created.json() as { data: { id: string } };
    for (const uri of [preview, published]) {
      const response = await app.request(`${path}/${data.id}`, json('PUT', {
        name: 'Synthetic', keyword: 'Synthetic', responseType: 'flex', responseContent: button(uri),
        messageType: 'flex', messageContent: button(uri), expectedVersion: 0, expectedDraftRevision: 1,
      }));
      expect(response.status).toBe(uri === preview ? 422 : 200);
      if (uri === preview) expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
    }
  });

it.each(['application/octet-stream', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=synthetic'])(
  'JSON保存APIはContent-Typeの偽装でも検査する: %s', async contentType => {
    for (const path of ['/api/rich-menu-groups', '/api/templates', '/api/message-templates', '/api/auto-replies', '/api/auto-replies/drafts']) {
      for (const uri of [preview, published]) {
        const body = path === '/api/rich-menu-groups' ? definition(uri) : {
          accountId: 'account', lineAccountId: 'account', name: 'Synthetic', keyword: 'Synthetic', matchType: 'exact',
          responseType: 'flex', responseContent: button(uri), messageType: 'flex', messageContent: button(uri),
        };
        const response = await app.request(path, { method: 'POST', headers: { 'Content-Type': contentType }, body: JSON.stringify(body) });
        expect(response.status, `${path}: ${uri}`).toBe(uri === preview ? 422 : path === '/api/rich-menu-groups' ? 200 : 201);
        if (uri === preview) expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
      }
    }
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM rich_menu_groups').get()).toEqual({ n: 1 });
  });

it('自動応答の下書き更新もボタンの行き先を確認する', async () => {
  const settings = { lineAccountId: 'account', keyword: 'Synthetic', matchType: 'exact',
    responseType: 'flex', responseContent: button(published) };
  const created = await app.request('/api/auto-replies/drafts', json('POST', settings));
  expect(created.status).toBe(201);
  const { data } = await created.json() as { data: { autoReplyId: string; versionNumber: number } };
  for (const uri of [preview, published]) {
    const response = await app.request(`/api/auto-replies/${data.autoReplyId}/draft`, json('PUT', {
      ...settings, responseContent: button(uri), expectedVersion: data.versionNumber,
    }));
    expect(response.status).toBe(uri === preview ? 422 : 200);
    if (uri === preview) expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
  }
});

it('自動応答の更新でテンプレート参照からコピーする本文も検査する', async () => {
  const created = await app.request('/api/auto-replies', json('POST', {
    lineAccountId: 'account', keyword: 'Synthetic', responseContent: 'Synthetic',
  }));
  expect(created.status).toBe(201);
  const rule = await created.json() as { data: { id: string } };
  const template = await app.request('/api/templates', json('POST', {
    accountId: 'account', name: 'Synthetic', messageType: 'flex', messageContent: button(published),
  }));
  const { data } = await template.json() as { data: { id: string } };
  db.raw.prepare('UPDATE templates SET message_content=? WHERE id=?').run(button(preview), data.id);
  const response = await app.request(`/api/auto-replies/${rule.data.id}`, json('PUT', { templateId: data.id }));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: 'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE' });
});

it('リッチメニュー画像のバイナリ入口はPNGを壊さず通す', async () => {
  const id = await seed(published);
  const page = db.raw.prepare('SELECT id FROM rich_menu_pages WHERE group_id=?').get(id) as { id: string };
  const png = new Uint8Array(24);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  new DataView(png.buffer).setUint32(16, 2500);
  new DataView(png.buffer).setUint32(20, 1686);
  const uploaded = await app.request(`/api/rich-menu-groups/${id}/pages/${page.id}/image`, {
    method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png,
  });
  expect(uploaded.status).toBe(200);
  const fetchMock = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', fetchMock);
  const direct = await app.request('/api/rich-menus/synthetic/image?accountId=account', {
    method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png,
  });
  expect(direct.status).toBe(200);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
