import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { richMenuGroups } from './rich-menu-groups.js';

// 公開中のメニューを、取り下げずに直して公開し直す。LINE の口だけを見本に替え、残りは本物の DB で確かめる。
let fixture: ReturnType<typeof createTestD1>;
let app: Hono<Env>;
let calls: string[];
let failSwitch: boolean;
let failRelink: boolean;
let made: number;
let failAlias: string;
let alias: Map<string, string>;
let defaultMenu: string | null;

type Menu = { id: string; version: number; publishingGeneration: number; editsGroupId: string | null; status: string; hasUnpublishedEdits?: boolean; editId?: string | null; name: string;
  pages: Array<{ id: string; name: string; orderIndex: number; imageR2Key: string | null; imageContentType: string | null; areas: Array<Record<string, unknown> & { id: string }> }> };
const call = async <T = Menu>(method: string, path: string, body?: unknown, key?: string) => {
  const res = await app.request(`/api/rich-menu-groups${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, { DB: fixture.db, IMAGES: { get: async () => ({ body: new Uint8Array([1]) }) } } as never);
  const json = await res.json().catch(() => ({ success: false })) as { success: boolean; data: T; code?: string; error?: string };
  return { status: res.status, ...json };
};
const rows = (sql: string) => fixture.raw.prepare(sql).all();
const edit = async () => (await call('POST', '/menu/edit', {})).data;
const save = (menu: Menu, patch: Record<string, unknown> = {}) => call('PATCH', `/${menu.id}`, { expectedVersion: menu.version, name: menu.name, chatBarText: 'ひらく', isDefaultForAll: true, pages: menu.pages, ...patch });
const publish = (menu: Menu, key = 'k1') => call<{ groupId: string }>('POST', `/${menu.id}/publish`, {
  expectedVersion: menu.version, expectedPublishGeneration: menu.publishingGeneration,
  expectedImages: menu.pages.map((page) => ({ orderIndex: page.orderIndex, imageR2Key: page.imageR2Key, imageContentType: page.imageContentType })),
}, key);

beforeEach(() => {
  fixture = createTestD1({ foreignKeys: true });
  calls = []; failSwitch = false; failRelink = false; made = 0; failAlias = ''; defaultMenu = 'line-1';
  alias = new Map([['lhx-menu-0', 'line-1'], ['lhx-menu-1', 'line-2']]);
  fixture.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('a','店舗','channel','x','x');
    INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size,status,is_default_for_all,version,default_page_id) VALUES ('menu','a','案内','メニュー','large','published',1,4,'p1');
    INSERT INTO rich_menu_pages(id,group_id,order_index,name,alias_id,line_richmenu_id,image_r2_key,image_content_type) VALUES
      ('p1','menu',0,'トップ','lhx-menu-0','line-1','img-1','image/png'),('p2','menu',1,'タブ','lhx-menu-1','line-2','img-2','image/png');
    INSERT INTO rich_menu_areas(id,page_id,bounds_x,bounds_y,bounds_width,bounds_height,action_type,action_data,intent,label) VALUES
      ('a1','p1',0,0,1250,1686,'uri','{"uri":"https://example.com/old"}','url','サイト'),('a2','p1',1250,0,1250,1686,'richmenuswitch','{"targetPageId":"p2"}','switch','タブへ'),
      ('a3','p2',0,0,2500,1686,'uri','{"uri":"https://example.com/tab"}','url','予約');`);
  app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: 'owner', name: '管理者', role: 'owner', readOnly: false }); await next(); });
  app.route('/', richMenuGroups);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(/^https:\/\/api(-data)?\.line\.me\/v2\/bot\//, '');
    calls.push(`${init?.method ?? 'GET'} ${path}${path.startsWith('richmenu/alias/') || path === 'richmenu/bulk/link' ? ` ${String(init?.body ?? '')}` : ''}`);
    if (path === 'richmenu/list') return Response.json({ richmenus: [] });
    if (path === 'richmenu' && init?.method === 'POST') { made += 1; return Response.json({ richMenuId: `new-${made}` }); }
    if (failSwitch && path.startsWith('richmenu/alias/')) return new Response('down', { status: 500 });
    if (path.startsWith('richmenu/alias/') && init?.method === 'POST') {
      const to = (JSON.parse(String(init.body)) as { richMenuId: string }).richMenuId;
      if (failAlias && path.endsWith(failAlias) && to.startsWith('new-')) return new Response('down', { status: 500 });
      alias.set(path.slice('richmenu/alias/'.length), to);
    }
    if (path.startsWith('user/all/richmenu/')) defaultMenu = path.slice('user/all/richmenu/'.length);
    if (path === 'user/all/richmenu' && init?.method !== 'DELETE') return defaultMenu ? Response.json({ richMenuId: defaultMenu }) : new Response('', { status: 404 });
    if (failRelink && path === 'richmenu/bulk/link') return new Response('down', { status: 500 });
    return Response.json({});
  }));
});
afterEach(() => { fixture.raw.close(); vi.unstubAllGlobals(); });

