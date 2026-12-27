import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountEmailThreadDetail } from '@line-crm/shared';
import { createTestD1 } from '../../test-utils/d1-sqlite.js';
import { FakeMailServer } from '../../test-utils/fake-mail-server.js';
import { accountEmail } from '../../routes/account-email.js';
import { storeEmailInboxList } from '../../services/inbox-channel-list.js';
import { maskPiiDeep } from '../../middleware/impersonation.js';
import type { Env } from '../../worker-env.js';
import { publicMailHost } from './hosts.js';
import { quoteImap } from './imap.js';
import { mailText, parseStoreMail } from './mail-text.js';
import { pullStoreMail } from './index.js';

const net = vi.hoisted(() => ({ connect: null as unknown }));
vi.mock('cloudflare:sockets', () => ({ connect: (...args: unknown[]) => (net.connect as (...rest: unknown[]) => unknown)(...args) }));

let data: ReturnType<typeof createTestD1>;
let env: Env['Bindings'];
let server: FakeMailServer;
let dns: Record<string, Array<{ type: number; data: string }>>;
const app = new Hono<Env>();
app.use('*', async (c, next) => {
  c.set('staff', { id: c.req.header('staff') ?? 'A', name: '見本 担当', role: c.req.header('role') === 'staff' ? 'staff' : 'owner', readOnly: c.req.header('readonly') === '1', permissionKeys: ['/chats'] } as Env['Variables']['staff']);
  if (c.req.header('impersonating')) c.set('impersonation', { id: 'x' } as Env['Variables']['impersonation']);
  return next();
});
app.route('/api/account-email/:accountId', accountEmail);

const call = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
  const response = await app.request(`/api/account-email/A${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { status: response.status, body: await response.json() as { code?: string; error?: string; data: Record<string, unknown> } };
};
const LOGIN = { provider: 'domain', address: 'shop@example.com', password: 'secret' };
const mail = (uid: number, from: string, text: string, extra: string[] = []) => ({ uid, raw: [`From: ${from}`, 'To: shop@example.com', `Subject: =?UTF-8?B?${Buffer.from('商品について').toString('base64')}?=`, `Message-ID: <m${uid}@example.net>`, ...extra, 'Content-Type: text/plain; charset=UTF-8', '', text, ''].join('\r\n') });
let clock = Date.now();
const pull = () => pullStoreMail(env, (clock += 5 * 60_000));
const threads = () => data.raw.prepare('SELECT id,customer_email,sender_email,status FROM account_email_threads ORDER BY customer_email').all() as Array<{ id: string; customer_email: string; sender_email: string | null; status: string }>;
const detail = async (id: string) => (await call(`/threads/${id}`)).body.data as unknown as AccountEmailThreadDetail;
const reply = (id: string, requestId = crypto.randomUUID(), text = 'お問い合わせありがとうございます。') => call(`/threads/${id}/replies`, 'POST', { text, requestId });

beforeEach(() => {
  data = createTestD1({ foreignKeys: true });
  data.raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES ('A','A','見本 店舗A','a','a');
    INSERT INTO staff_members(id,name,role,api_key,account_scope) VALUES ('A','見本 担当','owner','fixture-a','accounts'),('B','見本 担当B','owner','fixture-b','accounts');
    INSERT INTO staff_account_scopes(staff_id,line_account_id,created_at) VALUES ('A','A','now'),('B','A','now');`);
  env = { DB: data.db, ACCOUNT_EMAIL_DOMAIN: 'inbox.example.org', LINE_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Env['Bindings'];
  server = new FakeMailServer();
  net.connect = server.connect;
  dns = { 'MX:example.com': [{ type: 15, data: '10 mail.example.com.' }] };
  clock = Date.now();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    return Response.json({ Answer: dns[`${url.searchParams.get('type')}:${url.searchParams.get('name')}`] ?? [] });
  });
});
afterEach(() => { vi.unstubAllGlobals(); data.raw.close(); });

