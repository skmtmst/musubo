import { sensitiveOperationMiddleware } from '../middleware/sensitive-step-up.js';
import { outputAuditMiddleware } from '../middleware/output-audit.js';
import { sha256Hex } from '../middleware/auth.js';
import { piiMaskMiddleware } from '../middleware/impersonation.js';
import type { AccountEmailThreadDetail } from '@line-crm/shared';
import { Hono } from 'hono';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { accountEmail } from './account-email.js';
import { receiveAccountEmail } from '../services/account-email-inbound.js';
import { routeInboundEmail } from '../services/inbound-email-router.js';
import { sendPlainMail } from '../services/plain-mail.js';
import type { Env } from '../worker-env.js';

vi.mock('../services/plain-mail.js', () => ({ sendPlainMail: vi.fn() }));
let data: ReturnType<typeof createTestD1>;
let env: Env['Bindings'];
const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.set('staff', {
    id: c.req.header('store') || 'A',
    name: '見本 担当者',
    role: c.req.header('role') === 'staff' ? 'staff' : 'owner',
    readOnly: c.req.header('readonly') === '1',
    permissionKeys: c.req.header('no-chats') ? [] : ['/chats'],
    tenantId: c.req.header('tenant') || undefined,
    hqRole: c.req.header('hq') === 'operator' ? 'operator' : undefined,
  });
  if (c.req.header('impersonating')) c.set('impersonation', { id: 'fixture-impersonation', tenantId: 'default', mode: 'write', piiRevealed: false, startedAt: new Date().toISOString() });
  return next();
});
app.use('*', piiMaskMiddleware);
app.route('/api/account-email/:accountId', accountEmail);
beforeEach(() => {
  data = createTestD1({ foreignKeys: true });
  data.raw.exec(
    "INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES ('A','A','見本 店舗A','a','a'),('B','B','見本 店舗B','b','b')",
  );
  data.raw.exec(`INSERT INTO staff_members(id,name,role,api_key,account_scope) VALUES
    ('A','見本 担当A','owner','fixture-a','accounts'),('B','見本 担当B','owner','fixture-b','accounts');
    INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('A','A','now'),('B','B','now');`);
  env = { DB: data.db, ACCOUNT_EMAIL_DOMAIN: 'inbox.example.org' } as Env['Bindings'];
  vi.mocked(sendPlainMail).mockReset();
});
afterEach(() => data.raw.close());
type Payload = {
  data: {
    status: string;
    issue: string | null;
    forwardingConfirmation: string | null;
    checkedAt: string | null;
    address: string;
    connectionId: string;
    total: number;
    summary: { total: number };
    items: { threadId: string }[];
    messages: { attachments: { id: string; filename: string; size: number }[] }[];
  };
};
function request(
  store: string,
  path: string,
  method = 'GET',
  body?: unknown,
  headers?: Record<string, string>,
) {
  return app.request(
    '/api/account-email/' + store + '/' + path,
    {
      method,
      headers: { store, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );
}
async function issue(store: string) {
  const res = await request(store, 'connection', 'POST', { mailbox: store + '@shop.example' });
  expect(res.status).toBe(200);
  return (await res.json<Payload>()).data.address as string;
}
async function incoming(
  to: string,
  subject: string,
  body: string,
  extra: string[] = [],
  sender = 'reader@example.com',
) {
  const lines = ['From: 見本 送信者 <' + sender + '>', 'Subject: ' + subject, ...extra, '', body];
  const raw = lines.join('\r\n');
  const reject = vi.fn();
  const headers = new Headers(
    extra.map((line) => [line.split(':')[0], line.slice(line.indexOf(':') + 1).trim()]),
  );
  await routeInboundEmail(
    {
      to,
      from: sender,
      rawSize: new TextEncoder().encode(raw).length,
      raw: new Response(raw).body,
      headers,
      setReject: reject,
    } as unknown as ForwardableEmailMessage,
    env,
  );
  return reject;
}
async function connect(store: string) {
  const address = await issue(store);
  const pending = await request(store, 'connection/verify', 'POST', {});
  expect((await pending.json<Payload>()).data.status).toBe('pending');
  const mail = vi.mocked(sendPlainMail).mock.calls.at(-1)![1];
  expect(mail.to).toBe(store.toLowerCase() + '@shop.example');
  await incoming(address, mail.subject, mail.body);
  expect((await (await request(store, 'connection')).json<Payload>()).data.status).toBe('connected');
  return address;
}
it('発行・確認・失効・再発行の世代を分ける', async () => {
  const a = await connect('A');
  expect((await request('A', 'connection', 'POST', { mailbox: 'other@example.com' })).status).toBe(409);
  await incoming(a, 'first', 'saved');
  const previous = (await (await request('A', 'connection')).json<Payload>()).data.connectionId;
  const expected = { 'if-match': JSON.stringify(previous) };
  expect(
    (await (await request('A', 'connection', 'DELETE', undefined, expected)).json<Payload>()).data.status,
  ).toBe('revoked');
  expect(await incoming(a, 'old', 'cannot arrive')).toHaveBeenCalledOnce();
  data.raw.exec('UPDATE account_email_connections SET challenge_sent=0');
  const b = await connect('A');
  expect(a).not.toBe(b);
  expect((await request('A', 'connection', 'DELETE', undefined, expected)).status).toBe(409);
  // 自分で解除して、もう一度同じアドレスでつないだ店には、これまでの会話が戻る。
  expect((await (await request('A', 'inbox')).json<Payload>()).data.summary.total).toBe(1);
  expect(data.raw.prepare('SELECT count(*) FROM support_email_threads').pluck().get()).toBe(0);
});
it('送信失敗・再送・間違った証明・有効期限・普通のメールを区別する', async () => {
  const a = await issue('A');
  vi.mocked(sendPlainMail).mockRejectedValueOnce(new Error('fixture'));
  expect((await request('A', 'connection/verify', 'POST')).status).toBe(503);
  data.raw.exec('UPDATE account_email_connections SET challenge_sent=0');
  await request('A', 'connection/verify', 'POST');
  const mail = vi.mocked(sendPlainMail).mock.calls.at(-1)![1];
  expect((await request('A', 'connection/verify', 'POST')).status).toBe(409);
  await incoming(a, 'ordinary', mail.body);
  await incoming(a, mail.subject, 'musubo-verify=' + crypto.randomUUID());
  expect((await (await request('A', 'connection')).json<Payload>()).data.status).toBe('pending');
  data.raw.exec('UPDATE account_email_connections SET challenge_sent=0');
  await incoming(a, mail.subject, mail.body);
  expect((await (await request('A', 'connection')).json<Payload>()).data.status).toBe('pending');
  expect(data.raw.prepare('SELECT count(*) FROM account_email_messages').pluck().get()).toBe(0);
});
it('同じ差出人・Message-IDでも店舗内だけでまとめ、添付・検索・既読・件数を分離する', async () => {
  const a = await connect('A'),
    b = await connect('B');
  const parts = [
    '--part',
    'Content-Type: text/plain',
    '',
    'private content',
    '--part',
    'Content-Type: application/octet-stream',
    'Content-Disposition: attachment; filename="sample.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    'aGVsbG8=',
    '--part--',
  ].join('\r\n');
  const headers = ['Message-ID: <id@example.org>', 'Content-Type: multipart/mixed; boundary=part'];
  await Promise.all([incoming(a, 'shop A', parts, headers), incoming(a, 'shop A', parts, headers)]);
  await incoming(b, 'shop B', 'other', ['Message-ID: <id@example.org>']);
  const list = (await (await request('A', 'inbox?q=private')).json<Payload>()).data;
  expect(list.summary).toMatchObject({ total: 1, emailUnread: 1 });
  const id = list.items[0].threadId;
  const detail = (await (await request('A', 'threads/' + id)).json<Payload>()).data;
  expect(
    data.raw
      .prepare(
        "SELECT line_account_id,count(*) AS n FROM notifications WHERE event_type='account_email_received' GROUP BY line_account_id ORDER BY line_account_id",
      )
      .all(),
  ).toEqual([
    { line_account_id: 'A', n: 1 },
    { line_account_id: 'B', n: 1 },
  ]);
  expect(detail.total).toBe(1);
  const [file] = detail.messages[0].attachments;
  expect(file).toMatchObject({ filename: 'sample.txt', size: 5, access: 'shop_mail', kept: false });
  expect(await (await request('A', 'attachments/' + file.id)).json()).toMatchObject({ code: 'FILE_GONE' });
  keepContent(file.id, 'hello');
  expect((await (await request('A', 'threads/' + id)).json<Payload>()).data.messages[0].attachments[0]).toMatchObject({ access: 'save', kept: true });
  expect(await (await request('A', 'attachments/' + file.id)).text()).toBe('hello');
  for (const path of ['threads/' + id, 'attachments/' + file.id])
    expect((await request('B', path)).status).toBe(404);
  expect((await request('B', 'threads/' + id + '/read', 'POST')).status).toBe(404);
  expect((await (await request('B', 'inbox?q=private')).json<Payload>()).data.summary.total).toBe(0);
  expect((await request('A', 'read-all', 'POST')).status).toBe(200);
  expect((await (await request('B', 'inbox?unreadOnly=1')).json<Payload>()).data.summary.total).toBe(1);
  expect((await (await request('A', 'inbox?unreadOnly=1')).json<Payload>()).data.summary.total).toBe(0);
  await incoming(a, 'followup', 'same customer');
  expect((await (await request('A', 'threads/' + id)).json<Payload>()).data.total).toBe(2);
});
it('担当外・閲覧専用の設定変更を拒み、店舗には返信の送信口を公開しない', async () => {
  const a = await connect('A');
  expect((await request('A', 'connection', 'GET', undefined, { store: 'B' })).status).toBe(404);
  for (const headers of [{ role: 'staff' }, { readonly: '1' }] as Record<string, string>[]) {
    const state = (await (await request('A', 'connection', 'GET', undefined, headers)).json<Payload>()).data;
    expect(state).toMatchObject({ address: null, mailbox: null, canReply: false });
    expect((await request('A', 'connection', 'DELETE', undefined, headers)).status).toBe(403);
  }
  await incoming(a, 'away', 'automatic', ['Auto-Submitted: auto-replied']);
  await incoming(a, 'loop', 'automated', ['Auto-Submitted: auto-generated']);
  expect((await (await request('A', 'inbox')).json<Payload>()).data.summary.total).toBe(0);
  expect((await request('A', 'threads/one/reply', 'POST', { from: 'fake@shop.example' })).status).toBe(404);
  expect(vi.mocked(sendPlainMail)).toHaveBeenCalledTimes(1);
});

it('転送事業者の確認コードを管理者にだけ表示し、受信確認と取り違えない', async () => {
  const address = await issue('A');
  await incoming(
    address,
    'Forwarding Confirmation',
    'Confirmation code: 123456',
    [],
    'forwarding-noreply@google.com',
  );
  const settings = async (headers?: Record<string, string>) =>
    (await (await request('A', 'connection', 'GET', undefined, headers)).json<Payload>()).data;
  expect(await settings()).toMatchObject({ status: 'setup', forwardingConfirmation: '123456' });
  expect((await settings({ role: 'staff' })).forwardingConfirmation).toBeNull();
  await incoming(
    address,
    'Yahoo! JAPAN - 連絡用メールアドレス 確認コードのご連絡',
    '確認コード：654321',
    [],
    'reg-master@mail.yahoo.co.jp',
  );
  expect((await settings()).forwardingConfirmation).toBe('654321');
  await incoming(
    address,
    'Yahoo! JAPAN - 確認コード',
    '確認コード：111111',
    [],
    'login-master@mail.yahoo.co.jp',
  );
  expect((await settings()).forwardingConfirmation).toBe('654321');
});
it('接続後の再確認の遅れ・期限切れと自動返信を表示し、実際の再確認で復旧する', async () => {
  const address = await connect('A');
  const state = async () => (await (await request('A', 'connection')).json<Payload>()).data;
  await incoming(address, '不在', '返信', ['Auto-Submitted: auto-replied']);
  expect((await state()).issue).toBe('automated_mail');
  data.raw.exec('UPDATE account_email_connections SET challenge_sent=0');
  expect((await request('A', 'connection/verify', 'POST')).status).toBe(200);
  const sent = data.raw.prepare('UPDATE account_email_connections SET challenge_sent=?');
  sent.run(Date.now() - 6 * 60_000);
  expect(await state()).toMatchObject({ status: 'connected', issue: 'confirmation_delayed' });
  await incoming(address, 'received', 'still working');
  expect((await (await request('A', 'inbox')).json<Payload>()).data.summary.total).toBe(1);
  sent.run(0);
  expect((await state()).issue).toBe('verification_expired');
  await request('A', 'connection/verify', 'POST');
  const mail = vi.mocked(sendPlainMail).mock.calls.at(-1)![1];
  await incoming(address, mail.subject, mail.body);
  expect(await state()).toMatchObject({ status: 'connected', issue: null, checkedAt: expect.any(String) });
});

it('対応済み・未読・要返信を区別し、古い版の変更や他店からの変更を拒む', async () => {
  const address = await connect('A');
  await incoming(address, '見積もり', 'お願いします');
  const list = async (q: string) => (await (await request('A', 'inbox?' + q)).json<Payload>()).data;
  const [{ threadId }] = (await list('quickFilter=reply')).items;
  const path = 'threads/' + threadId + '/status';
  const body = { status: 'resolved', expectedRevision: 1 };
  expect((await request('B', path, 'PATCH', body)).status).toBe(404);
  expect((await request('A', path, 'PATCH', body)).status).toBe(200);
  expect((await request('A', path, 'PATCH', body)).status).toBe(409);
  expect((await list('quickFilter=reply')).summary.total).toBe(0);
  expect((await list('status=resolved')).summary.total).toBe(1);
  await incoming(address, '追記', 'お知らせ');
  expect((await list('quickFilter=reply')).summary.total).toBe(1);
});
it('分けて残っている添付は、元のバイト列のまま返す。新しく届いた物の中身は残さない', async () => {
  const address = await connect('A');
  const original = Buffer.alloc(1200 * 1024, 85);
  const parts = [
    '--part',
    'Content-Type: application/octet-stream',
    'Content-Disposition: attachment; filename="photo.txt"',
    'Content-Transfer-Encoding: base64',
    '',
    original.toString('base64'),
    '--part--',
  ].join('\r\n');
  await incoming(address, '写真', parts, ['Content-Type: multipart/mixed; boundary=part']);
  const id = data.raw.prepare('SELECT id FROM account_email_attachments').pluck().get() as string;
  expect(data.raw.prepare('SELECT COUNT(*) FROM account_email_attachment_parts').pluck().get()).toBe(0);
  keepContent(id, original);
  const response = await request('A', 'attachments/' + id);
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer()).equals(original)).toBe(true);
});