describe('公開中のメニューを、取り下げずに直す', () => {
  test('直して保存しても、公開するまで元のメニューと LINE は変わらない', async () => {
    const copy = await edit();
    expect(copy).toMatchObject({ editsGroupId: 'menu', status: 'draft', name: '案内' });
    copy.pages[0].areas[0].actionData = { uri: 'https://example.com/new' };
    const saved = await save(copy, { name: '新しい案内' });
    expect(saved.status).toBe(200);
    expect(rows("SELECT name,status,version FROM rich_menu_groups WHERE id='menu'")).toEqual([{ name: '案内', status: 'published', version: 4 }]);
    expect(rows("SELECT action_data FROM rich_menu_areas WHERE id='a1'")).toEqual([{ action_data: '{"uri":"https://example.com/old"}' }]);
    expect(calls).toEqual([]);
    // 開き直すと、続きから直せる。
    expect((await edit()).name).toBe('新しい案内');
    const list = (await call<Menu[]>('GET', '?accountId=a')).data;
    expect(list.map((menu) => [menu.id, menu.name, menu.hasUnpublishedEdits])).toEqual([['menu', '案内', true]]);
  });

  test('公開すると、面とタブの番号を保ったまま入れ替わり、前の形を片付ける', async () => {
    const copy = await edit();
    copy.pages[0].areas[0].actionData = { uri: 'https://example.com/new' };
    const saved = (await save(copy, { name: '新しい案内' })).data;
    const done = await publish(saved);
    expect(done).toMatchObject({ status: 200, data: { groupId: 'menu' } });
    expect(rows('SELECT id,name,status,is_default_for_all FROM rich_menu_groups')).toEqual([{ id: 'menu', name: '新しい案内', status: 'published', is_default_for_all: 1 }]);
    expect(rows('SELECT id,line_richmenu_id,image_r2_key FROM rich_menu_pages ORDER BY order_index')).toEqual([
      { id: 'p1', line_richmenu_id: 'new-1', image_r2_key: 'img-1' }, { id: 'p2', line_richmenu_id: 'new-2', image_r2_key: 'img-2' }]);
    expect(rows('SELECT id,action_data FROM rich_menu_areas ORDER BY id')).toEqual([
      { id: 'a1', action_data: '{"uri":"https://example.com/new"}' }, { id: 'a2', action_data: '{"targetPageId":"p2"}' }, { id: 'a3', action_data: '{"uri":"https://example.com/tab"}' }]);
    expect(calls).toContain('POST user/all/richmenu/new-1');
    expect(calls).toContain('DELETE richmenu/line-1');
    expect(calls).toContain('DELETE richmenu/line-2');
    // 返事が届かずに押し直しても、もう一度は公開しない。
    const before = calls.length;
    expect((await publish(saved)).data.groupId).toBe('menu');
    expect(calls.length).toBe(before);
    // 続けて、もう一度直せる。
    expect((await save(await edit(), { name: '3回目' })).status).toBe(200);
  });

  test('LINE の切り替えに失敗したら、元のメニューも編集中の内容も残る', async () => {
    const saved = (await save(await edit(), { name: '新しい案内' })).data;
    failSwitch = true;
    expect((await publish(saved)).success).toBeFalsy();
    expect(rows('SELECT id,name,status FROM rich_menu_groups ORDER BY id')).toEqual([{ id: 'edit-menu', name: '新しい案内', status: 'draft' }, { id: 'menu', name: '案内', status: 'published' }]);
    expect(rows("SELECT line_richmenu_id FROM rich_menu_pages WHERE id='p1'")).toEqual([{ line_richmenu_id: 'line-1' }]);
    failSwitch = false;
    expect((await publish(saved)).status).toBe(200);
    expect(rows('SELECT id,name FROM rich_menu_groups')).toEqual([{ id: 'menu', name: '新しい案内' }]);
  });

  test('タブを減らして公開すると、減らしたタブの LINE の形も片付ける', async () => {
    const copy = await edit();
    const top = { ...copy.pages[0], areas: [copy.pages[0].areas[0]] };
    expect((await publish((await save(copy, { pages: [top] })).data)).status).toBe(200);
    expect(rows('SELECT id FROM rich_menu_pages')).toEqual([{ id: 'p1' }]);
    expect(calls).toContain('DELETE richmenu/line-2');
    expect(calls.some((line) => line.startsWith('DELETE richmenu/alias/lhx-menu-1'))).toBe(true);
  });

  test('1人ずつ割り当てている友だちは新しい形へ付け替え、できなければ前の形を残す', async () => {
    fixture.raw.exec(`INSERT INTO friends(id,line_account_id,line_user_id) VALUES ('f','a','u1');
      INSERT INTO rich_menu_assignments(id,friend_id,line_account_id,group_id,line_richmenu_id,reason_kind,assigned_at,updated_at) VALUES ('s','f','a','menu','line-1','targeting_rule','2026','2026');`);
    failRelink = true;
    expect((await publish((await save(await edit())).data, 'k1')).status).toBe(200);
    expect(calls).not.toContain('DELETE richmenu/line-1');
    failRelink = false;
    expect((await publish((await save(await edit())).data, 'k2')).status).toBe(200);
    expect(calls).toContain('POST richmenu/bulk/link {"richMenuId":"new-3","userIds":["u1"]}');
    expect(rows('SELECT line_richmenu_id FROM rich_menu_assignments')).toEqual([{ line_richmenu_id: 'new-3' }]);
  });

  test('変更をやめると公開中の内容に戻り、一覧で変えた名前と順番は控えにも入る', async () => {
    await save(await edit(), { name: '直しかけ' });
    expect((await call('PATCH', '/menu', { expectedVersion: 4, name: '一覧で変えた名前' })).status).toBe(200);
    expect((await edit()).name).toBe('一覧で変えた名前');
    expect((await call<{ discarded: boolean }>('DELETE', '/menu/edit')).data.discarded).toBe(true);
    expect((await call('GET', '/menu')).data.editId).toBeNull();
    expect((await call('GET', '/edit-menu')).status).toBe(404);
  });

  test('古い画面の保存は、公開中と、ほかの人の保存を見分けられる', async () => {
    expect((await call('PATCH', '/menu', { expectedVersion: 4, chatBarText: '直接' })).code).toBe('RICH_MENU_PUBLISHED');
    const copy = await edit();
    await save(copy, { name: '先の保存' });
    expect((await save(copy, { name: '後の保存' })).code).toBe('RICH_MENU_VERSION_CONFLICT');
  });

  test('2つ目のタブで失敗したら、1つ目のタブも前の形へ戻し、作った形を残さない', async () => {
    const saved = (await save(await edit(), { name: '新しい案内' })).data;
    failAlias = 'lhx-menu-1';
    expect((await publish(saved)).success).toBeFalsy();
    expect([...alias]).toEqual([['lhx-menu-0', 'line-1'], ['lhx-menu-1', 'line-2']]);
    expect(defaultMenu).toBe('line-1');
    expect(calls).toEqual(expect.arrayContaining(['DELETE richmenu/new-1', 'DELETE richmenu/new-2']));
    expect(calls).not.toContain('DELETE richmenu/line-1');
    failAlias = '';
    expect((await publish(saved)).status).toBe(200);
    expect([...alias.values()]).toEqual(['new-3', 'new-4']);
  });

  test('いまの既定がほかのメニューなら、ボタンの変更だけで既定を奪わない', async () => {
    defaultMenu = 'other';
    expect((await publish((await save(await edit())).data)).status).toBe(200);
    expect(defaultMenu).toBe('other');
  });

  test('既定として公開すると、ほかのメニューの既定の印を下ろす。期間公開の戻し先は残す', async () => {
    fixture.raw.exec(`INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size,status,is_default_for_all) VALUES ('old','a','前の既定','x','large','published',1),('back','a','戻し先','x','large','published',1);
      INSERT INTO rich_menu_schedules(id,group_id,account_id,mode,starts_at,ends_at,restore_group_id,status,restore_default_state,restore_default_line_id,definition_snapshot,idempotency_key,requested_by_staff_id,created_at,updated_at)
        VALUES ('s','old','a','period','2026-12-31T00:00:00Z','2027-02-01T00:00:00Z','back','published','captured','line-1','{}','key','owner','2026','2026');`);
    expect((await publish((await save(await edit())).data)).status).toBe(200);
    expect(rows('SELECT id,is_default_for_all AS d FROM rich_menu_groups ORDER BY id')).toEqual([{ id: 'back', d: 1 }, { id: 'menu', d: 1 }, { id: 'old', d: 0 }]);
    // 期間が終わった時に戻す LINE の番号も、新しい形へそろえる。
    expect(rows('SELECT restore_default_line_id AS id FROM rich_menu_schedules')).toEqual([{ id: 'new-1' }]);
  });

  test('開いた後に、ほかの人が直し始めたか公開していたら、古い内容で始めさせない', async () => {
    await save(await edit(), { name: 'Bさんの変更' });
    expect((await call('POST', '/menu/edit', { expectedVersion: 4 })).code).toBe('RICH_MENU_VERSION_CONFLICT');
    expect((await publish(await edit())).status).toBe(200);
    expect((await call('POST', '/menu/edit', { expectedVersion: 4 })).code).toBe('RICH_MENU_VERSION_CONFLICT');
    expect((await call('GET', '/menu')).data.editId).toBeNull();
  });

  test('2つ目のタブを割り当てた友だちは、新しい形の2つ目のタブへ付け替える', async () => {
    fixture.raw.exec(`INSERT INTO friends(id,line_account_id,line_user_id) VALUES ('f1','a','u1'),('f2','a','u2');
      INSERT INTO rich_menu_assignments(id,friend_id,line_account_id,group_id,line_richmenu_id,reason_kind,assigned_at,updated_at) VALUES
        ('s1','f1','a','menu','line-1','targeting_rule','2026','2026'),('s2','f2','a','menu','line-2','targeting_rule','2026','2026');`);
    expect((await publish((await save(await edit())).data)).status).toBe(200);
    expect(rows('SELECT friend_id,line_richmenu_id FROM rich_menu_assignments ORDER BY friend_id')).toEqual([{ friend_id: 'f1', line_richmenu_id: 'new-1' }, { friend_id: 'f2', line_richmenu_id: 'new-2' }]);
  });

  test('控えには日時の予約を付けられず、予約の一覧は元のメニューの物を見せる', async () => {
    fixture.raw.exec(`INSERT INTO rich_menu_schedules(id,group_id,account_id,mode,starts_at,status,definition_snapshot,idempotency_key,requested_by_staff_id,created_at,updated_at)
        VALUES ('s','menu','a','scheduled','2027-02-01T00:00:00Z','scheduled','{}','key','owner','2026','2026');`);
    await edit();
    expect((await call('POST', '/edit-menu/schedule', { mode: 'scheduled', startsAt: '2027-03-01T00:00:00Z' }, 'k')).status).toBe(409);
    expect((await call<Array<{ id: string }>>('GET', '/edit-menu/schedules')).data.map((row) => row.id)).toEqual(['s']);
  });

  test('公開している途中は、編集中の内容を消せず、保存もできない', async () => {
    const copy = await edit();
    fixture.raw.exec("UPDATE rich_menu_groups SET publishing_owner='x',publishing_expires_at='2999-01-01T00:00:00.000Z' WHERE id='menu'");
    expect((await call('DELETE', '/menu/edit')).status).toBe(409);
    expect((await save(copy, { name: '途中の保存' })).status).toBe(409);
    expect((await edit()).name).toBe('案内');
  });
});
