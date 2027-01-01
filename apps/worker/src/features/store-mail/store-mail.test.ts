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
import { htmlText, mailText, parseStoreMail } from './mail-text.js';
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
  it.each([['<', ''], ['<a ', 'text/plain'], ['<style ', ''], ['<!--', ''], ['&lt;', 'text/plain'], ['\n ', 'text/plain'], ['<p>a</p>', '']])('HTML（%s の連続）は入力に比例する手数で読み取る', async (piece, plain) => {
    for (const size of [4_000, 16_000, 64_000, 400_000]) {
      const html = piece.repeat(Math.ceil(size / piece.length));
      const raw = ['From: a@example.net', 'Content-Type: multipart/mixed; boundary=X', '', ...(plain ? ['--X', `Content-Type: ${plain}`, '', 'はじめ'] : []), '--X', 'Content-Type: text/html; charset=UTF-8', '', html, '--X--', ''].join('\r\n');
      let work = 0;
      const charge = (amount: number) => {
        work += amount;
        if (work > raw.length * 150) throw new Error('入力に対して走査量が多すぎます');
      };
      const indexOf = String.prototype.indexOf;
      const slice = String.prototype.slice;
      const indexSpy = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, needle: string, position = 0) {
        const found = indexOf.call(this, needle, position);
        charge(Math.max(0, (found < 0 ? this.length : found + needle.length) - position));
        return found;
      });
      const sliceSpy = vi.spyOn(String.prototype, 'slice').mockImplementation(function (this: string, start?: number, end?: number) {
        const result = slice.call(this, start, end);
        charge(result.length);
        return result;
      });
      let text: string;
      try {
        text = mailText(await parseStoreMail(new TextEncoder().encode(raw).buffer as ArrayBuffer));
        expect(htmlText(html)).toBeTypeOf('string');
      } finally {
        indexSpy.mockRestore();
        sliceSpy.mockRestore();
      }
      expect(text.length).toBeLessThanOrEqual(200_000);
      if (plain) expect(text).toMatch(/^はじめ/);
    }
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

