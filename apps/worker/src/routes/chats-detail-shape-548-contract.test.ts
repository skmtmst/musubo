import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';

import { chats } from './chats.js';

// チャット詳細の応答形式を確かめる。
// `GET /api/chats/:id` のメッセージは `direction` / `messageType` / `source` /
// `sentByStaffName` / `scenarioName` の形で返る。`senderType` は存在しない。
// 画面の型（`api.ts` の `ChatDetailMessage`）とここがずれると、向きの
// 分岐が誤表示になる。

const owner: AuthenticatedStaff = {
  id: 'owner-1', name: 'オーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1',
};

function chatsApp(db: D1Database, actor: AuthenticatedStaff = owner) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db, LINE_CHANNEL_ACCESS_TOKEN: 'default-token', WORKER_URL: 'https://worker.example' } as Env['Bindings'];
    c.set('staff', actor);
    await next();
  });
  instance.route('/', chats);
  return instance;
}

function seedTenantsAndAccounts(db: SqliteD1): void {
  db.raw.prepare("INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1')").run();
  db.raw.prepare(`
    INSERT INTO line_accounts
      (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('account-1', 'channel-1', '店舗1', 'token-1', 'secret-1', 1, 'tenant-1')
  `).run();
}

describe('#548-7 会話詳細のメッセージは実応答の形で返る', () => {
  let testDb: SqliteD1;
  beforeEach(() => {
    testDb = createTestD1();
    seedTenantsAndAccounts(testDb);
    insertFriend(testDb.raw, 'friend-shape', { line_account_id: 'account-1' });
    testDb.raw.prepare(
      `INSERT INTO messages_log (id, friend_id, direction, message_type, content, source, created_at)
       VALUES ('shape-in', 'friend-shape', 'incoming', 'text', 'こんにちは', 'user', '2026-09-08T10:00:00.000Z'),
              ('shape-out', 'friend-shape', 'outgoing', 'text', 'いらっしゃいませ', 'operator', '2026-09-08T10:01:00.000Z')`,
    ).run();
  });
  afterEach(() => {
    testDb.raw.close();
  });

  it('向き・種別・出どころ・職員名・シナリオ名を持ち、senderType は持たない', async () => {
    const response = await chatsApp(testDb.db).request('/api/chats/friend-shape', {}, {
      DB: testDb.db,
    } as Env['Bindings']);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      data: { messages: Array<Record<string, unknown>> };
    };
    expect(body.data.messages).toHaveLength(2);
    expect(body.data.messages[0]).toMatchObject({
      id: 'shape-in',
      direction: 'incoming',
      messageType: 'text',
      content: 'こんにちは',
      source: 'user',
      sentByStaffName: null,
      scenarioName: null,
    });
    expect(body.data.messages[1]).toMatchObject({
      id: 'shape-out',
      direction: 'outgoing',
      source: 'operator',
    });
    for (const message of body.data.messages) {
      expect(message).not.toHaveProperty('senderType');
    }
  });

  it('本名と注目印を実際の友だち情報から返し、未設定と区別する', async () => {
    testDb.raw.prepare('UPDATE friends SET real_name = ?, metadata = ? WHERE id = ?')
      .run('実名の見本', JSON.stringify({ __attention: '1' }), 'friend-shape');
    const getDetail = async () => {
      const response = await chatsApp(testDb.db).request('/api/chats/friend-shape', {}, { DB: testDb.db } as Env['Bindings']);
      expect(response.status).toBe(200);
      return (await response.json() as { data: Record<string, unknown> }).data;
    };
    expect(await getDetail()).toMatchObject({ friendRealName: '実名の見本', isAttention: true });
    testDb.raw.prepare("UPDATE friends SET real_name = NULL, metadata = '{}' WHERE id = ?").run('friend-shape');
    expect(await getDetail()).toMatchObject({ friendRealName: null, isAttention: false });
  });
  it('受信箱だけの担当者も許可済みの会話の所属店を確認でき、別店は隠す',async()=>{
    const actor:AuthenticatedStaff={id:'sample-chat-staff',name:'見本の担当',role:'staff',readOnly:false,tenantId:'tenant-1',assignedLineAccountId:'account-1',permissionKeys:['/chats']};
    testDb.raw.exec("INSERT INTO staff_members(id,name,role,api_key,tenant_id,account_scope,permission_keys) VALUES('sample-chat-staff','見本の担当','staff','unused','tenant-1','accounts','[\"/chats\"]'); INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES('sample-chat-staff','account-1','2026-12-12')");
    const visible=await chatsApp(testDb.db,actor).request('/api/chats/friend-shape',{}, {DB:testDb.db} as Env['Bindings']);
    expect(visible.status).toBe(200);
    expect(await visible.json()).toMatchObject({data:{lineAccountId:'account-1'}});
    testDb.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,is_active,tenant_id) VALUES('account-2','channel-2','見本の別店','unused','unused',1,'tenant-1')");
    insertFriend(testDb.raw,'sample-other-store',{line_account_id:'account-2'});
    const hidden=await chatsApp(testDb.db,actor).request('/api/chats/sample-other-store',{}, {DB:testDb.db} as Env['Bindings']);
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(await hidden.json())).not.toContain('account-2');
  });

});
