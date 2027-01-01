import { afterEach, beforeEach, expect, test } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { supportInbox } from './support-inbox.js';

let db: SqliteD1;
beforeEach(() => {
  db = createTestD1();
  db.raw.prepare(`INSERT INTO staff_members (id, name, api_key, role, account_scope, is_active) VALUES
    ('reader-a', '担当A', 'reader-a-key', 'owner', 'all', 1), ('reader-b', '担当B', 'reader-b-key', 'owner', 'all', 1)`).run();
});
afterEach(() => { db.raw.close(); });

const time = (minute: number) => `2026-12-30T01:${String(minute).padStart(2, '0')}:00.000Z`;

function thread(id: string, messages: Array<['incoming' | 'outgoing', number]>, lastIncoming?: number) {
  const incoming = lastIncoming ?? Math.max(...messages.filter(([direction]) => direction === 'incoming').map(([, minute]) => minute));
  const last = Math.max(incoming, ...messages.map(([, minute]) => minute));
  db.raw.prepare(`INSERT INTO support_email_threads
    (id,customer_email,customer_name,subject,normalized_subject,status,last_message_at,last_incoming_at,created_at,updated_at)
    VALUES (?,?,?,?,?,'unread',?,?,?,?)`).run(id, `${id}@example.test`, id, id, id, time(last), time(incoming), time(0), time(0));
  messages.forEach(([direction, minute], index) => db.raw.prepare(`INSERT INTO support_email_messages
    (id,thread_id,direction,sender_email,recipient_email,subject,body_text,created_at) VALUES (?,?,?,'a@example.test','b@example.test',?,'本文',?)`)
    .run(`${id}-${index}`, id, direction, id, time(minute)));
}
function readUntil(staffId: string, id: string, minute: number) {
  db.raw.prepare(`INSERT INTO inbox_staff_reads (staff_id,channel,conversation_id,last_read_at,updated_at) VALUES (?,'email',?,?,?)`)
    .run(staffId, id, time(minute), time(minute));
}
async function list(query = '', actor = 'reader-a') {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { c.set('staff', { id: actor, name: actor, role: 'owner', readOnly: false }); await next(); });
  app.route('/', supportInbox);
  const response = await app.request(`/api/support/inbox?channel=email&status=all${query}`, {}, { DB: db.db } as Env['Bindings']);
  const body = await response.json() as { data?: { items: Array<{ threadId: string; isUnread: boolean; unreadCount?: number }> }; error?: string };
  return { status: response.status, error: body.error, items: body.data?.items ?? [] };
}
const counts = async (actor?: string) => Object.fromEntries((await list('', actor)).items.map(item => [item.threadId, item.unreadCount]));

test('未読の件数は、その担当者の既読位置より後に届いた受信だけを数える', async () => {
  thread('mail', [['incoming', 1], ['outgoing', 2], ['incoming', 3], ['incoming', 4], ['outgoing', 5]]);
  thread('other', [['incoming', 6]]);
  expect(await counts()).toEqual({ mail: 3, other: 1 });
  readUntil('reader-a', 'mail', 3);
  expect(await counts()).toEqual({ mail: 1, other: 1 });
  expect(await counts('reader-b')).toEqual({ mail: 3, other: 1 });
  readUntil('reader-b', 'mail', 4);
  expect(await counts('reader-b')).toEqual({ mail: 0, other: 1 });
});

test('未読なのに数えられる受信が無い会話は、0件と言わず件数を返さない', async () => {
  thread('moved', [['incoming', 1]], 9);
  readUntil('reader-a', 'moved', 5);
  const [item] = (await list()).items;
  expect(item).toMatchObject({ threadId: 'moved', isUnread: true });
  expect(item).not.toHaveProperty('unreadCount');
});

test('新しい順では未読を先にせず、ページを分けても同じ並びになる', async () => {
  thread('old-unread', [['incoming', 1]]);
  thread('new-read', [['incoming', 9]]);
  readUntil('reader-a', 'new-read', 9);
  expect((await list()).items.map(item => item.threadId)).toEqual(['old-unread', 'new-read']);
  expect((await list('&sort=latest')).items.map(item => item.threadId)).toEqual(['new-read', 'old-unread']);
  expect((await list('&sort=latest&limit=1&offset=1')).items.map(item => item.threadId)).toEqual(['old-unread']);
  expect(await list('&sort=oldest')).toMatchObject({ status: 400, error: 'invalid_sort' });
});
