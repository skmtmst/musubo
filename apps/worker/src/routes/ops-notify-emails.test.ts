import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';

const mocks = vi.hoisted(() => ({
  mail: vi.fn(async (_env: unknown, _mail: { to: string; subject: string; body: string }) => {}),
  stepUp: vi.fn(async () => true),
}));
vi.mock('../services/plain-mail.js', () => ({ sendPlainMail: mocks.mail }));
vi.mock('../lib/step-up.js', async (original) => ({ ...await original<typeof import('../lib/step-up.js')>(), sensitiveStepUpSatisfied: mocks.stepUp }));

const { opsNotifyEmails } = await import('./ops-notify-emails.js');
const { dropMemberNotifyEmail, mailOperators, notifyRecipients } = await import('../features/ops-notify/index.js');
const { reportStuckRestart } = await import('../services/musubo-ops-notice.js');
const { notifySpamCount } = await import('../features/ops-inquiries/outgoing.js');

const FIRST = 'first@example.com';
let testDb: SqliteD1;
const environment = (over: Record<string, unknown> = {}) => ({ DB: testDb.db, ADMIN_PUBLIC_URL: 'https://admin.musubo.jp', SUPPORT_NOTIFY_EMAIL: FIRST, INQUIRY_EMAIL: 'desk@example.com', ...over }) as unknown as Env['Bindings'];
const master: AuthenticatedStaff = { id: 'master-1', name: '坂本 真人', role: 'owner', readOnly: false, tenantId: null };

async function call(path: string, body?: unknown, staff: AuthenticatedStaff | null = master) {
  const app = new Hono<Env>();
  app.use('*', async (c, next) => { if (staff) c.set('staff', staff); return next(); });
  app.route('/', opsNotifyEmails);
  const response = await app.request(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, environment());
  return { status: response.status, body: await response.json() as { data: any; code?: string } };
}
const LIST = '/api/ops/notify-emails';
const add = (email: string, staff = master) => call(LIST, { email }, staff);
const tokenOf = (to: string): string => mocks.mail.mock.calls.filter(([, mail]) => mail.to === to).at(-1)![1].body.match(/notify-confirm#token=([0-9a-f]{64})/)![1]!;
const check = (token: string) => call('/api/auth/ops-notify-email/check', { token }, null);
const accept = (token: string) => call('/api/auth/ops-notify-email/accept', { token }, null);
const join = async (email: string) => { await add(email); await accept(tokenOf(email)); };
const recipients = () => notifyRecipients(environment());

beforeEach(async () => {
  testDb = await createTestD1();
  testDb.raw.prepare("INSERT INTO staff_members(id,name,email,role,api_key,tenant_id) VALUES('master-1','坂本 真人','master@example.com','owner','key-1',NULL)").run();
  testDb.raw.prepare("INSERT INTO platform_admins(staff_id) VALUES('master-1')").run();
  mocks.mail.mockReset().mockResolvedValue(undefined); mocks.stepUp.mockReset().mockResolvedValue(true);
});
afterEach(() => { vi.useRealTimers(); testDb.raw.close(); });

describe('運営に届くメールの宛先', () => {
  it('設定の1か所から始まり、追加した人は［受け取る］を押すまで届かない', async () => {
    expect((await call(LIST)).body.data).toEqual([{ email: FIRST, state: 'on' }]);
    const added = await add('two@example.com');
    expect(added.status).toBe(201);
    expect(added.body.data).toEqual([{ email: FIRST, state: 'on' }, { email: 'two@example.com', state: 'waiting' }]);
    expect(await recipients()).toEqual([FIRST]);
    const token = tokenOf('two@example.com');
    expect((await check(token)).body.data).toEqual({ email: 'two@example.com', confirmed: false });
    expect(await recipients()).toEqual([FIRST]);
    expect((await accept(token)).status).toBe(200);
    expect(await recipients()).toEqual([FIRST, 'two@example.com']);
    // もう一度開いても、押しても、壊れない。記録は1回だけ。
    expect((await check(token)).body.data.confirmed).toBe(true);
    expect((await accept(token)).status).toBe(200);
    const logs = testDb.raw.prepare('SELECT action,detail,visible_to_tenant FROM platform_audit_logs ORDER BY rowid').all() as Array<{ action: string; detail: string; visible_to_tenant: number }>;
    expect(logs.map((log) => log.action)).toEqual(['notify_email.add', 'notify_email.confirm']);
    expect(logs.every((log) => log.visible_to_tenant === 0 && log.detail.includes('t***@example.com') && !log.detail.includes('two@'))).toBe(true);
    // 合言葉は、そのままでは残さない。
    expect(String((testDb.raw.prepare("SELECT value FROM platform_settings WHERE key='ops_notify_emails'").get() as { value: string }).value)).not.toContain(token);
  });

  it('同じアドレス・形の違う物・11件目・確認のメールを送れない物は、入れない', async () => {
    expect(await add(' FIRST@example.com ')).toMatchObject({ status: 409, body: { code: 'DUPLICATE' } });
    for (const bad of ['', 'x', 'a@b', 'a@b.jp,c@d.jp', 'a b@c.jp', `${'a'.repeat(250)}@b.jp`]) expect((await add(bad)).status).toBe(400);
    mocks.mail.mockRejectedValueOnce(new Error('down'));
    expect(await add('down@example.com')).toMatchObject({ status: 502, body: { code: 'MAIL_FAILED' } });
    expect((await call(LIST)).body.data).toHaveLength(1);
    for (let i = 1; i < 10; i += 1) expect((await add(`p${i}@example.com`)).status).toBe(201);
    expect(await add('p10@example.com')).toMatchObject({ status: 409, body: { code: 'FULL' } });
  });

  it('お問い合わせの受付のアドレスは、知らせがまた新しいお問い合わせになるので断る', async () => {
    expect(await add(' Desk@Example.com ')).toMatchObject({ status: 409, body: { code: 'INTAKE' } });
    expect(mocks.mail).not.toHaveBeenCalled();
  });

  it('同時に追加しても、どちらも残る', async () => {
    await Promise.all([add('a@example.com'), add('b@example.com'), add('c@example.com')]);
    expect((await call(LIST)).body.data).toHaveLength(4);
  });

  it('送り直すと、前のメールは使えない。7日を過ぎた物も使えない', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-05T00:00:00Z') });
    await add('two@example.com');
    const old = tokenOf('two@example.com');
    expect(await call(`${LIST}/resend`, { email: 'two@example.com' })).toMatchObject({ status: 429, body: { code: 'TOO_SOON' } });
    vi.setSystemTime(new Date('2027-01-05T00:02:00Z'));
    expect((await call(`${LIST}/resend`, { email: 'two@example.com' })).status).toBe(200);
    expect((await check(old)).status).toBe(404);
    expect((await accept(old)).status).toBe(404);
    const renewed = tokenOf('two@example.com');
    vi.setSystemTime(new Date('2027-01-12T00:03:00Z'));
    expect((await accept(renewed)).status).toBe(404);
    expect(await recipients()).toEqual([FIRST]);
    expect((await accept('nope')).status).toBe(404);
    expect((await call(`${LIST}/resend`, { email: FIRST })).status).toBe(404);
  });

  it('届く宛先の最後の1件は外せない。設定の1か所も、ほかがあれば外せる', async () => {
    await add('two@example.com');
    expect(await call(`${LIST}/remove`, { email: FIRST })).toMatchObject({ status: 409, body: { code: 'LAST' } });
    await accept(tokenOf('two@example.com'));
    expect((await call(`${LIST}/remove`, { email: FIRST })).body.data).toEqual([{ email: 'two@example.com', state: 'on' }]);
    expect(await call(`${LIST}/remove`, { email: 'two@example.com' })).toMatchObject({ status: 409, body: { code: 'LAST' } });
    // 設定の1か所は、外してもまた追加できる。
    await join(FIRST);
    expect(await recipients()).toEqual(['two@example.com', FIRST]);
  });

  it('外すと、確認のメールは使えなくなる', async () => {
    await add('two@example.com');
    const token = tokenOf('two@example.com');
    expect((await call(`${LIST}/remove`, { email: 'two@example.com' })).body.data).toHaveLength(1);
    expect((await accept(token)).status).toBe(404);
  });

  it('止めた運営メンバーのアドレスは外れ、1件も無くなる時は設定の1か所に戻る', async () => {
    await join('two@example.com');
    await call(`${LIST}/remove`, { email: FIRST });
    expect(await dropMemberNotifyEmail(environment(), 'TWO@example.com', 'master-1')).toBe(true);
    expect(await recipients()).toEqual([FIRST]);
    expect(await dropMemberNotifyEmail(environment(), 'other@example.com', 'master-1')).toBe(false);
  });

  it('運営でない人・閲覧のみの人・本人確認をしていない人は変えられない', async () => {
    expect((await call(LIST, undefined, { ...master, id: 'owner-1', tenantId: 'tenant-a' })).status).toBe(403);
    expect((await add('two@example.com', { ...master, readOnly: true })).status).toBe(403);
    expect((await call(`${LIST}/remove`, { email: FIRST }, { ...master, readOnly: true })).status).toBe(403);
    mocks.stepUp.mockResolvedValue(false);
    expect((await add('two@example.com')).status).toBe(401);
    expect(mocks.mail).not.toHaveBeenCalled();
  });
});