it('統括が変わった店舗の旧転送先・会話・新着通知は引き継がない', async () => {
  const address = await connect('A');
  await incoming(address, '受信', '本文');
  data.raw.exec("INSERT INTO tenants(id,name) VALUES ('new-tenant','New tenant'); UPDATE line_accounts SET tenant_id='new-tenant' WHERE id='A'");
  expect(await incoming(address, '旧アドレス', '届かない')).toHaveBeenCalledOnce();
  expect(data.raw.prepare("SELECT status FROM account_email_connections WHERE address=?").pluck().get(address)).toBe('revoked');
  expect(data.raw.prepare("SELECT count(*) FROM notifications WHERE event_type='account_email_received'").pluck().get()).toBe(0);
  expect((await request('A','inbox')).status).toBe(404);
});


it('解除すると本文と添付を直接指定しても取得できない', async () => {
  const address = await connect('A');
  const body = '--part\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="memo.txt"\r\n\r\nhello\r\n--part--';
  await incoming(address, '添付', body, ['Content-Type: multipart/mixed; boundary=part']);
  const file = data.raw.prepare('SELECT id FROM account_email_attachments').pluck().get() as string;
  const thread = data.raw.prepare('SELECT id FROM account_email_threads').pluck().get() as string;
  const connectionId = (await (await request('A', 'connection')).json<Payload>()).data.connectionId;
  await request('A', 'connection', 'DELETE', undefined, { 'if-match': connectionId });
  for (const path of ['attachments/' + file, 'threads/' + thread]) {
    expect((await request('A', path)).status).toBe(404);
  }
});

