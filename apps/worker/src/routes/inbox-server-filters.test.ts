import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { chats } from './chats.js';
import { supportInbox } from './support-inbox.js';

const NOW = Date.parse('2026-09-13T12:00:00.000Z');
type Channel = 'line' | 'email';
type Item = { id: string; lastMessageAt: string; operatorId?: string; assignedStaffId?: string; isUnread: boolean; unreadCount?: number };
let db: SqliteD1;
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  db = createTestD1();
  db.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
    VALUES ('account-a', 'channel-a', '本店', 'token', 'secret')`).run();
  db.raw.prepare(`INSERT INTO tenants (id, name) VALUES ('other-tenant', '別統括')`).run();
  db.raw.prepare(`INSERT INTO staff_members (id, name, api_key, role, account_scope, is_active) VALUES
    ('reader-a', 'reader-a', 'reader-a-key', 'owner', 'all', 1),
    ('reader-b', 'reader-b', 'reader-b-key', 'owner', 'all', 1)`).run();
  db.raw.prepare(`INSERT INTO staff_members (id, name, api_key, role, account_scope, is_active, tenant_id)
    VALUES ('foreign', 'foreign', 'foreign-key', 'owner', 'all', 1, 'other-tenant')`).run();
});
afterEach(() => { db.raw.close(); vi.restoreAllMocks(); });

function app(actor = 'reader-a', foreignTenant = false) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: actor, name: actor, role: 'owner', readOnly: false,
      ...(foreignTenant ? { tenantId: 'other-tenant' } : {}) });
    await next();
  });
  app.route('/', chats);
  app.route('/', supportInbox);
  return app;
}

function seed(channel: Channel, id: string, options: {
  assignee?: string | null; age?: number; read?: boolean; status?: string;
} = {}) {
  const at = new Date(NOW - (options.age ?? 2 * 3600_000)).toISOString();
  const assignee = options.assignee === undefined ? 'target' : options.assignee;
  const status = options.status ?? 'unread';
  if (channel === 'line') {
    db.raw.prepare('INSERT INTO friends(id,line_user_id,display_name,line_account_id) VALUES (?,?,?,?)')
      .run(id, id, id, 'account-a');
    db.raw.prepare(`INSERT INTO chats(id,friend_id,operator_id,status,last_message_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?)`).run(id, id, assignee, status, at, at, at);
    db.raw.prepare(`INSERT INTO messages_log(id,friend_id,direction,message_type,content,created_at)
      VALUES (?,?,'incoming','text',?,?)`).run(id, id, id, at);
  } else {
    db.raw.prepare(`INSERT INTO support_email_threads
      (id,customer_email,customer_name,subject,normalized_subject,status,assigned_staff_id,last_message_at,last_incoming_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, `${id}@example.test`, id, id, id, status, assignee, at, at, at, at);
  }
  if (options.read) db.raw.prepare(`INSERT INTO inbox_staff_reads
    (staff_id,channel,conversation_id,last_read_at,updated_at) VALUES ('reader-a',?,?,?,?)`)
    .run(channel, id, new Date(NOW).toISOString(), new Date(NOW).toISOString());
}

async function request(channel: Channel, filters: Record<string, string> = {}, actor = 'reader-a', foreignTenant = false) {
  const query = new URLSearchParams({ limit: '200', ...filters });
  if (channel === 'email') { query.set('channel', 'email'); query.set('status', filters.status ?? 'all'); }
  else query.set('lineAccountId', 'account-a');
  return app(actor, foreignTenant).request(`${channel === 'line' ? '/api/chats' : '/api/support/inbox'}?${query}`, {}, { DB: db.db });
}
async function rows(channel: Channel, filters: Record<string, string> = {}, actor = 'reader-a'): Promise<Item[]> {
  const res = await request(channel, filters, actor);
  expect(res.status).toBe(200);
  const body = await res.json() as { data: Item[] | { items: Item[] } };
  return Array.isArray(body.data) ? body.data : body.data.items;
}
const bareId = (item: Item) => item.id.replace(/^email:/, '');