describe('添付を見る', () => {
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 20, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]), Buffer.alloc(300, 7), Buffer.from([0xff, 0xd9])]);
  const PDF = Buffer.from(`%PDF-1.4\n${'x'.repeat(200)}\n%%EOF`);
  const file = (name: string, type: string, content: Buffer) => [`Content-Type: ${type}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, 'Content-Transfer-Encoding: base64', '', content.toString('base64').replace(/(.{76})/g, '$1\r\n')];
  const withFiles = (uid: number, files: string[][], id = `<f${uid}@example.net>`) => ({ uid, raw: ['From: hanako@example.net', 'Subject: files', ...(id ? [`Message-ID: ${id}`] : []), 'Content-Type: multipart/mixed; boundary=X', '', '--X', 'Content-Type: text/plain', '', 'hello', ...files.flatMap((part) => ['--X', ...part]), '--X--', ''].join('\r\n') });
  const arrive = async (...mails: ReturnType<typeof withFiles>[]) => {
    await call('/connection/login', 'POST', LOGIN);
    server.mails = mails;
    await pull();
    return (await detail(threads()[0]!.id)).messages.flatMap((row) => row.attachments ?? []);
  };
  const get = (id: string, view = true, headers: Record<string, string> = {}) => app.request(`/api/account-email/A/attachments/${id}${view ? '/view' : ''}`, { headers }, env);
  const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer());
  const code = async (response: Response) => [response.status, (await response.json() as { code?: string }).code];

  it('中身は残さず、押した時にその添付の部分だけを取り寄せる。お店のメールは変えない', async () => {
    const files = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG), file('order.pdf', 'application/pdf', PDF), file('list.csv', 'text/csv', Buffer.from('a,b'))]));
    expect(files.map((row) => [row.filename, row.size, row.access, row.kept])).toEqual([['photo.jpg', JPEG.length, 'view', false], ['order.pdf', PDF.length, 'view', false], ['list.csv', 3, 'save', false]]);
    expect(data.raw.prepare('SELECT COUNT(*) AS n FROM account_email_attachment_parts').get()).toEqual({ n: 0 });
    server.commands = [];
    const photo = await get(files[0]!.id);
    expect([photo.status, photo.headers.get('content-type'), photo.headers.get('cache-control'), photo.headers.get('x-content-type-options')]).toEqual([200, 'image/jpeg', 'private, no-store', 'nosniff']);
    expect((await bytes(photo)).equals(JPEG)).toBe(true);
    expect(server.commands.filter((row) => /STORE|EXPUNGE|SELECT|BODY\[|PEEK\[\]/.test(row))).toEqual([]);
    expect((await bytes(await get(files[1]!.id))).equals(PDF)).toBe(true);
    const csv = await get(files[2]!.id, false);
    expect([csv.headers.get('content-type'), (await bytes(csv)).toString()]).toEqual(['application/octet-stream', 'a,b']);
    expect((await get(files[2]!.id)).status).toBe(400);
    expect(data.raw.prepare('SELECT COUNT(*) AS n FROM account_email_attachment_parts').get()).toEqual({ n: 0 });
  });
  it('文字のまま届く添付は、末尾の改行も同じ形で渡す', async () => {
    const plain = (name: string, text: string) => [`Content-Type: text/csv; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, '', text];
    const files = await arrive(withFiles(1, [plain('a.csv', 'a,b\r\nc,d\r\n'), plain('b.csv', 'x,y'), plain('c.csv', '')]));
    for (const row of files) {
      const response = await get(row.id, false);
      expect([row.filename, response.status, (await bytes(response)).length]).toEqual([row.filename, 200, row.size]);
    }
    expect(files.length).toBeGreaterThan(1);
  });
  it('つなぐ相手が返事をしない時は30秒で戻り、受信箱を見るだけの鍵の人には渡さない', async () => {
    const [photo] = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG)]));
    const viewer = new Hono<Env>();
    viewer.use('*', async (c, next) => { c.set('staff', { id: 'V', name: '見本', role: 'staff', readOnly: false, permissionKeys: [], viewPermissionKeys: ['/chats'] } as unknown as Env['Variables']['staff']); return next(); });
    viewer.route('/api/account-email/:accountId', accountEmail);
    for (const tail of ['', '/view']) expect((await viewer.request(`/api/account-email/A/attachments/${photo!.id}${tail}`, {}, env)).status).toBe(403);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    net.connect = () => ({ readable: new ReadableStream(), writable: new WritableStream(), closed: new Promise(() => {}), opened: new Promise(() => {}), close: async () => {} });
    try {
      const waiting = get(photo!.id);
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await code(await waiting)).toEqual([503, 'NOT_FETCHED']);
    } finally { vi.useRealTimers(); net.connect = server.connect; }
    expect((await get(photo!.id)).status).toBe(200);
  });
  it('同じ名前と大きさの添付が並んでいても、押した方を渡す', async () => {
    const other = Buffer.from(JPEG); other[50] = 9;
    const files = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG), file('photo.jpg', 'image/jpeg', other)]));
    expect((await bytes(await get(files[0]!.id))).equals(JPEG)).toBe(true);
    expect((await bytes(await get(files[1]!.id))).equals(other)).toBe(true);
  });
  it('受信トレイから移したメールは、すべてのメールから探す。ごみ箱と迷惑メールは開かない', async () => {
    const [photo] = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG)]));
    server.folders = { '"[Gmail]/Trash"': { flags: '\\Trash', mails: server.mails }, '&j,dg0TDhMPww6w-': { flags: '', mails: server.mails }, Work: { flags: '', mails: [] } };
    server.mails = [];
    server.commands = [];
    expect(await code(await get(photo!.id))).toEqual([404, 'FILE_GONE']);
    expect(server.commands.filter((row) => row.startsWith('EXAMINE'))).toEqual(['EXAMINE INBOX', 'EXAMINE "Sent Box"', 'EXAMINE Work']);
    server.folders['"[Gmail]/All Mail"'] = { flags: '\\All', mails: [withFiles(40, [file('photo.jpg', 'image/jpeg', JPEG)], '<f1@example.net>')] };
    server.commands = [];
    expect((await get(photo!.id)).status).toBe(200);
    expect(server.commands.filter((row) => row.startsWith('EXAMINE'))).toEqual(['EXAMINE INBOX', 'EXAMINE "[Gmail]/All Mail"']);
  });
  it('番号の無いメールは、中身が全部同じ物だけを渡す', async () => {
    const [photo] = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG)], ''));
    expect((await bytes(await get(photo!.id))).equals(JPEG)).toBe(true);
    server.mails = [{ uid: 2, raw: server.mails[0]!.raw.replace('hello', 'hullo') }];
    expect(await code(await get(photo!.id))).toEqual([404, 'FILE_GONE']);
  });
  it('同じ番号でも、差出人が違う・中身が2通りある時は渡さない', async () => {
    const [photo] = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG)]));
    const original = server.mails[0]!, other = Buffer.from(JPEG); other[50] = 9;
    server.mails = [{ uid: 5, raw: original.raw.replace('hanako@', 'taro@') }];
    expect(await code(await get(photo!.id))).toEqual([404, 'FILE_GONE']);
    server.mails = [original, withFiles(6, [file('photo.jpg', 'image/jpeg', other)], '<f1@example.net>')];
    expect(await code(await get(photo!.id))).toEqual([404, 'FILE_GONE']);
  });
  it('入れない・つながらない時は理由を分け、次の人を待たせたままにしない', async () => {
    const [photo] = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG)]));
    server.password = 'changed';
    expect(await code(await get(photo!.id))).toEqual([409, 'LOGIN_FAILED']);
    expect(data.raw.prepare('SELECT failed_at,refused_count FROM account_email_logins').get()).toEqual({ failed_at: null, refused_count: 0 });
    server.password = 'secret';
    const hosts = server.hosts;
    server.hosts = new Set();
    expect(await code(await get(photo!.id))).toEqual([503, 'NOT_FETCHED']);
    server.hosts = hosts;
    expect((await Promise.all([get(photo!.id), get(photo!.id)])).map((row) => row.status)).toEqual([200, 200]);
    data.raw.exec("UPDATE account_email_logins SET failed_at='2026-12-28T00:00:00.000Z'");
    server.commands = [];
    expect(await code(await get(photo!.id))).toEqual([409, 'LOGIN_FAILED']);
    expect(server.commands).toEqual([]);
  });
  it('閲覧のみ・代理ログイン・ほかの店では見ることも保存もできず、1分30回で止まる', async () => {
    const [photo] = await arrive(withFiles(1, [file('photo.jpg', 'image/jpeg', JPEG)]));
    for (const view of [true, false]) for (const name of ['readonly', 'impersonating']) expect((await get(photo!.id, view, { [name]: '1' })).status).toBe(403);
    expect((await app.request(`/api/account-email/B/attachments/${photo!.id}/view`, {}, env)).status).not.toBe(200);
    data.raw.exec("INSERT OR REPLACE INTO auth_throttles(key,count,window_start) SELECT 'sensitive:store-mail-view:A',30,strftime('%Y-%m-%dT%H:%M:%f','now','+9 hours')");
    expect(await code(await get(photo!.id))).toEqual([429, 'rate_limited']);
  });
  it('番号で書かれた文字は、元の文字で出す', () => {
    expect(mailText({ html: '<p>Castles&#44; parks &#x2764; &#1; &amp;</p>' })).toBe('Castles, parks ❤ &#1; &');
    expect(mailText({ text: 'A&#44; B' })).toBe('A, B');
  });
});