it('同じメールの再配信は既読・版・通知・添付を増減させない', async () => {
  const address = await connect('A');
  const extra = ['Message-ID: <replay@example.org>'];
  await incoming(address, '相談', '同じ本文', extra);
  const [{ threadId }] = (await (await request('A', 'inbox')).json<Payload>()).data.items;
  await request('A', 'threads/' + threadId + '/read', 'POST');
  await incoming(address, '相談', '同じ本文', extra);
  expect((await (await request('A', 'inbox?unreadOnly=true')).json<Payload>()).data.summary.total).toBe(0);
  expect(data.raw.prepare('SELECT revision FROM account_email_threads').pluck().get()).toBe(1);
  expect(data.raw.prepare("SELECT count(*) FROM notifications WHERE event_type='account_email_received'").pluck().get()).toBe(1);
});

it('危険な添付・申告サイズ超過・実サイズ超過を保存しない', async () => {
  const address = await connect('A');
  const parts = '--part\r\nContent-Type: application/x-msdownload\r\nContent-Disposition: attachment; filename="run.exe"\r\n\r\nMZ\r\n--part--';
  expect(await incoming(address, '危険', parts, ['Content-Type: multipart/mixed; boundary=part'])).toHaveBeenCalledOnce();
  for (const declared of [11 * 1024 * 1024, 1]) {
    const reject = vi.fn();
    const raw = new Response(new Uint8Array(11 * 1024 * 1024));
    await receiveAccountEmail({ to: address, from: 'customer@example.org', rawSize: declared, raw: raw.body, setReject: reject } as unknown as ForwardableEmailMessage, env);
    expect(reject).toHaveBeenCalledOnce();
  }
  expect(data.raw.prepare('SELECT count(*) FROM account_email_messages').pluck().get()).toBe(0);
});