describe('つなぐ', () => {
  it('アドレスからサーバーを探し、受信と送信を確かめて保存する。パスワードは暗号で残し、返さない', async () => {
    const result = await call('/connection/login', 'POST', LOGIN);
    expect(result.status).toBe(200);
    expect(result.body.data).toMatchObject({ status: 'connected', method: 'login', provider: 'domain', canReply: true, replyFromName: '見本 店舗A', mailbox: 'shop@example.com', address: null });
    expect(JSON.stringify(result.body)).not.toContain('secret');
    const row = data.raw.prepare('SELECT * FROM account_email_logins').get() as Record<string, unknown>;
    expect(row).toMatchObject({ imap_host: 'mail.example.com', smtp_host: 'mail.example.com', smtp_port: 465 });
    expect(String(row.password_encrypted)).not.toContain('secret');
  });
  it('465番が使えない時は587番の暗号に切り替えてつなぐ', async () => {
    server.smtpPorts = new Set([587]);
    expect((await call('/connection/login', 'POST', LOGIN)).status).toBe(200);
    expect(data.raw.prepare('SELECT smtp_port FROM account_email_logins').get()).toEqual({ smtp_port: 587 });
  });
  it.each([
    ['パスワードが違う', () => {}, { ...LOGIN, password: 'wrong' }, 'LOGIN_REFUSED'],
    ['サーバーが見つからない', () => { server.hosts.clear(); }, LOGIN, 'SERVER_UNKNOWN'],
    ['送る方だけ断られる', () => { server.smtp = 'refuse_login'; }, LOGIN, 'SEND_REFUSED'],
    ['中身がGoogle', () => { dns['MX:example.com'] = [{ type: 15, data: '1 aspmx.l.google.com.' }]; }, LOGIN, 'GOOGLE_HOSTED'],
    ['中身がMicrosoft', () => { dns['MX:example.com'] = [{ type: 15, data: '0 example-com.mail.protection.outlook.com.' }]; }, LOGIN, 'MICROSOFT_HOSTED'],
  ])('%s時は保存せず、理由だけを返す', async (_name, arrange, body, code) => {
    arrange();
    const result = await call('/connection/login', 'POST', body);
    expect([result.status, result.body.code]).toEqual([422, code]);
    expect(JSON.stringify(result.body)).not.toMatch(/customer@example|denied|5\.7\.8/);
    expect(data.raw.prepare('SELECT COUNT(*) AS n FROM account_email_connections').get()).toEqual({ n: 0 });
  });
  it.each(['127.0.0.1', '10.0.0.5', 'localhost', 'db.internal', 'printer.local', '[::1]', 'mail', 'a b.example.com', '169.254.169.254', '2130706433', 'x.test'])('%s にはつながない', async (host) => {
    expect(publicMailHost(host)).toBeNull();
    expect((await call('/connection/login', 'POST', { ...LOGIN, imapHost: host, smtpHost: host })).status).toBe(400);
    expect(server.connections).toEqual([]);
  });
  it('パスワードに改行を入れて命令を差し込めない', async () => {
    expect(() => quoteImap('a"\r\nX LOGOUT')).toThrow();
    expect(quoteImap('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect((await call('/connection/login', 'POST', { ...LOGIN, password: 'secret\r\nM9 DELETE INBOX' })).body.code).toBe('LOGIN_REFUSED');
    expect(server.commands.join()).not.toContain('DELETE');
  });
  it('スタッフ・閲覧のみ・代理ログインではつなげず、何度も試すと止まる', async () => {
    for (const [name, value] of [['role', 'staff'], ['readonly', '1'], ['impersonating', '1']] as const) expect((await call('/connection/login', 'POST', LOGIN, { [name]: value })).status).toBe(403);
    for (let index = 0; index < 10; index += 1) await call('/connection/login', 'POST', { ...LOGIN, password: 'wrong' });
    expect((await call('/connection/login', 'POST', LOGIN)).status).toBe(429);
  });
});

describe('読む', () => {
  it('つなぐ前のメールは取り込まず、その後に届いた物だけを1通ずつ入れる', async () => {
    server.mails = [mail(1, 'old@example.net', '前のメール')];
    await call('/connection/login', 'POST', LOGIN);
    await pull();
    expect(threads()).toEqual([]);
    server.mails.push(mail(2, 'Hanako <hanako@example.net>', 'はじめまして'), mail(3, 'hanako@example.net', '追伸'));
    await pull();
    await pull();
    expect(threads()).toMatchObject([{ customer_email: 'hanako@example.net', sender_email: null, status: 'unread' }]);
    expect((await detail(threads()[0]!.id)).messages.map((row) => [row.direction, row.body_text.trim(), row.subject])).toEqual([['incoming', 'はじめまして', '商品について'], ['incoming', '追伸', '商品について']]);
    expect(server.commands.filter((row) => /STORE|EXPUNGE|SELECT|BODY\[/.test(row))).toEqual([]);
  });
  it('返信先が書かれたメールは、差出人が同じでもお客さまごとに分ける', async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = [mail(1, 'form@example.com', '1人目', ['Reply-To: a@example.net']), mail(2, 'form@example.com', '2人目', ['Reply-To: b@example.net'])];
    await pull();
    expect(threads().map((row) => [row.customer_email, row.sender_email])).toEqual([['a@example.net', 'form@example.com'], ['b@example.net', 'form@example.com']]);
    expect((await detail(threads()[0]!.id)).reply).toEqual({ recipientEmail: 'a@example.net', senderEmail: 'shop@example.com', fromName: '見本 店舗A', differsFromSender: true });
  });
  it('自動返信は入れず、大きすぎるメールと出せない添付は、その事を書いて先へ進む', async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = [mail(1, 'auto@example.net', '不在です', ['Auto-Submitted: auto-replied']), { ...mail(2, 'big@example.net', '大きい'), size: 11 * 1024 * 1024 },
      { uid: 3, raw: ['From: file@example.net', 'Message-ID: <f@example.net>', 'Content-Type: multipart/mixed; boundary=X', '', '--X', 'Content-Type: text/plain', '', 'hello', '--X', 'Content-Type: application/x-msdownload; name=a.exe', 'Content-Disposition: attachment; filename=a.exe', '', 'MZ', '--X--', ''].join('\r\n') }];
    await pull();
    const rows = threads();
    expect(rows.map((row) => row.customer_email)).toEqual(['big@example.net', 'file@example.net']);
    expect((await detail(rows[0]!.id)).messages[0]!.body_text).toContain('お店のメールで見てください');
    const file = (await detail(rows[1]!.id)).messages[0]!;
    expect(file.body_text).toContain('ここに出せない添付');
    expect(file.attachments).toEqual([]);
    expect(data.raw.prepare('SELECT last_uid FROM account_email_logins').get()).toEqual({ last_uid: 3 });
  });
  it('読むたびに落ちる1通は、くり返した後で飛ばして知らせ、後ろのメールを入れる', async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = [mail(1, 'broken@example.net', '読めない'), mail(2, 'next@example.net', '次のメール')];
    data.raw.exec("CREATE TRIGGER broken BEFORE INSERT ON account_email_threads WHEN NEW.customer_email='broken@example.net' BEGIN SELECT RAISE(ABORT,'broken'); END");
    await pull(); await pull(); await pull();
    expect(threads()).toEqual([]);
    await pull(); await pull();
    expect(threads().map((row) => row.customer_email)).toEqual(['next@example.net']);
    expect(data.raw.prepare("SELECT COUNT(*) AS n FROM notifications WHERE event_type='account_email_unreadable'").get()).toEqual({ n: 1 });
  });
  it.each([['<', ''], ['<a ', 'text/plain'], ['<style ', ''], ['<!--', ''], ['&lt;', 'text/plain'], ['\n ', 'text/plain'], ['<p>a</p>', '']])('わざと重くした HTML（%s の連続）でも、すぐ終わる', async (piece, plain) => {
    const html = piece.repeat(Math.ceil(400_000 / piece.length));
    const raw = ['From: a@example.net', 'Content-Type: multipart/mixed; boundary=X', '', ...(plain ? ['--X', `Content-Type: ${plain}`, '', 'はじめ'] : []), '--X', 'Content-Type: text/html; charset=UTF-8', '', html, '--X--', ''].join('\r\n');
    const started = performance.now();
    mailText(await parseStoreMail(new TextEncoder().encode(raw).buffer as ArrayBuffer));
    expect(performance.now() - started).toBeLessThan(1500);
  });
  it('HTML から文字だけを取り出し、書かれた記号はそのまま残す', async () => {
    const html = '<html><head><style>p{color:red}</style></head><body><!-- 内緒 --><p>1 < 2 &amp; &lt;b&gt;</p><p>次<br>行</p><SCRIPT>alert(1)</SCRIPT></body></html>';
    expect(mailText({ html })).toBe('1 < 2 & <b>\n次\n行');
    const raw = `From: a@example.net\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n`;
    expect(mailText(await parseStoreMail(new TextEncoder().encode(raw).buffer as ArrayBuffer))).toBe('1 < 2 & <b>\n次\n行');
  });
  it('@の前を引用符で囲んだ古い携帯のアドレスも受け取り、返信できる', async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = [mail(1, '<"abc..def."@docomo.example.jp>', '携帯から')];
    await pull();
    const [row] = threads();
    expect(row!.customer_email).toBe('"abc..def."@docomo.example.jp');
    await reply(row!.id);
    expect(server.sent[0]!.to).toBe('RCPT TO:<"abc..def."@docomo.example.jp>');
  });
  it('続けて3回断られた時だけ止めて1回知らせ、つなぎ直すと、その間のメールも入る', async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.password = 'changed';
    server.mails = [mail(1, 'late@example.net', '間に届いた')];
    await pull(); await pull();
    expect((await call('/connection')).body.data).toMatchObject({ issue: null, canReply: true });
    await pull(); await pull();
    expect((await call('/connection')).body.data).toMatchObject({ issue: 'login_failed', canReply: false, provider: 'domain' });
    expect(data.raw.prepare("SELECT COUNT(*) AS n FROM notifications WHERE event_type='account_email_login_failed'").get()).toEqual({ n: 1 });
    expect((await call('/connection/login', 'POST', { ...LOGIN, password: 'changed' })).status).toBe(200);
    await pull();
    expect(threads().map((row) => row.customer_email)).toEqual(['late@example.net']);
  });
  it('つながらないだけの時は、パスワードの間違いとしない', async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.hosts.clear();
    for (let index = 0; index < 4; index += 1) await pull();
    expect((await call('/connection')).body.data).toMatchObject({ issue: null });
    data.raw.prepare('UPDATE account_email_connections SET checked_at=?').run(new Date(Date.now() - 2 * 3600_000).toISOString());
    expect((await call('/connection')).body.data).toMatchObject({ status: 'connected', issue: 'unreachable' });
  });
});

