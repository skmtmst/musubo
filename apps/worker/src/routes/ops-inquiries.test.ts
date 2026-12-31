import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { createDkimTestKey, dkimDnsFetch, signDkim, type DkimTestKey } from '../test-utils/dkim-sign.js';

const mocks = vi.hoisted(() => ({
  operator: vi.fn(async (_env: unknown, _mail: { subject: string; body: string }) => {}),
  robot: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as { ok: true } | { ok: false; reason: string }),
}));
vi.mock('../services/plain-mail.js', () => ({ sendPlainMail: mocks.operator }));
vi.mock('../services/turnstile.js', () => ({ verifyTurnstile: mocks.robot }));

const { publicInquiries, inquiryCorsOrigin } = await import('./public-inquiries.js');
const { opsInquiries } = await import('./ops-inquiries.js');
const { opsSupport } = await import('./ops-support.js');
const { receiveInquiryMail } = await import('../features/ops-inquiries/inbound.js');
const { reportSpamInquiries } = await import('../features/ops-inquiries/index.js');

const { runDailyRetention } = await import('../features/daily-retention/index.js');

const SITE = 'https://musubo.jp';
const ADDRESS = 'contact@musubo.jp';
type Sent = { to: string; subject: string; text: string; html: string; headers: Record<string, string> };

let testDb: SqliteD1;
let sent: Sent[];
let sendFails: boolean;
let files: Map<string, ArrayBuffer>;
let pending: Promise<unknown>[];

const environment = () => ({
  DB: testDb.db, WORKER_URL: 'https://api.musubo.jp', ADMIN_PUBLIC_URL: 'https://admin.musubo.jp',
  INQUIRY_EMAIL: ADDRESS, INQUIRY_SITE_ORIGIN: SITE, SUPPORT_NOTIFY_EMAIL: 'ops@example.com',
  EMAIL: { send: async (mail: Sent) => { if (sendFails) throw new Error('down'); sent.push(mail); return { messageId: `<sent-${sent.length}@musubo.jp>` }; } },
  IMAGES: {
    put: async (key: string, value: ArrayBuffer) => { files.set(key, value); },
    get: async (key: string) => files.has(key) ? { body: new Response(files.get(key)).body } : null,
    list: async ({ prefix }: { prefix: string }) => ({ objects: [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
    delete: async (keys: string[]) => { keys.forEach((key) => files.delete(key)); },
  },
}) as unknown as Env['Bindings'];

const master: AuthenticatedStaff = { id: 'master-1', name: '坂本 真人', role: 'owner', readOnly: false, tenantId: null };
const readOnly: AuthenticatedStaff = { ...master, id: 'master-ro', readOnly: true };
const stranger: AuthenticatedStaff = { ...master, id: 'owner-1', tenantId: 'tenant-a' };

async function request(path: string, init: RequestInit = {}, staff: AuthenticatedStaff | null = master) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { if (staff) c.set('staff', staff); return next(); });
  app.route('/', publicInquiries); app.route('/', opsInquiries); app.route('/', opsSupport);
  const response = await app.request(path, init, environment(), { waitUntil: (work: Promise<unknown>) => { pending.push(work); }, passThroughOnException: () => {} } as unknown as ExecutionContext);
  await Promise.all(pending.splice(0));
  return response;
}
const json = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const data = async (response: Response) => (await response.json() as { data: any }).data;

const form = (over: Record<string, unknown> = {}) => ({
  requestId: crypto.randomUUID(), company: '見本カフェ', name: '山田 花子', email: 'hanako@example.com', topic: '料金について知りたい',
  body: 'カフェを2店舗やっています。2店舗で使った時の月の料金を知りたいです。', source: '検索', agree: 'on', website: '', seconds: 40, turnstileToken: 't', ...over,
});
const submit = (over: Record<string, unknown> = {}, ip = '203.0.113.1', origin = SITE) =>
  request('/api/public/inquiries', { ...json(form(over)), headers: { 'content-type': 'application/json', origin, 'cf-connecting-ip': ip } }, null);

const list = async (audience = 'lead') => data(await request(`/api/ops/support/tickets?audience=${audience}`));
const detail = async (id: string) => data(await request(`/api/ops/support/tickets/${id}`));

const PASS = 'mx.cloudflare.net; dkim=pass header.d=example.com; dmarc=pass header.from=example.com policy.dmarc=none; spf=pass (mx.cloudflare.net: ok) smtp.mailfrom=hanako@example.com';
let key: DkimTestKey;
const bytesOf = (text: string) => new TextEncoder().encode(text).reduce((all, byte) => all + String.fromCharCode(byte), '');
/** auth：書かない＝本物の署名を付ける。null＝署名なし。文字＝署名なしで、先頭に偽の「確認済み」の行を書く。 */
async function mail(input: { signer?: string; signed?: string[]; to?: string; edit?: (raw: string) => string; from?: string; subject?: string; body?: string; headers?: string[]; auth?: string | null; id?: string; type?: string }) {
  const headers = [
    `From: ${input.from ?? '=?UTF-8?B?5bGx55SwIOiKseWtkA==?= <hanako@example.com>'}`, `To: ${input.to ?? ADDRESS}`, `Subject: ${input.subject ?? 'Hello'}`,
    `Message-ID: ${input.id ?? `<${crypto.randomUUID()}@example.com>`}`, ...(input.headers ?? []),
    `Content-Type: ${input.type ?? 'text/plain; charset=utf-8'}`, 'MIME-Version: 1.0',
  ].map(bytesOf);
  const body = bytesOf(input.body ?? 'question');
  let raw = input.auth === undefined
    ? await signDkim({ headers, body, domain: input.signer ?? 'example.com', selector: 'sel', key, signedHeaders: input.signed ?? ['from', 'to', 'date', 'subject', 'message-id'] })
    : [...(input.auth ? [`Authentication-Results: ${input.auth}`, `ARC-Authentication-Results: i=1; ${input.auth}`] : []), ...headers, '', body].join('\r\n');
  if (input.edit) raw = input.edit(raw);
  const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0));
  const setReject = vi.fn();
  await receiveInquiryMail({ from: 'x@example.com', to: ADDRESS, raw: new Response(bytes).body, rawSize: bytes.length, headers: new Headers(), setReject } as unknown as ForwardableEmailMessage, environment());
  return setReject;
}