it('古い宛先と専用ドメインの無効宛先は共通メールへ落ちない', async () => {
  const support = vi.fn(), restaurant = vi.fn();
  const handlers = { receiveSupportEmail: support, receiveRestaurantIntakeEmail: restaurant };
  for (const [to, domain] of [['inbox-old@old.example.org', undefined], ['unknown@inbox.example.org', 'inbox.example.org']] as const) {
    const reject = vi.fn();
    await routeInboundEmail({ to, setReject: reject } as unknown as ForwardableEmailMessage,
      { ...env, ACCOUNT_EMAIL_DOMAIN: domain }, handlers);
    expect(reject).toHaveBeenCalledOnce();
  }
  expect(support).not.toHaveBeenCalled();
  expect(restaurant).not.toHaveBeenCalled();
});

it('店指定の一覧に共有メールを含めず、媒体と接続と店を返す', async () => {
  const address = await connect('A');
  await incoming(address, '店', '本文');
  const list = (await (await request('A', 'inbox')).json<Payload>()).data;
  expect(list.items[0]).toMatchObject({ channel: 'email', accountId: 'A', connectionId: expect.any(String), canReply: false });
  const detail = await (await request('A', 'threads/' + list.items[0].threadId)).json<Payload>();
  expect(detail.data).toMatchObject({ channel: 'email', accountId: 'A', canReply: false });
  expect(data.raw.prepare('SELECT count(*) FROM support_email_threads').pluck().get()).toBe(0);
});