describe('返信する', () => {
  const ready = async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = [mail(1, 'Hanako <hanako@example.net>', 'はじめまして', ['References: <old@example.net>'])];
    await pull();
    return threads()[0]!.id;
  };
  it('お店のアドレスから続きとして送り、対応中にする。ほかの人の未読は変えない', async () => {
    const id = await ready();
    await call(`/threads/${id}/read`, 'POST', {}, { staff: 'B' });
    const result = await reply(id);
    expect(result.body.data).toMatchObject({ sendStatus: 'sent' });
    const [sent] = server.sent;
    expect([sent!.from, sent!.to]).toEqual(['MAIL FROM:<shop@example.com>', 'RCPT TO:<hanako@example.net>']);
    expect(sent!.raw).toContain('In-Reply-To: <m1@example.net>');
    expect(sent!.raw.replace(/\r\n /g, ' ')).toContain('References: <old@example.net> <m1@example.net>');
    expect(Buffer.from(sent!.raw.split('\r\n\r\n')[1]!, 'base64').toString()).toBe('お問い合わせありがとうございます。');
    const view = await detail(id);
    expect(view.thread.status).toBe('in_progress');
    expect(view.messages[1]).toMatchObject({ direction: 'outgoing', send_status: 'sent', sent_by_staff_name: '見本 担当', body_text: 'お問い合わせありがとうございます。' });
    const list = await storeEmailInboxList(env.DB, { accounts: ['A'], staffId: 'B', query: '', unreadOnly: false }, { beforeUnread: null, unreadFirst: false, limit: 10 });
    expect(list).toMatchObject([{ isUnread: false, canReply: true, lastMessageDirection: 'outgoing', lastMessageContent: 'お問い合わせありがとうございます。' }]);
    await vi.waitFor(() => expect(server.kept).toHaveLength(1));
    server.mails.push(mail(2, 'hanako@example.net', 'ありがとう'));
    await pull();
    expect((await detail(id)).thread.status).toBe('unread');
  });
  it('同じ印は押し直しても1通。返事が途切れた時は「届いたか不明」で、送り直さない', async () => {
    const id = await ready();
    const same = crypto.randomUUID();
    await reply(id, same); await reply(id, same);
    expect(server.sent).toHaveLength(1);
    server.smtp = 'cut_after_body';
    const cut = crypto.randomUUID();
    expect((await reply(id, cut)).body.data.sendStatus).toBe('unknown');
    expect((await reply(id, cut)).body.data.sendStatus).toBe('unknown');
    expect(server.sent).toHaveLength(2);
    expect((await detail(id)).messages.map((row) => row.send_status)).toEqual([null, 'sent', 'unknown']);
  });
  it('送っている途中の押し直しは「送れた」と返さず、後で同じ印のまま送れる', async () => {
    const id = await ready();
    const same = crypto.randomUUID();
    server.smtp = 'refuse_recipient';
    const [first, second] = await Promise.all([reply(id, same), reply(id, same)]);
    expect([first.body.code, second.body.code].sort()).toEqual(['NOT_SENT', 'SENDING']);
    server.smtp = 'ok';
    expect((await reply(id, same)).body.data.sendStatus).toBe('sent');
    expect(server.sent).toHaveLength(1);
  });
  it('代理ログインで名前と連絡先を伏せる時は、宛先と差出人も伏せる', async () => {
    const id = await ready();
    await reply(id);
    const masked = JSON.stringify(maskPiiDeep(await detail(id)));
    expect(masked).not.toMatch(/hanako@|shop@|見本 担当/);
  });
  it('送っていないと分かる失敗は控えも残さず、状態も変えない', async () => {
    const id = await ready();
    server.smtp = 'refuse_recipient';
    expect((await reply(id)).status).toBe(503);
    server.smtp = 'refuse_login';
    expect((await reply(id)).body.code).toBe('LOGIN_FAILED');
    const view = await detail(id);
    expect([view.thread.status, view.messages.length]).toEqual(['unread', 1]);
  });
  it('1日200通を超えたら送らない', async () => {
    const id = await ready();
    const add = data.raw.prepare("INSERT INTO account_email_messages(id,thread_id,dedup_key,subject,body_text,created_at,direction,send_status) VALUES(?,?,?,'x','x',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'outgoing','sent')");
    for (let index = 0; index < 200; index += 1) add.run(`r${index}`, id, `r${index}`);
    expect(await reply(id)).toMatchObject({ status: 429, body: { code: 'DAILY_LIMIT' } });
    expect(server.sent).toEqual([]);
  });
  it.each(['no-reply@example.net', 'noreply+1@example.net', 'shop@example.com'])('%s には返信できない', async (from) => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = [mail(1, from, 'お知らせ')];
    await pull();
    const id = threads()[0]!.id;
    expect(await detail(id)).toMatchObject({ canReply: false, reply: null, replyBlocked: 'no_reply' });
    expect((await reply(id)).status).toBe(409);
    expect(server.sent).toEqual([]);
  });
  it('閲覧のみ・代理ログインでは送れず、宛先や件名に改行を差し込めない', async () => {
    const id = await ready();
    const body = { text: 'x', requestId: crypto.randomUUID() };
    expect((await call(`/threads/${id}/replies`, 'POST', body, { readonly: '1' })).status).toBe(403);
    expect((await call(`/threads/${id}/replies`, 'POST', body, { impersonating: '1' })).status).toBe(403);
    data.raw.prepare('UPDATE account_email_messages SET subject=?').run('件名\r\nBcc: evil@example.net');
    await reply(id, undefined, '1行目\n.\n2行目');
    expect(server.sent[0]!.raw).not.toContain('Bcc');
    expect(Buffer.from(server.sent[0]!.raw.split('\r\n\r\n')[1]!, 'base64').toString()).toBe('1行目\r\n.\r\n2行目');
  });
});

