import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import type { Env } from '../worker-env.js';
import { createSupportPreviewFixture } from '../test-utils/support-preview-fixture.js';
import { supportInbox } from './support-inbox.js';
import { dashboard } from './dashboard.js';

const labels = [
  ['sticker', 'スタンプ'], ['image', '画像'], ['flex', 'Flexメッセージ'],
  ['video', '動画'], ['audio', '音声'], ['file', 'ファイル'], ['location', '位置情報'], ['unsent', '送信を取り消しました'],
] as const;

function previewApp(accounts: string[] | null = ['visible']) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => {
    c.set('staff', { id: 'env-owner', name: '確認担当', role: 'owner', readOnly: false, ...(accounts ? { featureEnabledLineAccountIds: accounts } : {}) });
    await next();
  });
  app.route('/', supportInbox);
  return app;
}

it('選択した店舗の一覧と件数だけを返し、未指定の統括一覧は全店舗を返す', async () => {
  const fixture = createSupportPreviewFixture('text', '相談');
  try {
    fixture.raw.exec("INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES('empty','empty','空の店','token','secret')");
    fixture.raw.exec(`INSERT INTO support_email_threads
      (id,customer_email,subject,normalized_subject,status,revision,last_message_at,last_incoming_at,created_at,updated_at)
      VALUES ('mail','fixture@example.test','相談','相談','unread',1,'2026-10-31','2026-10-31','2026-10-31','2026-10-31')`);
    const app = previewApp(null);
    const env = { DB: fixture.db } as Env['Bindings'];
    const selected = await app.request('/api/support/inbox?account_id=visible', {}, env);
    expect(selected.status).toBe(200);
    expect(await selected.json()).toMatchObject({ data: { items: [{ threadId: 'visible' }], summary: { total: 1, line: 1, email: 0 } } });
    const selectedMail = await app.request('/api/support/inbox?channel=email&account_id=visible', {}, env);
    expect(await selectedMail.json()).toMatchObject({ data: { items: [], summary: { total: 0, email: 0 } } });
    const empty = await app.request('/api/support/inbox?account_id=empty', {}, env);
    expect(await empty.json()).toMatchObject({ data: { items: [], summary: { total: 0, line: 0, email: 0 } } });
    const all = await app.request('/api/support/inbox', {}, env);
    expect(await all.json()).toMatchObject({ data: { summary: { total: 3, line: 2, email: 1 }, items: expect.arrayContaining([expect.objectContaining({ threadId: 'visible' }), expect.objectContaining({ threadId: 'hidden' }), expect.objectContaining({ threadId: 'mail' })]) } });
    const combined = await app.request('/api/support/inbox?channel=line', {}, env);
    expect(await combined.json()).toMatchObject({ data: { summary: { total: 2, line: 2 } } });
    const shared = await app.request('/api/support/inbox?channel=email', {}, env);
    expect(await shared.json()).toMatchObject({ data: { items: [{ threadId: 'mail' }], summary: { total: 1, email: 1 } } });
    const denied = await previewApp(['visible']).request('/api/support/inbox?account_id=hidden', {}, env);
    expect(denied.status).toBe(404);
    const conflicting = await app.request('/api/support/inbox?account_id=visible&accountId=hidden', {}, env);
    expect(conflicting.status).toBe(400);
    const blank = await app.request('/api/support/inbox?account_id=', {}, env);
    expect(blank.status).toBe(400);
  } finally { fixture.raw.close(); }
});

it('店舗別の概要の未対応件数に別店舗と共有メールを混ぜない', async () => {
  const fixture = createSupportPreviewFixture('text', '相談');
  try {
    fixture.raw.exec(`INSERT INTO support_email_threads
      (id,customer_email,subject,normalized_subject,status,revision,last_message_at,last_incoming_at,created_at,updated_at)
      VALUES ('mail','fixture@example.test','相談','相談','unread',1,'2026-10-31','2026-10-31','2026-10-31','2026-10-31')`);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
    const app = new Hono<Env>();
    app.use('*', async (c, next) => { c.set('staff', { id: 'env-owner', name: '管理者', role: 'owner', readOnly: false }); await next(); });
    app.route('/', dashboard);
    const response = await app.request('/api/dashboard/overview?account_id=visible', {}, { DB: fixture.db } as Env['Bindings']);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { inbox: { unanswered: 1, line: { unanswered: 1 }, email: { unanswered: 0 } } } });
  } finally { vi.unstubAllGlobals(); fixture.raw.close(); }
});

it.each(labels)('%sの受信は内部JSONではなく種類名を返し、範囲外の店を混ぜない', async (type, label) => {
  const content = JSON.stringify({ type, packageId: '2713', stickerId: 'fixture', internal: '本文の目印' });
  const fixture = createSupportPreviewFixture(type, content);
  try {
    const app = previewApp();
    const before = fixture.raw.prepare('SELECT total_changes() AS count').get();
    const response = await app.request('/api/support/inbox?channel=line', {}, { DB: fixture.db } as Env['Bindings']);
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { items: Array<{ threadId: string; preview: string }>; summary: { total: number } } };
    expect(body.data.items).toHaveLength(1);
    expect(body.data.items[0]).toMatchObject({ threadId: 'visible', preview: label });
    expect(body.data.summary.total).toBe(1);
    expect(JSON.stringify(body)).not.toMatch(/本文の目印|packageId|範囲外 太郎/);
    expect(fixture.raw.prepare('SELECT total_changes() AS count').get()).toEqual(before);
    expect(fixture.raw.prepare("SELECT content FROM messages_log WHERE id='message-visible'").get()).toEqual({ content });
  } finally { fixture.raw.close(); }
});

it('テキストとして受けたJSONと改行・長文を、メディアや短縮本文へ置き換えない', async () => {
  const content = '{"type":"sticker"}\n問い合わせの本文' + '長文'.repeat(50);
  const fixture = createSupportPreviewFixture('text', content);
  try {
    const response = await previewApp().request('/api/support/inbox?channel=line', {}, { DB: fixture.db } as Env['Bindings']);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { items: [{ threadId: 'visible', preview: content }] } });
  } finally { fixture.raw.close(); }
});