it('本文の履歴を前後のカーソルで重複せず読み、曖昧なカーソルを拒否する', async () => {
  const address = await connect('A');
  for (const body of ['one','two','three','four']) await incoming(address, '履歴', body);
  const thread = data.raw.prepare('SELECT id FROM account_email_threads').pluck().get() as string;
  const page = await (await request('A', `threads/${thread}?limit=2`)).json<{ data: AccountEmailThreadDetail }>();
  expect(page.data.messages.map((m) => m.body_text.trim())).toEqual(['three','four']);
  const before = await (await request('A', `threads/${thread}?limit=2&before=${encodeURIComponent(page.data.oldestCursor!)}`)).json<{ data: AccountEmailThreadDetail }>();
  expect(before.data.messages.map((m) => m.body_text.trim())).toEqual(['one','two']);
  const after = await (await request('A', `threads/${thread}?limit=2&after=${encodeURIComponent(before.data.newestCursor!)}`)).json<{ data: AccountEmailThreadDetail }>();
  expect(after.data.messages.map((m) => m.body_text.trim())).toEqual(['three','four']);
  expect((await request('A', `threads/${thread}?before=bad&after=bad`)).status).toBe(400);
});

it('同じ店IDを指定しても別統括と権限のない担当者は読めない', async () => {
  const address = await connect('A');
  await incoming(address, '秘密の相談', '本文');
  expect((await request('A', 'inbox', 'GET', undefined, { tenant: 'outside' })).status).toBe(404);
  expect((await request('A', 'inbox', 'GET', undefined, { role: 'staff', 'no-chats': '1' })).status).toBe(403);
  const [{ threadId }] = (await (await request('A', 'inbox')).json<Payload>()).data.items;
  for (const path of [`threads/${threadId}/read`, 'read-all']) {
    expect((await request('A', path, 'POST', {}, { readonly: '1' })).status).toBe(403);
  }
});

