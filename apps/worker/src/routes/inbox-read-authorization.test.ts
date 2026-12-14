import { afterEach, beforeEach, expect, test } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { authMiddleware } from '../middleware/auth.js';
import { chats } from './chats.js';
import { supportInbox } from './support-inbox.js';
import { instagram } from './instagram.js';
import { featureEnforcementMiddleware } from '../middleware/feature-enforcement.js';

let fixture: SqliteD1;
const bindings = () => ({ DB: fixture.db }) as Env['Bindings'];
beforeEach(() => {
  fixture = createTestD1({ foreignKeys: true });
  fixture.raw.exec(`
    INSERT INTO tenants(id,name) VALUES ('other-tenant','別の組織');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES
      ('account-a','a','見本A','unused','unused'),('account-b','b','見本B','unused','unused');
    INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id)
      VALUES ('account-c','c','見本C','unused','unused','other-tenant');
    INSERT INTO staff_members(id,name,role,access_level,api_key,account_scope,permission_keys,view_permission_keys) VALUES
      ('reader','閲覧者','staff','read_only','fixture-read-key','accounts','[]','["/chats"]'),
      ('other','別の担当','staff','full','fixture-other-key','all','["/chats"]','[]'),
      ('email-reader','メール閲覧者','staff','read_only','fixture-mail-key','all','[]','["/chats"]');
    INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('reader','account-a','2026-12-01');
    INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES
      ('friend-a','line-a','見本A','account-a'),('friend-b','line-b','見本B','account-b'),
      ('friend-c','line-c','見本C','account-c'),('no-chat','line-no-chat','初回受信','account-a');
    INSERT INTO chats(id,friend_id,status,assignee_staff_id,revision,created_at,updated_at) VALUES
      ('chat-a','friend-a','resolved','other',7,'2026-12-01','2026-12-01'),('chat-b','friend-b','in_progress','other',3,'2026-12-01','2026-12-01'),
      ('chat-c','friend-c','on_hold','other',2,'2026-12-01','2026-12-01');
    INSERT INTO messages_log(id,friend_id,direction,message_type,content,created_at) VALUES
      ('msg-a','friend-a','incoming','text','見本','2026-12-01T10:00:00Z'),
      ('msg-b','friend-b','incoming','text','見本','2026-12-01T10:00:00Z'),
      ('msg-c','friend-c','incoming','text','見本','2026-12-01T10:00:00Z'),
      ('msg-no-chat','no-chat','incoming','text','見本','2026-12-01T10:00:00Z');
    INSERT INTO inbox_staff_reads(staff_id,channel,conversation_id,last_read_at,updated_at)
      VALUES ('other','line','friend-a','2026-11-01T10:00:00Z','2026-11-01T10:00:00Z');
    INSERT INTO support_email_threads(id,customer_email,subject,normalized_subject,status,last_incoming_at,last_message_at,created_at,updated_at)
      VALUES ('mail-a','sample@example.test','見本','見本','resolved','2026-12-01T10:00:00Z','2026-12-01T10:00:00Z','2026-12-01','2026-12-01');
    UPDATE staff_members SET role_bundle='hq_viewer' WHERE id='email-reader';
  `);
});
afterEach(() => fixture.raw.close());
function app() {
  const target = new Hono<Env>();
  target.use('*', authMiddleware);
  target.use('/api/*', featureEnforcementMiddleware);
  target.route('/', chats);
  target.route('/', supportInbox);
  target.route('/', instagram);
  return target;
}
function request(path: string, body: unknown = {}, key = 'fixture-read-key', method = 'POST') {
  return app().request(path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, bindings());
}
// 認証キーの利用時刻は正常に更新される。業務データは全列を比較する。
function businessSnapshot() {
  return Object.fromEntries(['chats','friends','messages_log','inbox_conversation_events','inbox_notes','support_email_threads','support_email_messages']
    .map(table => [table, fixture.raw.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
}
const reads = () => fixture.raw.prepare('SELECT * FROM inbox_staff_reads ORDER BY staff_id,channel,conversation_id').all();

test.each(['friend-a','chat-a','no-chat'])('実認証の閲覧のみでも本人の既読位置だけ保存し、業務データを変えない: %s', async id => {
  const before = businessSnapshot();
  const otherRead = reads();
  expect((await request(`/api/chats/${id}/read`)).status).toBe(200);
  expect(businessSnapshot()).toEqual(before);
  expect(fixture.raw.prepare("SELECT * FROM inbox_staff_reads WHERE staff_id='other'").all()).toEqual(otherRead);
  expect(fixture.raw.prepare("SELECT staff_id,conversation_id,last_read_at FROM inbox_staff_reads WHERE staff_id='reader'").all())
    .toEqual([{staff_id:'reader',conversation_id:id==='no-chat'?'no-chat':'friend-a',last_read_at:'2026-12-01T10:00:00Z'}]);
});

test.each(['friend-b','chat-b','friend-c','chat-c'])('別アカウント・別テナントの会話は拒否し、既読も業務データも変えない: %s', async id => {
  const before = businessSnapshot(); const beforeReads = reads();
  expect([403,404]).toContain((await request(`/api/chats/${id}/read`)).status);
  expect(businessSnapshot()).toEqual(before); expect(reads()).toEqual(beforeReads);
});

test.each([{staffId:'other'},{staff_id:'other'},{lineAccountId:'account-b'},{status:'unread'},{operatorId:'reader'},{lastReadAt:'2099-01-01T00:00:00Z'}])('既読APIで他人・対象アカウント・業務状態・読了時刻を指定できない: %j', async body => {
  const before = businessSnapshot(); const beforeReads = reads();
  expect((await request('/api/chats/friend-a/read', body)).status).toBe(400);
  expect(businessSnapshot()).toEqual(before); expect(reads()).toEqual(beforeReads);
});

test('URLによる他人の指定や、実際の状態・担当変更も拒否する', async () => {
  const before = businessSnapshot(); const beforeReads = reads();
  expect((await request('/api/chats/friend-a/read?staffId=other')).status).toBe(400);
  expect((await request('/api/chats/friend-a', {status:'unread',operatorId:'reader',revision:7}, 'fixture-read-key','PUT')).status).toBe(403);
  expect(businessSnapshot()).toEqual(before); expect(reads()).toEqual(beforeReads);
});

test('メールも本人の既読位置だけ保存し、本文による他人の指定と範囲外閲覧は拒否する', async () => {
  const before = businessSnapshot();
  expect((await request('/api/support/email/threads/mail-a/read',{},'fixture-mail-key')).status).toBe(200);
  expect(businessSnapshot()).toEqual(before);
  const beforeReads = reads();
  expect((await request('/api/support/email/threads/mail-a/read',{staffId:'other'},'fixture-mail-key')).status).toBe(400);
  expect((await request('/api/support/email/threads/mail-a/read')).status).toBe(403);
  expect(reads()).toEqual(beforeReads); expect(businessSnapshot()).toEqual(before);
});

test('全アカウントを閲覧できる人でも別テナントの既読位置には届かない', async () => {
  const before = businessSnapshot(); const beforeReads = reads();
  expect([403,404]).toContain((await request('/api/chats/friend-c/read',{},'fixture-mail-key')).status);
  expect(reads()).toEqual(beforeReads); expect(businessSnapshot()).toEqual(before);
  expect((await request('/api/chats/friend-b/read',{},'fixture-mail-key')).status).toBe(200);
  expect(businessSnapshot()).toEqual(before);
});

test.each(['owner', 'admin', 'staff'])('Instagramも%sの閲覧者本人の既読だけ保存し、入力や範囲外の操作を拒否する', async role => {
  fixture.raw.prepare("UPDATE staff_members SET role=? WHERE id='reader'").run(role);
  fixture.raw.exec(`INSERT INTO instagram_messages(id,line_account_id,instagram_id,sender_id,recipient_id,content,received_at,created_at)
    VALUES ('ig-a','account-a','20','customer','20','見本','2026-12-12T00:00:00.000Z','2026-12-12T00:00:00.000Z')`);
  const path = '/api/instagram/conversations/customer/read?lineAccountId=account-a&instagramId=20';
  expect((await request(path)).status).toBe(200);
  expect(fixture.raw.prepare('SELECT staff_id,last_read_at FROM instagram_inbox_reads').all()).toEqual([{staff_id:'reader',last_read_at:'2026-12-12T00:00:00.000Z'}]);
  expect((await request(path,{staffId:'other'})).status).toBe(400);
  expect((await request(path+'&staffId=other')).status).toBe(400);
  expect((await request(path.replace('account-a','account-b'))).status).toBe(404);
  expect((await request('/api/instagram/messages/ig-a/reply?lineAccountId=account-a',{text:'送らない'})).status).toBe(403);
});

test.each([{ keys: [] }, { keys: ['/webhooks'] }])('受信箱の閲覧鍵がない担当者%jはLINEとInstagramの既読を保存できない', async ({ keys }) => {
  fixture.raw.prepare("UPDATE staff_members SET view_permission_keys=? WHERE id='reader'").run(JSON.stringify(keys));
  const before = businessSnapshot(); const beforeReads = reads();
  for (const path of ['/api/chats/friend-a/read', '/api/instagram/conversations/customer/read?lineAccountId=account-a&instagramId=20']) {
    expect((await request(path)).status).toBe(403);
  }
  expect(reads()).toEqual(beforeReads);
  expect(fixture.raw.prepare('SELECT * FROM instagram_inbox_reads').all()).toEqual([]);
  expect(businessSnapshot()).toEqual(before);
});


test('外部連携オフでも受信箱の閲覧者は接続状態と一覧を読み、権限外の店と閲覧鍵なしは拒否する', async () => {
  fixture.raw.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES ('external-off','account-a','feature.external_integrations',?)").run(JSON.stringify({ enabled: false }));
  const paths = ['/api/instagram/inbox-status', '/api/instagram/inbox'];
  for (const path of paths) {
    const allowed = await app().request(`${path}?lineAccountId=account-a`, { headers: { Authorization: 'Bearer fixture-read-key' } }, bindings());
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ success: true });
    const outside = await app().request(`${path}?lineAccountId=account-b`, { headers: { Authorization: 'Bearer fixture-read-key' } }, bindings());
    expect(outside.status).toBe(404);
  }
  fixture.raw.prepare("UPDATE staff_members SET view_permission_keys='[]' WHERE id='reader'").run();
  for (const path of paths) {
    const denied = await app().request(`${path}?lineAccountId=account-a`, { headers: { Authorization: 'Bearer fixture-read-key' } }, bindings());
    expect(denied.status).toBe(403);
  }
});