describe('解除とつなぎ直し', () => {
  const connected = async () => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = [mail(1, 'hanako@example.net', 'はじめまして')];
    await pull();
    return (await call('/connection')).body.data.connectionId as string;
  };
  it('解除でパスワードを消し、同じアドレスでつなぎ直すと会話が戻る', async () => {
    const id = await connected();
    await call('/connection', 'DELETE', undefined, { 'If-Match': `"${id}"` });
    expect(data.raw.prepare('SELECT COUNT(*) AS n FROM account_email_logins').get()).toEqual({ n: 0 });
    expect((await call('/inbox')).body.data.items).toEqual([]);
    await call('/connection/login', 'POST', LOGIN);
    expect((await call('/connection')).body.data.connectionId).not.toBe(id);
    expect((await call('/inbox')).body.data.items).toHaveLength(1);
  });
  it('代理ログインでは、つなぐ・解除・転送の操作ができない', async () => {
    const id = await connected();
    const as = { impersonating: '1' };
    expect((await call('/connection', 'DELETE', undefined, { ...as, 'If-Match': `"${id}"` })).status).toBe(403);
    expect((await call('/connection', 'POST', { mailbox: 'shop@example.com' }, as)).status).toBe(403);
    expect((await call('/connection/verify', 'POST', {}, as)).status).toBe(403);
    expect((await call('/connection')).body.data).toMatchObject({ status: 'connected', canReply: true });
  });
  it('持ち主が変わった店と、別のアドレスでは、前の会話を戻さない', async () => {
    const id = await connected();
    await call('/connection', 'DELETE', undefined, { 'If-Match': `"${id}"` });
    data.raw.exec("INSERT INTO tenants(id,name) VALUES('other','別の統括'); UPDATE line_accounts SET tenant_id='other' WHERE id='A'; UPDATE line_accounts SET tenant_id=(SELECT id FROM tenants WHERE id<>'other' LIMIT 1) WHERE id='A'");
    await call('/connection/login', 'POST', LOGIN);
    expect((await call('/connection')).body.data.connectionId).not.toBe(id);
    expect((await call('/inbox')).body.data.items).toEqual([]);
    expect((await call('/connection/login', 'POST', { ...LOGIN, address: 'else@example.com' })).status).toBe(409);
  });
  it('転送でつないだ店は、会話を残したままログインに切り替わり、同じメールは1通だけになる', async () => {
    data.raw.exec(`INSERT INTO account_email_connections(id,account_id,address,mailbox,status,created_at) VALUES('F','A','inbox-f@inbox.example.org','shop@example.com','connected','2026-01-01');
      INSERT INTO account_email_threads(id,connection_id,customer_email,subject,last_message_at) VALUES('T','F','hanako@example.net','前','2026-01-01T00:00:00.000Z');`);
    expect(await detail('T')).toMatchObject({ canReply: false, replyBlocked: 'forward' });
    await call('/connection/login', 'POST', LOGIN);
    expect((await call('/connection')).body.data).toMatchObject({ connectionId: 'F', method: 'login' });
    expect(await detail('T')).toMatchObject({ canReply: true });
  });
});