it('スタッフも非秘密の接続世代を識別でき、統括担当者は管理結果を読める', async () => {
  const address = await connect('A');
  for (const headers of [{ role: 'staff' }, { readonly: '1' }] as Record<string, string>[]) {
    const response = await (await request('A', 'connection', 'GET', undefined, headers)).json<Payload>();
    expect(response.data).toMatchObject({ connectionId: expect.any(String), address: null });
  }
  expect((await (await request('A', 'connection', 'GET', undefined, { role: 'staff', hq: 'operator' })).json<Payload>()).data.address).toBe(address);
});

it('店舗の保管終了と無効化は転送先を即失効し、再有効化でも戻らない', async () => {
  for (const [store, change] of [['A', "archived_at='2026-12-12T12:00:00'"], ['B', 'is_active=0']] as const) {
    const address = await connect(store);
    await incoming(address, '記録', '本文');
    data.raw.exec(`UPDATE line_accounts SET ${change} WHERE id='${store}'`);
    expect(await incoming(address, '旧宛先', '不可')).toHaveBeenCalledOnce();
    expect(data.raw.prepare('SELECT status FROM account_email_connections WHERE address=?').pluck().get(address)).toBe('revoked');
    expect((await request(store, 'connection')).status).toBe(404);
    data.raw.exec(`UPDATE line_accounts SET archived_at=NULL,is_active=1 WHERE id='${store}'`);
    expect(await incoming(address, '復元しても不可', '本文')).toHaveBeenCalledOnce();
  }
});

it('空・JSON以外・壊れたJSONの状況更新を400で返す', async () => {
  await connect('A');
  for (const [body, contentType] of [[undefined, 'application/json'], ['not json', 'text/plain'], ['{', 'application/json']] as const) {
    const response = await app.request('/api/account-email/A/threads/missing/status', {
      method: 'PATCH', headers: { store: 'A', 'content-type': contentType }, body,
    }, env);
    expect(response.status).toBe(400);
  }
});

