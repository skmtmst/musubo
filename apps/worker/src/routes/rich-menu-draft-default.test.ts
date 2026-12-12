import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { richMenuGroups } from './rich-menu-groups.js';

let fixture: ReturnType<typeof createTestD1>;
let app: Hono<Env>;
let role = 'owner';
const line = vi.fn();
beforeEach(() => {
  fixture = createTestD1();
  role = 'owner';
  fixture.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('a','店舗','channel','x','x');
    INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size,status,is_default_for_all,version,publishing_generation) VALUES ('menu','a','案内','メニュー','large','draft',1,4,2);
    INSERT INTO rich_menu_pages(id,group_id,order_index,name,alias_id) VALUES ('p','menu',0,'ページ','lhx-menu-0');`);
  app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id:'owner', name:'管理者', role: role as 'owner', readOnly:role === 'viewer' }); await next(); });
  app.route('/', richMenuGroups);
  line.mockReset().mockImplementation(async (url: string) => Response.json(url.includes('/alias/list') ? { aliases: [] } : { richmenus: [] }));
  vi.stubGlobal('fetch', line);
});
afterEach(() => { fixture.raw.close(); vi.unstubAllGlobals(); });
const request = (version = 4, generation = 2) => app.request('/api/rich-menu-groups/menu/clear-draft-default', {
  method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({expectedVersion:version, expectedPublishGeneration:generation}),
}, { DB:fixture.db });
const marked = () => fixture.raw.prepare("SELECT is_default_for_all FROM rich_menu_groups WHERE id='menu'").get();

describe('未公開下書きの既定解除', () => {
  test('画像保存で世代が進んだ未登録下書きも、確認後に印を外して削除できる', async () => {
    const check = await app.request('/api/rich-menu-groups/menu/delete-impact', {}, {DB:fixture.db});
    expect((await check.json() as {data:{canClearDraftDefault:boolean}}).data.canClearDraftDefault).toBe(true);
    expect((await request()).status).toBe(200);
    expect(marked()).toEqual({is_default_for_all:0});
    const removed = await app.request('/api/rich-menu-groups/menu?expectedVersion=5', {method:'DELETE'}, {DB:fixture.db});
    expect(removed.status).toBe(200);
  });
  test.each([
    "UPDATE rich_menu_groups SET status='published' WHERE id='menu'",
    "UPDATE rich_menu_groups SET publishing_at='2026',publishing_owner='run' WHERE id='menu'",
    "UPDATE rich_menu_pages SET line_richmenu_id='line' WHERE id='p'",
    "INSERT INTO rich_menu_manual_publish_requests(id,group_id,account_id,definition_snapshot,request_fingerprint,idempotency_key,status,requested_by_staff_id,created_at,updated_at) VALUES ('r','menu','a','{}','f','k','failed','owner','2026','2026')",
    "INSERT INTO rich_menu_test_applies(id,group_id,account_id,staff_id,line_user_id,status,idempotency_key,created_at,updated_at) VALUES ('t','menu','a','owner','u','failed','k','2026','2026')",
    "INSERT INTO rich_menu_publish_runs(id,group_id,idempotency_key,mode,status) VALUES ('run','menu','k','publish','failed')",
    "INSERT INTO rich_menu_schedules(id,group_id,account_id,starts_at,definition_snapshot,status,created_at,updated_at,mode,idempotency_key,requested_by_staff_id) VALUES ('s','menu','a','2026','{}','scheduled','2026','2026','scheduled','k','owner')",
  ])('公開・資源・実行の疑いがあれば外さず消さない: %s', async (sql) => {
    fixture.raw.exec(sql);
    expect((await request()).status).toBe(409);
    expect(marked()).toEqual({is_default_for_all:1});
    expect((await app.request('/api/rich-menu-groups/menu?expectedVersion=4', {method:'DELETE'}, {DB:fixture.db})).status).toBe(409);
  });
  test('ほかの予約の戻す先に指定されている場合も外さない', async () => {
    fixture.raw.exec(`INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size) VALUES ('other','a','別の案内','開く','large');
      INSERT INTO rich_menu_schedules(id,group_id,account_id,starts_at,definition_snapshot,status,created_at,updated_at,mode,idempotency_key,requested_by_staff_id,restore_group_id)
      VALUES ('s','other','a','2026','{}','scheduled','2026','2026','scheduled','k','owner','menu');`);
    expect((await request()).status).toBe(409);
    expect(marked()).toEqual({is_default_for_all:1});
  });
  test('割り当ての記録があれば外さない', async () => {
    fixture.raw.exec(`INSERT INTO friends(id,line_account_id,line_user_id) VALUES ('f','a','u');
      INSERT INTO rich_menu_assignments(id,friend_id,line_account_id,group_id,line_richmenu_id,reason_kind,assigned_at,updated_at)
      VALUES ('assignment','f','a','menu','line','test','2026','2026');`);
    expect((await request()).status).toBe(409);
    expect(marked()).toEqual({is_default_for_all:1});
  });
  test.each(['legacy', 'alias'])('LINEに未記録の資源が残る場合も外さない: %s', async (kind) => {
    line.mockImplementation(async (url: string) => Response.json(url.includes('/alias/list')
      ? {aliases:kind === 'alias' ? [{richMenuAliasId:'lhx-menu-0',richMenuId:'orphan'}] : []}
      : {richmenus:kind === 'legacy' ? [{richMenuId:'orphan',name:'menu - 古いページ'}] : []}));
    expect((await request()).status).toBe(409);
    expect(marked()).toEqual({is_default_for_all:1});
  });
  test.each(['network', 'malformed'])('LINEの有無を確認できなければ止める: %s', async (mode) => {
    if (mode === 'network') line.mockRejectedValue(new Error('network'));
    else line.mockResolvedValue(Response.json({}));
    expect((await request()).status).toBe(503);
    expect(marked()).toEqual({is_default_for_all:1});
    const checked = await app.request('/api/rich-menu-groups/menu/delete-impact', {}, {DB:fixture.db});
    expect((await checked.json() as {data:{canClearDraftDefault:boolean}}).data.canClearDraftDefault).toBe(false);
    expect((await app.request('/api/rich-menu-groups/menu?expectedVersion=4', {method:'DELETE'}, {DB:fixture.db})).status).toBe(409);
  });
  test('読み取り後に公開が始まったら印を外さない', async () => {
    line.mockImplementation(async (url: string) => {
      fixture.raw.exec("UPDATE rich_menu_groups SET publishing_at='2026',publishing_owner='run',publishing_generation=3 WHERE id='menu'");
      return Response.json(url.includes('/alias/list') ? {aliases:[]} : {richmenus:[]});
    });
    expect((await request()).status).toBe(409);
    expect(marked()).toEqual({is_default_for_all:1});
  });
  test('古い版・世代は拒否する', async () => {
    expect((await request(3)).status).toBe(409);
    expect((await request(4,1)).status).toBe(409);
    expect(marked()).toEqual({is_default_for_all:1});
  });
  test('閲覧のみは書き込めない', async () => {
    role = 'viewer';
    expect((await request()).status).toBe(403);
    expect(marked()).toEqual({is_default_for_all:1});
  });
});