describe.each(['line', 'email'] as const)('N-016 %s の実SQLite・実ルート', (channel) => {
  const assigneeKey = channel === 'line' ? 'operatorId' : 'assignee';
  test.each(['assignee', 'unassigned', 'unread', 'overdue', 'combined'])('201件目だけ一致: %s をLIMIT前に適用', async (mode) => {
    for (let i = 0; i < 200; i++) seed(channel, `recent-${i}`, { assignee: 'other', age: i * 1000, read: true });
    seed(channel, 'needle', { assignee: mode === 'unassigned' ? null : 'target' });
    const filters: Record<string, string> = mode === 'assignee' ? { [assigneeKey]: 'target' }
      : mode === 'unassigned' ? { [assigneeKey]: 'unassigned' }
      : mode === 'unread' ? { unreadOnly: '1' }
      : mode === 'overdue' ? { quickFilter: 'overdue' }
      : { [assigneeKey]: 'target', unreadOnly: '1', quickFilter: 'overdue' };
    expect((await rows(channel, filters)).map(bareId)).toEqual(['needle']);
  });

  test('担当者別未読は未対応statusと別で、他人の閲覧で消えない', async () => {
    seed(channel, 'read-unanswered', { read: true });
    seed(channel, 'unread-resolved', { status: 'resolved' });
    expect((await rows(channel, { unreadOnly: '1' })).map(bareId)).toEqual(['unread-resolved']);
    expect((await rows(channel, { unreadOnly: '1' }, 'reader-b')).map(bareId).sort())
      .toEqual(['read-unanswered', 'unread-resolved']);
    expect((await rows(channel, { quickFilter: 'reply' })).map(bareId)).toEqual(['read-unanswered']);
  });

  test('既読APIは操作した担当者だけを更新する', async () => {
    seed(channel, 'mark-read');
    const path = channel === 'line' ? '/api/chats/mark-read/read' : '/api/support/email/threads/mark-read/read';
    const response = await app().request(path, { method: 'POST' }, { DB: db.db });
    expect(response.status).toBe(200);
    expect((await rows(channel, { unreadOnly: '1' })).map(bareId)).toEqual([]);
    expect((await rows(channel, { unreadOnly: '1' }, 'reader-b')).map(bareId)).toEqual(['mark-read']);
    expect(db.raw.prepare('SELECT staff_id, channel, conversation_id FROM inbox_staff_reads').all())
      .toEqual([{ staff_id: 'reader-a', channel, conversation_id: 'mark-read' }]);
  });

  test('1時間境界は59分59秒を除外し60分を含み、対応済みは除外', async () => {
    seed(channel, 'before', { age: 3599_000 });
    seed(channel, 'boundary', { age: 3600_000 });
    seed(channel, 'resolved', { age: 7200_000, status: 'resolved' });
    expect((await rows(channel, { quickFilter: 'overdue' })).map(bareId)).toEqual(['boundary']);
  });

  test('501件・同時刻の条件付きページングに欠落重複がなく、各応答は200件以下', async () => {
    for (let i = 0; i < 501; i++) seed(channel, `match-${String(i).padStart(3, '0')}`);
    seed(channel, 'nonmatch', { assignee: 'other' });
    const filters: Record<string, string> = { [assigneeKey]: 'target', unreadOnly: '1', quickFilter: 'overdue' };
    const found: string[] = [];
    for (let page = 0; page < 4; page++) {
      const result = await rows(channel, filters);
      expect(result.length).toBeLessThanOrEqual(200);
      found.push(...result.map(bareId));
      if (result.length < 200) break;
      const last = result[result.length - 1];
      if (channel === 'line') { filters.beforeAt = last.lastMessageAt; filters.beforeId = last.id; }
      else filters.offset = String(found.length);
    }
    expect(found).toHaveLength(501);
    expect(new Set(found).size).toBe(501);
    expect(found).not.toContain('nonmatch');
  });

  test('条件追加で既存のtenant境界を越えない', async () => {
    seed(channel, 'private');
    const response = await request(channel, { [assigneeKey]: 'target', unreadOnly: '1', quickFilter: 'overdue' }, 'foreign', true);
    if (channel === 'line') expect(response.status).toBe(404);
    else {
      expect(response.status).toBe(403);
      const body = await response.json();
      expect(body).toMatchObject({ success: false });
      expect(JSON.stringify(body)).not.toContain('private');
    }
  });

  test('未対応の条件は黙って無視せず400で返す', async () => {
    expect((await request(channel, { quickFilter: 'unknown' })).status).toBe(400);
    if (channel === 'line') {
      expect((await request(channel, { unansweredOnly: '1', unreadOnly: '1' })).status).toBe(400);
    } else {
      const response = await app().request('/api/support/inbox?channel=all&unreadOnly=1', {}, { DB: db.db });
      expect(response.status).toBe(400);
    }
  });
});