it('パラメータ付きの自動転送は受信し、通知を既存の日本時間で保存する', async () => {
  const address = await connect('A');
  await incoming(address, '転送', '本文', ['Auto-Submitted: auto-forwarded; owner-email=shop@example.org']);
  expect(data.raw.prepare('SELECT count(*) FROM account_email_messages').pluck().get()).toBe(1);
  const at = data.raw.prepare("SELECT created_at FROM notifications WHERE event_type='account_email_received'").pluck().get() as string;
  expect(at).not.toMatch(/Z$/);
  const jst = data.raw.prepare("SELECT strftime('%Y-%m-%dT%H','now','+9 hours')").pluck().get() as string;
  expect(at.startsWith(jst)).toBe(true);
});

it('代理ログインの非開示ではメール本文・差出人・設定値を伏せる', async () => {
  const address = await connect('A');
  await incoming(address, '相談', 'private body');
  const headers = { impersonating: '1' };
  const list = (await (await request('A', 'inbox', 'GET', undefined, headers)).json<{ data: { items: { threadId: string; customerIdentifier: string; preview: string }[] } }>()).data;
  expect(list.items[0].customerIdentifier).toBe('');
  expect(list.items[0].preview).not.toContain('private body');
  const thread = (await (await request('A', 'threads/' + list.items[0].threadId, 'GET', undefined, headers)).json<{ data: AccountEmailThreadDetail }>()).data;
  expect(thread.messages[0].body_text).not.toContain('private body');
  expect(thread.messages[0].sender_email).toBe('');
  expect(thread.messages[0].sender_name).not.toContain('送信者');
  const connection = (await (await request('A', 'connection', 'GET', undefined, headers)).json<{ data: { mailbox: string; address: string; connectionId: string } }>()).data;
  expect(connection.mailbox).toBe('');
  expect(connection.address).toBe('');
  expect(connection.connectionId).toEqual(expect.any(String));
});

it('専用ドメインの誤設定でも既存予約と共通メールを振り分け、重複ドメインの発行は止める', async () => {
  env.RESTAURANT_INTAKE_DOMAIN = env.ACCOUNT_EMAIL_DOMAIN;
  expect((await request('A', 'connection', 'POST', { mailbox: 'shop@example.org' })).status).toBe(503);
  const restaurant = vi.fn(), support = vi.fn();
  const handlers = { receiveRestaurantIntakeEmail: restaurant, receiveSupportEmail: support };
  const configured = { ...env, RESTAURANT_TEST_ENABLED: 'true', DEPLOY_ENV: 'test', SUPPORT_INBOUND_EMAIL: 'support@inbox.example.org' };
  await routeInboundEmail({ to: 'r-12345678901234567890123456789012@inbox.example.org' } as ForwardableEmailMessage, configured, handlers);
  await routeInboundEmail({ to: 'support@inbox.example.org' } as ForwardableEmailMessage, configured, handlers);
  expect(restaurant).toHaveBeenCalledOnce();
  expect(support).toHaveBeenCalledOnce();
});

it('実際の添付取得に本人確認と監査を適用し、確認票を再使用できない', async () => {
  const address = await connect('A');
  const body = '--part\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="memo.txt"\r\n\r\nhello\r\n--part--';
  await incoming(address, '添付', body, ['Content-Type: multipart/mixed; boundary=part']);
  const id = data.raw.prepare('SELECT id FROM account_email_attachments').pluck().get() as string;
  keepContent(id, 'hello\n');
  const path = `/api/account-email/A/attachments/${id}`;
  const secure = new Hono<Env>();
  secure.use('*', async (c, next) => { c.set('staff', { id: 'A', name: '見本 担当A', role: 'owner', readOnly: false }); return next(); });
  secure.use('*', outputAuditMiddleware);
  secure.use('*', sensitiveOperationMiddleware);
  secure.route('/api/account-email/:accountId', accountEmail);
  const download = (token?: string, session = 'fixture-session') => secure.request(path, {
    headers: { Authorization: `Bearer lh_session:${session}`, ...(token ? { 'X-Step-Up-Token': token } : {}) },
  }, env);
  expect((await download()).status).toBe(401);
  const session = await sha256Hex('fixture-session');
  const until = new Date(Date.now() + 60_000).toISOString();
  // いつもと違う端末のログイン。いつもの端末では聞かないので、確認票の決まりはここで確かめる。
  data.raw.prepare("INSERT INTO admin_sessions(token_hash,staff_id,expires_at,unfamiliar_at) VALUES (?, ?, ?, datetime('now'))").run(session, 'A', until);
  data.raw.prepare(`INSERT INTO auth_step_up_grants(token_hash,staff_id,purpose,session_token_hash,expires_at,created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))`)
    .run(await sha256Hex('fixture-grant'), 'A', 'data.export', session, until);
  expect((await download('fixture-grant', 'other-session')).status).toBe(401);
  const response = await download('fixture-grant');
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('hello\n');
  expect((await download('fixture-grant')).status).toBe(401);
  expect(data.raw.prepare("SELECT line_account_id,actor_principal_id FROM audit_events WHERE action='data.export' AND result='success'").get())
    .toEqual({ line_account_id: 'A', actor_principal_id: 'A' });
});