beforeAll(async () => { key = await createDkimTestKey(); });
afterEach(() => { vi.unstubAllGlobals(); });
beforeEach(() => {
  vi.stubGlobal('fetch', dkimDnsFetch({ 'sel._domainkey.example.com': key.publicKeyBase64, 'sel._domainkey.evil.example': key.publicKeyBase64 }));
  testDb = createTestD1(); sent = []; sendFails = false; files = new Map(); pending = [];
  mocks.operator.mockClear(); mocks.robot.mockReset(); mocks.robot.mockResolvedValue({ ok: true });
  testDb.raw.prepare("INSERT INTO tenants (id, name, status, plan_key, plan_status) VALUES ('tenant-a', '株式会社サンプル', 'active', 'standard', 'active')").run();
  for (const [id, tenant] of [['master-1', null], ['master-ro', null], ['owner-1', 'tenant-a']]) {
    testDb.raw.prepare("INSERT INTO staff_members (id, name, role, api_key, tenant_id) VALUES (?, ?, 'owner', ?, ?)").run(id, id, `${id}-key`, tenant);
  }
  for (const id of ['master-1', 'master-ro']) testDb.raw.prepare('INSERT INTO platform_admins (staff_id, is_active) VALUES (?, 1)').run(id);
});

describe('公式サイトのフォーム', () => {
  it('受け付けて一覧に出し、相手へ受け付けのメール、運営へ知らせを1通ずつ送る', async () => {
    expect((await submit()).status).toBe(201);
    const [ticket] = await list();
    expect(ticket).toMatchObject({ ticketLabel: '#MB-0001', stage: 'new', channelLabel: 'フォーム', staffName: '山田 花子', kindLabel: '料金について知りたい', lead: { company: '見本カフェ', email: 'hanako@example.com', source: '検索', replyFrom: ADDRESS, spamReason: null } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'hanako@example.com', subject: '【musubo】お問い合わせを受け付けました（#MB-0001）' });
    expect(sent[0].headers['Auto-Submitted']).toBe('auto-replied');
    // 他人のアドレスを書かれても、好きな文を送り付ける道具にならない。
    expect(sent[0].text + sent[0].html).not.toMatch(/見本カフェ|2店舗/);
    expect(mocks.operator).toHaveBeenCalledTimes(1);
    expect(mocks.operator.mock.calls[0][1].body).toContain('2店舗で使った時');
    expect(mocks.robot.mock.calls[0][4]).toBe('musubo.jp');
  });
  it('同じ番号で押し直しても1件だけにし、回数にも数えない', async () => {
    const requestId = crypto.randomUUID();
    for (let i = 0; i < 7; i += 1) expect((await submit({ requestId })).status).toBe(201);
    expect(await list()).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
  it('ロボット確認に通らない物・別のサイト・形の違う物は受け付けない', async () => {
    mocks.robot.mockResolvedValueOnce({ ok: false, reason: 'rejected' });
    expect((await submit()).status).toBe(403);
    mocks.robot.mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    expect((await submit()).status).toBe(503);
    expect((await submit({}, '203.0.113.1', 'https://evil.example')).status).toBe(403);
    for (const over of [{ agree: undefined }, { email: 'a@b' }, { email: 'a@example.com, b@example.com' }, { topic: '別の内容' }, { company: '' }, { body: 'あ'.repeat(2001) }, { requestId: 'x' }]) {
      expect((await submit(over)).status).toBe(400);
    }
    expect(await list()).toHaveLength(0);
  });
  it('同じ接続元は1時間に5件、同じアドレスは1日に5件まで', async () => {
    for (let i = 0; i < 5; i += 1) expect((await submit({ email: `a${i}@example.com`, body: `内容 ${i}` })).status).toBe(201);
    const hour = await submit({ email: 'z@example.com' });
    expect([hour.status, await hour.json()]).toEqual([429, expect.objectContaining({ retry: 'hour' })]);
    for (let i = 0; i < 5; i += 1) expect((await submit({ body: `別の内容 ${i}` }, `198.51.100.${i}`)).status).toBe(201);
    const day = await submit({}, '198.51.100.99');
    expect([day.status, await day.json()]).toEqual([429, expect.objectContaining({ retry: 'day' })]);
  });
  it.each([
    [{ website: 'x' }, '人には見えない欄に入力がある'], [{ seconds: 1 }, '開いて3秒たたずに送られた'],
    [{ company: 'https://a.example' }, '会社名やお名前にリンクがある'],
    [{ body: 'https://a.example https://b.example www.c.example' }, 'リンクが3つ以上ある'],
  ])('迷惑の疑いは分けて置き、相手にも運営にも送らない %j', async (over, reason) => {
    expect((await submit(over)).status).toBe(201);
    expect(await list()).toHaveLength(0);
    expect((await list('spam'))[0].lead.spamReason).toBe(reason);
    expect(sent).toHaveLength(0);
    expect(mocks.operator).not.toHaveBeenCalled();
  });
  it('許すサイトは、この口に限って増える', () => {
    const env = { INQUIRY_SITE_ORIGIN: SITE };
    expect(inquiryCorsOrigin(env, SITE, '/api/public/inquiries')).toBe(SITE);
    expect(inquiryCorsOrigin(env, SITE, '/api/ops/support/tickets')).toBeNull();
    expect(inquiryCorsOrigin(env, 'https://evil.example', '/api/public/inquiries')).toBeNull();
    expect(inquiryCorsOrigin({}, SITE, '/api/public/inquiries')).toBeNull();
  });
});

describe('運営からの返信', () => {
  it('相手へ送り、確認待ちに進め、返ってきたメールを同じ件の続きとして未対応に戻す', async () => {
    await submit();
    const [{ id }] = await list();
    await request(`/api/ops/support/tickets/${id}/draft`, json({ body: '書きかけ' }, 'PUT'));
    expect((await detail(id)).draft.body).toBe('書きかけ');
    const reply = await request(`/api/ops/support/tickets/${id}/reply`, json({ body: '月 ¥19,300 です。', nextStage: 'waiting' }));
    expect(reply.status).toBe(201);
    expect(await data(reply)).toMatchObject({ mailSent: true, ticket: { stage: 'waiting', replyCount: 1 }, message: { failed: false } });
    expect(sent[1]).toMatchObject({ to: 'hanako@example.com', subject: 'Re: 料金について知りたい（#MB-0001）' });
    expect(sent[1].text).toContain('> カフェを2店舗');
    expect((await detail(id)).draft).toBeNull();

    const id2 = '<reply-1@example.com>';
    const body = 'ありがとうございます。始めます。\r\n\r\n2026年12月29日(火) 10:00 musubo <contact@musubo.jp>:\r\n> 月 ¥19,300 です。';
    await mail({ subject: 'Re: x', headers: [`References: ${sent[1].headers.References}`], body, id: id2 });
    await mail({ subject: 'Re: x', headers: [`References: ${sent[1].headers.References}`], body, id: id2 });
    const after = await detail(id);
    expect(after.ticket.stage).toBe('new');
    expect(after.messages.map((m: { authorKind: string; body: string }) => [m.authorKind, m.body])).toEqual([['ops', '月 ¥19,300 です。'], ['tenant', 'ありがとうございます。始めます。']]);
    expect(await list()).toHaveLength(1);
  });
  it('送れなかった返信は状態を進めず、下書きも残し、もう一度送れる', async () => {
    await submit();
    const [{ id }] = await list();
    await request(`/api/ops/support/tickets/${id}/draft`, json({ body: '返信' }, 'PUT'));
    sendFails = true;
    expect(await data(await request(`/api/ops/support/tickets/${id}/reply`, json({ body: '返信' })))).toMatchObject({ mailSent: false, mailSkippedReason: 'send_failed', ticket: { stage: 'new' }, message: { failed: true } });
    const failed = await detail(id);
    expect(failed.draft.body).toBe('返信');
    const url = `/api/ops/support/tickets/${id}/messages/${failed.messages[0].id}/resend`;
    expect((await request(url, { method: 'POST' }, readOnly)).status).toBe(403);
    expect(await data(await request(url, { method: 'POST' }))).toEqual({ mailSent: false });
    sendFails = false;
    expect(await data(await request(url, { method: 'POST' }))).toEqual({ mailSent: true });
    expect((await request(url, { method: 'POST' })).status).toBe(409);
    expect(await detail(id)).toMatchObject({ ticket: { stage: 'waiting' }, draft: null, messages: [{ failed: false }] });
  });
  it('別の返信を送っている途中なら、2通目を送らない', async () => {
    await submit();
    const [{ id }] = await list();
    const replies = await Promise.all([1, 2].map(() => request(`/api/ops/support/tickets/${id}/reply`, json({ body: '同じ返信' }))));
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(sent).toHaveLength(2);
  });
  it('同じ番号の返信は1回だけ送り、2回目は1回目の結果を返す', async () => {
    await submit();
    const [{ id }] = await list();
    const input = json({ body: '返信', requestId: crypto.randomUUID() });
    for (let i = 0; i < 2; i += 1) expect(await data(await request(`/api/ops/support/tickets/${id}/reply`, input))).toMatchObject({ mailSent: true });
    expect(sent).toHaveLength(2);
    expect((await detail(id)).messages).toHaveLength(1);
  });
  it('送った後に記録できなかった返信は、届いていないと決めつけない', async () => {
    await submit();
    const [{ id }] = await list();
    await request(`/api/ops/support/tickets/${id}/reply`, json({ body: '返信' }));
    testDb.raw.prepare("UPDATE ops_inquiry_messages SET delivery = 'sending', attempted_at = '2026-01-01T00:00:00.000+09:00'").run();
    expect((await detail(id)).messages[0]).toMatchObject({ failed: true, unconfirmed: true });
  });
  it('送り直しは、別の下書きを消さず、後から届いた続きを未対応のまま残し、クローズした件には送らない', async () => {
    await submit();
    const [{ id }] = await list();
    sendFails = true;
    await request(`/api/ops/support/tickets/${id}/reply`, json({ body: '返信A' }));
    sendFails = false;
    // 返信と下書きの時刻が同じミリ秒にならないようにする。
    await new Promise((done) => { setTimeout(done, 5); });
    await request(`/api/ops/support/tickets/${id}/draft`, json({ body: '別の文B' }, 'PUT'));
    await new Promise((done) => { setTimeout(done, 5); });
    await mail({ subject: '（#MB-0001）', body: 'まだですか' });
    const url = `/api/ops/support/tickets/${id}/messages/${(await detail(id)).messages[0].id}/resend`;
    await request(`/api/ops/support/tickets/${id}`, json({ stage: 'closed' }, 'PATCH'));
    expect((await request(url, { method: 'POST' })).status).toBe(409);
    await request(`/api/ops/support/tickets/${id}`, json({ stage: 'new' }, 'PATCH'));
    expect(await data(await request(url, { method: 'POST' }))).toEqual({ mailSent: true });
    expect(await detail(id)).toMatchObject({ ticket: { stage: 'new', closedAt: null }, draft: { body: '別の文B' } });
  });
  it('運営でない人・閲覧のみの人には使わせない', async () => {
    await submit();
    const [{ id }] = await list();
    expect((await request('/api/ops/support/tickets?audience=lead', {}, stranger)).status).toBe(403);
    expect((await request(`/api/ops/support/tickets/${id}`, {}, stranger)).status).toBe(403);
    expect((await request('/api/ops/menu-counts', {}, stranger)).status).toBe(403);
    for (const [path, init] of [['reply', json({ body: 'x' })], ['spam', json({ spam: true })], ['draft', json({ body: 'x' }, 'PUT')]] as const) {
      expect((await request(`/api/ops/support/tickets/${id}/${path}`, init, readOnly)).status).toBe(403);
    }
    expect((await request(`/api/ops/support/tickets/${id}`, json({ stage: 'closed' }, 'PATCH'), readOnly)).status).toBe(403);
  });
  it('操作の記録に、文と相手のアドレスを残さない', async () => {
    await submit();
    const [{ id }] = await list();
    await detail(id);
    await request(`/api/ops/support/tickets/${id}/reply`, json({ body: '秘密の返信' }));
    const rows = testDb.raw.prepare('SELECT * FROM platform_audit_logs').all();
    expect(rows.length).toBeGreaterThan(1);
    expect(JSON.stringify(rows)).not.toMatch(/秘密の返信|hanako|見本カフェ/);
  });
});

describe('メールで届いた物', () => {
  it('新しいお問い合わせとして入れ、受け付けのメールを返す', async () => {
    await mail({ subject: 'Price', body: 'How much?' });
    expect((await list())[0]).toMatchObject({ channelLabel: 'メール', subject: 'Price', staffName: '山田 花子', body: 'How much?' });
    expect(sent[0].headers['In-Reply-To']).toMatch(/@example\.com>$/);
  });
  it.each([
    ['署名の後に本文を書き換えた', { edit: (raw: string) => `${raw}x` }],
    ['件名を守っていない署名', { signed: ['from', 'to', 'date'] }],
    ['宛先を守っていない署名', { signed: ['from', 'subject', 'date'] }],
    ['ほかの人に宛てたメールの送り直し', { to: 'x@evil.example' }],
    ['差出人の行がとても長い', { from: `${' '.repeat(60_000)}hanako@example.com` }],
    ['見出しの行が決まりから外れている', { edit: (raw: string) => raw.replace('\r\nTo:', '\r\nJUNK\r\nTo:') }],
    ['件名が2つある', { edit: (raw: string) => raw.replace('\r\nTo:', '\r\nSubject: Re: #MB-0001\r\nTo:') }],
    ['見出しがとても長い', { headers: [`X-Long: ${'a'.repeat(70_000)}`] }],
    ['改行だらけ', { body: '\r\n'.repeat(160_000) }],
  ])('差出人が本物と確かめられない時は、前のやり取りに入れず、返信もしない（%s）', async (_name, input) => {
    await submit();
    const [{ id }] = await list();
    await mail({ subject: 'Re: （#MB-0001）', ...input, headers: [`References: ${sent[0].headers.References}`, ...('headers' in input ? input.headers : [])] });
    expect((await detail(id)).messages).toHaveLength(0);
    expect((await list('spam'))[0].lead.spamReason).toBe('差出人が本物か確かめられない');
    expect(sent).toHaveLength(1);
  });
  it('Gmail が付ける中身の無い確認の行や、日本語の本文があっても、本物は疑いに入れない', async () => {
    await mail({ headers: ['ARC-Authentication-Results: i=1; mx.google.com; arc=none'], body: '料金を知りたいです。「予約」と「配信」は使えますか？' });
    expect(await list('spam')).toHaveLength(0);
    expect((await list())[0].body).toContain('料金を知りたいです');
  });
  it.each([
    ['縦の空白で始まる行', '\u000b<hanako@example.com>'], ['改行しない空白で始まる行', '\u00a0<hanako@example.com>'], ['複数の差出人', null],
  ])('自分の署名を付けたまま、他人の名前に見せるメールは本物にしない（%s）', async (_name, extra) => {
    await submit();
    const [{ id }] = await list();
    await mail({
      signer: 'evil.example', subject: 'Re: （#MB-0001）', from: extra ? 'x@evil.example' : 'hanako@example.com, x@evil.example',
      ...(extra ? { edit: (raw: string) => raw.replace('\r\nTo:', `\r\n${bytesOf(extra)}\r\nTo:`) } : {}),
    });
    await mail({ from: 'hanako@example.com, x@evil.example', subject: 'Re: （#MB-0001）' });
    expect((await detail(id)).messages).toHaveLength(0);
    expect(await list('spam')).toHaveLength(2);
  });
  it.each([['"山田, 花子" <Hanako@Example.com>'], ['hanako@example.com']])('ふつうの差出人の書き方は本物と分かる（%s）', async (from) => {
    await mail({ from, subject: '料金についてだ' });
    expect(await list('spam')).toHaveLength(0);
    expect(await list()).toHaveLength(1);
  });
  it('件名の行が無いメールも、本物なら受け付ける', async () => {
    await mail({ signed: ['from', 'to'], edit: (raw) => raw.replace(/\r\nSubject: [^\r]*/, '') });
    expect(await list()).toHaveLength(1);
  });
  it.each([
    ['署名が無い', { auth: null }],
    ['署名が無く、確認済みの行だけを書いた', { auth: PASS }],
    ['別のドメインの署名', { signer: 'evil.example' }],
    ['下の階層のドメインの署名', { signer: 'evil.example.com' }],
  ])('手がかりが無いだけの時は、印を付けてふつうの一覧に出し、前の件には混ぜず、自動の返事もしない（%s）', async (_name, input) => {
    await submit();
    const [{ id }] = await list();
    await mail({ subject: 'Re: （#MB-0001）', ...input, headers: [`References: ${sent[0].headers.References}`] });
    expect((await detail(id)).messages).toHaveLength(0);
    expect(await list('spam')).toHaveLength(0);
    const added = (await list()).find((item: { id: string }) => item.id !== id);
    expect(added.lead).toMatchObject({ unverified: true, follows: { id, ticketLabel: '#MB-0001' } });
    expect(sent).toHaveLength(1);
    expect(mocks.operator).toHaveBeenCalledTimes(2);
    expect(mocks.operator.mock.calls[1][1].body).toContain('差出人：未確認');
    // 迷惑にして戻しても、自動の返事は送らない。
    for (const spam of [true, false]) await request(`/api/ops/support/tickets/${added.id}/spam`, json({ spam }));
    expect(sent).toHaveLength(1);
  });
  it('番号だけを書いた別の人の未確認のメールには、前の件への入口も付けない', async () => {
    await submit();
    await mail({ auth: null, from: 'other@example.com', subject: 'Re: （#MB-0001）', headers: [`References: ${sent[0].headers.References}`] });
    expect((await list())[0].lead).toMatchObject({ unverified: true, follows: null });
  });
  it('5MBを超えるメールは、確かめずに未確認として出す', async () => {
    await mail({ body: `${'a'.repeat(76)}\r\n`.repeat(70_000) });
    expect((await list())[0].lead.unverified).toBe(true);
    await mail({ to: 'x@evil.example', body: `${'b'.repeat(76)}\r\n`.repeat(70_000) });
    expect(await list('spam')).toHaveLength(1);
  });
  it('同じ相手から本物と確かめられた続きが来たら、印を外す。前の件が迷惑の疑いなら、入口は出さない', async () => {
    await mail({ auth: null, subject: 'A' });
    const [{ id }] = await list();
    await mail({ auth: null, subject: 'Re: （#MB-0001）' });
    const next = (await list()).find((item: { id: string }) => item.id !== id);
    expect(next.lead.follows.id).toBe(id);
    await mail({ subject: 'Re: （#MB-0001）' });
    expect((await detail(id)).ticket.lead.unverified).toBe(false);
    expect(mocks.operator.mock.calls.at(-1)![1].body).not.toContain('未確認');
    await request(`/api/ops/support/tickets/${id}/spam`, json({ spam: true }));
    expect((await detail(next.id)).ticket.lead.follows).toBeNull();
    // 迷惑にしたアドレスは、未確認でも疑いへ。
    await mail({ auth: null, subject: 'B' });
    expect(await list('spam')).toHaveLength(2);
  });
  it('未確認のメールが、差出人を変えてたくさん届いた時は、途中から疑いへ分ける', async () => {
    for (let n = 0; n < 31; n += 1) await mail({ auth: null, from: `a${n}@example.com`, body: `question ${n}` });
    expect(await list()).toHaveLength(30);
    expect(await list('spam')).toHaveLength(1);
  });
  it('ほかの理由で疑いに入る未確認のメールは、みんなの枠を使わない', async () => {
    for (let n = 0; n < 35; n += 1) await mail({ auth: null, from: 'same@example.com', body: `question ${n}` });
    await mail({ auth: null, from: 'new@example.com', body: 'hello' });
    expect((await list()).some((item: { lead: { email: string } }) => item.lead.email === 'new@example.com')).toBe(true);
  });
  it('公開の鍵を引けない時は、捨てずに未確認として出す', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('dns'); });
    await mail({});
    expect((await list())[0].lead.unverified).toBe(true);
  });
  it('相手の番号に改行が入っていても、送るメールのヘッダーに載せない', async () => {
    await mail({ id: '=?utf-8?q?<a@b>=0D=0ABcc:_v@v.com?=' });
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent[0].headers)).not.toMatch(/Bcc|\\r|\\n/);
    expect(sent[0].headers['In-Reply-To']).toBeUndefined();
  });
  it('偽物が先に同じ番号を使っても、本物を捨てない', async () => {
    await mail({ id: '<same@example.com>', auth: null });
    await mail({ id: '<same@example.com>' });
    await mail({ id: '<same@example.com>' });
    expect((await list()).map((item: { lead: { unverified: boolean } }) => item.lead.unverified).sort()).toEqual([false, true]);
  });
  it('番号だけを書いた別の人のメールは、前のやり取りに入れない', async () => {
    await submit();
    const [{ id }] = await list();
    await mail({ from: 'other@example.com', subject: 'Re: （#MB-0001）' });
    expect((await detail(id)).messages).toHaveLength(0);
    await mail({ subject: 'Re: （#MB-0001）' });
    expect((await detail(id)).messages).toHaveLength(1);
  });
  it('自動の返事と届かなかった知らせには返事をせず、一覧にも入れない', async () => {
    await mail({ headers: ['Auto-Submitted: auto-replied'] });
    await mail({ from: 'mailer-daemon@example.com' });
    expect(await list()).toHaveLength(0);
    expect(await list('spam')).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
  it('画像とPDFだけを受け取り、断った数を伝え、運営だけが開ける', async () => {
    const pdf = btoa('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
    const part = (type: string, name: string, body: string) => ['--b', `Content-Type: ${type}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, 'Content-Transfer-Encoding: base64', '', body];
    await mail({ type: 'multipart/mixed; boundary=b', body: ['--b', 'Content-Type: text/plain', '', 'see file', ...part('application/pdf', 'a.pdf', pdf), ...part('application/zip', 'b.zip', btoa('PK')), '--b--'].join('\r\n') });
    const [ticket] = await list();
    expect(ticket.body).toContain('受け取れない添付が1つ');
    expect(ticket.attachments).toHaveLength(1);
    expect([...files.keys()][0]).toMatch(/^private\/ops-inquiries\//);
    const path = new URL(ticket.attachments[0].url).pathname;
    const file = await request(path);
    expect(file.headers.get('content-disposition')).toMatch(/^attachment/);
    expect((await request(path, {}, stranger)).status).toBe(403);
    expect((await request(path.replace(/0$/, '1'))).status).toBe(404);
  });
});

describe('迷惑の疑い・件数・保存期限', () => {
  it('迷惑メールにすると次も分け、戻すとアドレスを忘れて受け付けのメールを1回だけ送る', async () => {
    await submit();
    const [{ id }] = await list();
    expect((await request(`/api/ops/support/tickets/${id}/spam`, json({ spam: true }))).status).toBe(200);
    expect(await list()).toHaveLength(0);
    expect((await request(`/api/ops/support/tickets/${id}/reply`, json({ body: 'x' }))).status).toBe(409);
    await submit({ body: '別の内容です' });
    const second = (await list('spam')).find((t: { id: string }) => t.id !== id);
    expect(second.lead.spamReason).toBe('前に迷惑メールにしたアドレス');
    expect(sent).toHaveLength(1);
    await request(`/api/ops/support/tickets/${second.id}/spam`, json({ spam: false }));
    await request(`/api/ops/support/tickets/${id}/spam`, json({ spam: false }));
    expect(sent).toHaveLength(2);
    expect(await list()).toHaveLength(2);
  });
  it('左のメニューと一覧の件数に、迷惑の疑いを数えない', async () => {
    testDb.raw.prepare("INSERT INTO hq_support_requests (id, tenant_id, staff_name, kind, subject, body, status, stage, created_at, updated_at) VALUES ('t1','tenant-a','x','usage','s','b','open','new','2026-12-01T00:00:00+09:00','2026-12-01T00:00:00+09:00')").run();
    await submit(); await submit({ seconds: 0, body: '別の内容' });
    expect(await data(await request('/api/ops/menu-counts'))).toEqual({ applications: 0, support: 2 });
    const lead = await data(await request('/api/ops/support/summary?audience=lead'));
    expect(lead).toMatchObject({ byStage: { all: 1, new: 1 }, openByAudience: { tenant: 1, lead: 1, spam: 1 }, kpis: { untouched: 1 } });
    expect((await data(await request('/api/ops/support/summary'))).byStage).toMatchObject({ all: 1, new: 1 });
    const tenant = await data(await request('/api/ops/support/tickets'));
    expect(tenant.map((t: { id: string }) => t.id)).toEqual(['t1']);
  });
  it('契約前の方の表が無くても、契約者の件数と左のメニューは出す', async () => {
    testDb.raw.exec('PRAGMA foreign_keys = OFF; DROP TABLE ops_inquiry_drafts; DROP TABLE ops_inquiry_messages; DROP TABLE ops_inquiries;');
    expect(await data(await request('/api/ops/menu-counts'))).toEqual({ applications: 0, support: 0 });
    const summary = await request('/api/ops/support/summary');
    expect(summary.status).toBe(200);
    expect((await data(summary)).openByAudience).toBeUndefined();
  });
  it('最後のやり取りから2年、迷惑の疑いは30日で、添付ごと消す', async () => {
    await submit(); await submit({ seconds: 0, body: '別の内容' });
    const [{ id }] = await list();
    files.set(`private/ops-inquiries/${id}/a`, new ArrayBuffer(1));
    await request(`/api/ops/support/tickets/${id}/reply`, json({ body: '返信' }));
    await request(`/api/ops/support/tickets/${id}/draft`, json({ body: '下書き' }, 'PUT'));
    const run = async (days: number, approved = 'true') => (await runDailyRetention(
      { ...environment(), DAILY_INQUIRY_RETENTION_APPROVED: approved }, { now: new Date(Date.now() + days * 86_400_000) }));
    // 許可していない間は、件数だけを数えて何も消さない。
    const counted = await run(31, 'false');
    expect([counted.counts.inquiries, counted.changed.inquiries]).toEqual([expect.objectContaining({ count: 1 }), 0]);
    expect((await run(29)).changed.inquiries).toBe(0);
    expect((await run(31)).changed.inquiries).toBe(1);
    expect((await run(729)).changed.inquiries).toBe(0);
    expect(files.size).toBe(1);
    expect((await run(731)).changed.inquiries).toBe(1);
    expect(files.size).toBe(0);
    for (const table of ['ops_inquiries', 'ops_inquiry_messages', 'ops_inquiry_drafts']) expect(testDb.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    const records = testDb.raw.prepare("SELECT detail_json FROM operation_audit WHERE target_kind = 'inquiry_retention'").all();
    expect(records).toEqual([{ detail_json: '{"count":1}' }, { detail_json: '{"count":1}' }]);
  });
  it('消す直前に続きが届いた件と、添付が消せなかった件は残す。1回に消すのは20件まで', async () => {
    const insert = testDb.raw.prepare("INSERT INTO ops_inquiries (id, ticket_no, channel, email, topic, subject, body_hash, thread_token, last_message_at, created_at, updated_at) VALUES (?, ?, 'form', 'a@example.com', 't', 's', 'h', ?, ?, ?, ?)");
    const old = '2020-01-01T00:00:00.000+09:00';
    for (let i = 0; i < 21; i += 1) insert.run(`inq_${String(i).padStart(2, '0')}`, 900 + i, `t${i}`, old, old, old);
    const env = { ...environment(), DAILY_INQUIRY_RETENTION_APPROVED: 'true' };
    const images = { ...env.IMAGES, list: async (options: { prefix: string }) => {
      if (options.prefix.includes('inq_00')) testDb.raw.prepare("UPDATE ops_inquiries SET last_message_at = '2099-01-01T00:00:00.000+09:00' WHERE id = 'inq_00'").run();
      return { objects: [], truncated: false };
    } } as unknown as R2Bucket;
    expect((await runDailyRetention({ ...env, IMAGES: images })).changed.inquiries).toBe(19);
    await expect(runDailyRetention({ ...env, IMAGES: { ...images, list: async () => { throw new Error('R2'); } } as unknown as R2Bucket })).rejects.toThrow('R2');
    expect(testDb.raw.prepare('SELECT id FROM ops_inquiries ORDER BY id').all()).toEqual([{ id: 'inq_00' }, { id: 'inq_20' }]);
  });
  it('迷惑の疑いは、朝9時の回にまとめて1通だけ知らせる', async () => {
    await submit({ seconds: 0 });
    const next = new Date(); next.setUTCDate(next.getUTCDate() + (next.getUTCHours() === 0 ? 0 : 1)); next.setUTCHours(0, 0, 0, 0);
    if (next.getTime() < Date.now()) next.setUTCDate(next.getUTCDate() + 1);
    await reportSpamInquiries(environment(), new Date(next.getTime() + 6 * 3_600_000));
    expect(mocks.operator).not.toHaveBeenCalled();
    await reportSpamInquiries(environment(), next);
    expect(mocks.operator).toHaveBeenCalledTimes(1);
    expect(mocks.operator.mock.calls[0][1].subject).toContain('1件');
  });
});