describe('宛先の全員に送る', () => {
  const failFor = (...bad: string[]) => mocks.mail.mockImplementation(async (_env, mail) => { if (bad.includes(mail.to)) throw new Error('down'); });
  beforeEach(async () => { await join('two@example.com'); mocks.mail.mockClear(); });
  const sentTo = () => mocks.mail.mock.calls.map(([, mail]) => mail.to);

  it('1人ずつ別のメールで送り、1人に送れなくても残りには届く', async () => {
    failFor(FIRST);
    expect(await mailOperators(environment(), { subject: 's', body: 'b' })).toEqual({ sent: 1, failed: 1 });
    expect(sentTo()).toEqual([FIRST, 'two@example.com']);
  });

  it('一覧が読めない時も、設定の1か所には送る', async () => {
    testDb.raw.prepare("UPDATE platform_settings SET value='{' WHERE key='ops_notify_emails'").run();
    expect(await recipients()).toEqual([FIRST]);
  });

  it('請求の知らせは全員に1回だけ。1人に送れれば済みにする', async () => {
    failFor(FIRST);
    await reportStuckRestart(environment(), 'tenant-a', '2027-01-05T00:00:00Z');
    await reportStuckRestart(environment(), 'tenant-a', '2027-01-05T00:00:00Z');
    expect(sentTo().filter((to) => to === 'two@example.com')).toHaveLength(1);
  });

  it('迷惑の数の知らせは、全員に送れなかった時だけ失敗にする', async () => {
    failFor(FIRST);
    await expect(notifySpamCount(environment(), 2)).resolves.toBeUndefined();
    failFor(FIRST, 'two@example.com');
    await expect(notifySpamCount(environment(), 2)).rejects.toThrow();
  });
});