it('全体一覧向けの最新順は未読優先を外し、既定順と同じ件数を返す', async () => {
  const address = await connect('A');
  await incoming(address, '古い未読', '本文', [], 'older@example.org');
  await incoming(address, '新しい既読', '本文', [], 'newer@example.org');
  const newer = data.raw.prepare("SELECT id FROM account_email_threads WHERE customer_email='newer@example.org'").pluck().get() as string;
  await request('A', `threads/${newer}/read`, 'POST');
  data.raw.exec("UPDATE account_email_threads SET last_message_at=CASE customer_email WHEN 'older@example.org' THEN '2026-12-10T00:00:00.000Z' ELSE '2026-12-12T00:00:00.000Z' END");
  const normal = (await (await request('A', 'inbox')).json<{ data: { items: { subject: string }[]; summary: unknown } }>()).data;
  const latest = (await (await request('A', 'inbox?sort=latest')).json<{ data: { items: { subject: string }[]; summary: unknown } }>()).data;
  expect(normal.items.map(item => item.subject)).toEqual(['古い未読', '新しい既読']);
  expect(latest.items.map(item => item.subject)).toEqual(['新しい既読', '古い未読']);
  expect(latest.summary).toEqual(normal.summary);
});

/** musubo に中身が残っている添付の形にする。 */
function keepContent(id: string, content: string | Buffer) {
  const bytes = Buffer.from(content);
  for (let part = 0; part * 262144 < bytes.length; part += 1) data.raw.prepare('INSERT INTO account_email_attachment_parts(attachment_id,part,content) VALUES (?,?,?)').run(id, part, bytes.subarray(part * 262144, (part + 1) * 262144));
}

it('メールの古い未返信を最新400件の外から取得し、同時刻の続きも欠落しない', async()=>{
 await connect('A');
 const connection=data.raw.prepare("SELECT id FROM account_email_connections WHERE account_id='A'").get() as {id:string};
 const insert=data.raw.prepare("INSERT INTO account_email_threads(id,connection_id,customer_email,status,subject,last_message_at) VALUES (?,?,?,'unread','見本','2026-01-01T00:00:00Z')");
 for(let i=0;i<405;i++)insert.run(`sample-${String(i).padStart(3,'0')}`,connection.id,`sample-${i}@example.test`);
 const page=async(q:string)=>{const r=await request('A','inbox?sort=oldest&limit=200'+q);expect(r.status).toBe(200);return (await r.json() as any).data};
 const first=await page('');expect(first.items[0].threadId).toBe('sample-000');
 const second=await page('&'+new URLSearchParams(first.nextCursor));
 const third=await page('&'+new URLSearchParams(second.nextCursor));
 expect([first.summary.total,second.summary.total,third.summary.total]).toEqual([405,405,405]);
 expect(third.items).toHaveLength(5);expect(third.nextCursor).toBeNull();
 expect(new Set([...first.items,...second.items,...third.items].map(i=>i.threadId)).size).toBe(405);
 expect((await request('B','inbox?sort=oldest')).status).toBe(200);
 expect((await (await request('B','inbox?sort=oldest')).json() as any).data.items).toHaveLength(0);
});