test('LINEの未読数は担当者ごとの実際の受信だけを数え、テスト送信・他担当者の既読を混ぜない（通常・未対応一覧とも）', async () => {
 seed('line','counted')
 db.raw.prepare("UPDATE chats SET last_customer_message_at='2026-09-13T11:00:00.000Z' WHERE id='counted'").run()
 db.raw.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content,created_at) VALUES ('out','counted','outgoing','text','x','2026-09-13T10:30:00.000Z'),('m2','counted','incoming','text','2','2026-09-13T11:00:00.000Z'),('test','counted','incoming','text','x','2026-09-13T11:20:00.000Z')").run()
 db.raw.prepare("UPDATE messages_log SET delivery_type='test' WHERE id='test'").run()
 expect((await rows('line')).find(row=>row.id==='counted')).toMatchObject({isUnread:true,unreadCount:2})
 expect((await rows('line',{unansweredOnly:'1'})).find(row=>row.id==='counted')).toMatchObject({isUnread:true,unreadCount:2})
 expect((await app('reader-a').request('/api/chats/counted/read',{method:'POST'},{DB:db.db})).status).toBe(200)
 expect((await rows('line')).find(row=>row.id==='counted')).toMatchObject({isUnread:false,unreadCount:0})
 expect((await rows('line',{unansweredOnly:'1'})).find(row=>row.id==='counted')).toMatchObject({isUnread:false,unreadCount:0})
 // 別担当者 reader-b には reader-a の既読が混ざらない
 expect((await rows('line',{},'reader-b')).find(row=>row.id==='counted')).toMatchObject({isUnread:true,unreadCount:2})
 expect((await rows('line',{unansweredOnly:'1'},'reader-b')).find(row=>row.id==='counted')).toMatchObject({isUnread:true,unreadCount:2})
 // 既読後のテスト送信は未読に数えず、実際の受信だけを数える
 db.raw.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content,delivery_type,created_at) VALUES ('test2','counted','incoming','text','t','test','2026-09-13T11:25:00.000Z'),('m3','counted','incoming','text','3',NULL,'2026-09-13T11:30:00.000Z')").run()
 expect((await rows('line')).find(row=>row.id==='counted')).toMatchObject({isUnread:true,unreadCount:1})
 expect((await rows('line',{unansweredOnly:'1'})).find(row=>row.id==='counted')).toMatchObject({isUnread:true,unreadCount:1})
 // reader-b が既読にしても reader-a の未読1件は減らない
 expect((await app('reader-b').request('/api/chats/counted/read',{method:'POST'},{DB:db.db})).status).toBe(200)
 expect((await rows('line',{},'reader-b')).find(row=>row.id==='counted')).toMatchObject({isUnread:false,unreadCount:0})
 expect((await rows('line',{},'reader-a')).find(row=>row.id==='counted')).toMatchObject({isUnread:true,unreadCount:1})
})

// ブラウザ・中継が本文なしPOSTを空のストリームとして渡しても、既読を保存する。
test.each(['', '{}'])('既読APIはJSONの空本文と空オブジェクトを受け付ける: %j', async body => {
  seed('line', 'empty-body')
  const response = await app().request('/api/chats/empty-body/read', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
  }, { DB: db.db })
  expect(response.status).toBe(200)
  expect((await rows('line', { unreadOnly: '1' }))).toEqual([])
  expect((await rows('line', {}, 'reader-b'))[0]).toMatchObject({ isUnread: true, unreadCount: 1 })
})

test('既読の保存は会話を作らず、個人未読の集計と一覧だけを減らす', async () => {
  seed('line', 'read-complete', { status: 'resolved' })
  const counts = async () => {
    const response = await app().request('/api/chats/quick-counts?lineAccountId=account-a&unreadOnly=1&channel=line', {}, { DB: db.db })
    expect(response.status).toBe(200)
    return (await response.json() as { data: { all: number } }).data.all
  }
  expect(await counts()).toBe(1)
  const response = await app().request('/api/chats/read-complete/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, { DB: db.db })
  expect(response.status).toBe(200)
  expect(await counts()).toBe(0)
  expect((await rows('line'))[0]).toMatchObject({ isUnread: false, unreadCount: 0 })
  expect(db.raw.prepare('SELECT status FROM chats WHERE id=?').get('read-complete')).toEqual({status:'resolved'})

  // 友だちIDで開いた場合も、既読位置以外の業務データを増やさない。
  db.raw.prepare('DELETE FROM chats WHERE id=?').run('read-complete')
  expect((await app().request('/api/chats/read-complete/read', {method:'POST'}, {DB:db.db})).status).toBe(200)
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM chats').get()).toEqual({n:0})
})

test('担当者の絞り込みの未読数も一覧と同じ本人の既読位置から数える', async () => {
  seed('line', 'already-read', { read:true, status:'unread' })
  seed('line', 'still-unread', { status:'resolved' })
  const stats = async (actor = 'reader-a') => {
    const response = await app(actor).request('/api/chats/stats?lineAccountId=account-a', {}, {DB:db.db})
    expect(response.status).toBe(200)
    return (await response.json() as {data:{waiting:number;assigneeUnread:{unread:number}[]}}).data
  }
  expect((await stats()).assigneeUnread).toEqual([expect.objectContaining({unread:1})])
  expect((await stats('reader-b')).assigneeUnread).toEqual([expect.objectContaining({unread:2})])
  expect((await app().request('/api/chats/still-unread/read', {method:'POST'}, {DB:db.db})).status).toBe(200)
  expect((await stats()).assigneeUnread).toEqual([])
  // 既読を進めても、未対応の業務状態と他の担当者の未読は維持する。
  expect((await stats()).waiting).toBe(1)
  expect((await stats('reader-b')).assigneeUnread).toEqual([expect.objectContaining({unread:2})])
})

test('会話の設定行がまだない受信も、一覧・左メニュー・担当者の未読数に含める', async () => {
  seed('line', 'incoming-only')
  db.raw.prepare('DELETE FROM chats WHERE id=?').run('incoming-only')
  const total = async (path: string) => {
    const response = await app().request(path, {}, {DB:db.db})
    expect(response.status).toBe(200)
    return (await response.json() as {data:{all:number;assigneeUnread:{operatorId:null;unread:number}[]}}).data
  }
  expect((await rows('line'))[0]).toMatchObject({isUnread:true,unreadCount:1})
  expect((await total('/api/chats/quick-counts?lineAccountId=account-a&unreadOnly=1&channel=line')).all).toBe(1)
  expect((await total('/api/chats/stats?lineAccountId=account-a')).assigneeUnread).toEqual([{operatorId:null,operatorName:null,unread:1}])
  expect((await app().request('/api/chats/incoming-only/read',{method:'POST'},{DB:db.db})).status).toBe(200)
  expect((await total('/api/chats/stats?lineAccountId=account-a')).assigneeUnread).toEqual([])
  expect(db.raw.prepare('SELECT COUNT(*) AS n FROM chats').get()).toEqual({n:0})
})

test('古い未返信の口は全件から最古を返し、カーソルで同時刻も欠落しない', async()=>{
 for(let i=0;i<405;i++)seed('line',`sample-${String(i).padStart(3,'0')}`);
 db.raw.prepare('UPDATE chats SET last_customer_message_at=last_message_at').run();
 const firstResponse=await request('line',{sort:'oldest',unansweredOnly:'1',limit:'200'});
 expect(firstResponse.status).toBe(200);
 const first=await firstResponse.json() as any;
 expect(first.data[0].id).toBe('sample-000');
 const second=await (await request('line',{sort:'oldest',unansweredOnly:'1',limit:'200',...first.nextCursor})).json() as any;
 const third=await (await request('line',{sort:'oldest',unansweredOnly:'1',limit:'200',...second.nextCursor})).json() as any;
 expect(third.data).toHaveLength(5);expect(third.nextCursor).toBeNull();
 expect(new Set([...first.data,...second.data,...third.data].map(i=>i.id)).size).toBe(405);
 expect((await request('line',{sort:'oldest'})).status).toBe(400);
});
